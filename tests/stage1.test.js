import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  normalizeText,
  parseTribesCsv,
  loadTribesFromFile,
  createTribeMatcher,
  TribeCsvError,
} from '../src/tribes.js';
import { giftToPoints, StreakTracker } from '../src/points.js';
import { createCommentEvent, createGiftEvent } from '../src/events.js';
import { StatePersistence } from '../src/state/persistence.js';
import { loadConfig, PROJECT_ROOT } from '../src/config.js';

function buildCsvRows(count) {
  const lines = ['official_name,aliases'];
  for (let i = 1; i <= count; i += 1) {
    lines.push(`قبيلة${i},alias${i}|لقب${i}`);
  }
  return lines.join('\n');
}

test('normalizeText handles Arabic diacritics, tatweel, alef, teh marbuta, yeh, digits, and Latin case', () => {
  assert.equal(normalizeText('  عُتَيْبَـــة  '), 'عتيبه');
  assert.equal(normalizeText('أحمد إسلام آدم ٱبن'), 'احمد اسلام ادم ابن');
  assert.equal(normalizeText('قبيلة عتيبة'), 'قبيله عتيبه');
  assert.equal(normalizeText('عُتيبى ئي ی'), 'عتيبي يي ي');
  assert.equal(normalizeText('  Otaibi   OTAIBEH '), 'otaibi otaibeh');
  assert.equal(normalizeText('رقم ١٢'), 'رقم 12');
});

test('parseTribesCsv accepts sample data/tribes.csv (20 tribes) and 40 tribes', () => {
  const samplePath = path.join(PROJECT_ROOT, 'data', 'tribes.csv');
  const tribes20 = loadTribesFromFile(samplePath);
  assert.equal(tribes20.length, 20);
  assert.equal(tribes20[0].number, 1);
  assert.equal(tribes20[0].officialName, 'عتيبة');
  assert.equal(tribes20[19].number, 20);

  const tribes40 = parseTribesCsv(buildCsvRows(40));
  assert.equal(tribes40.length, 40);
  assert.equal(tribes40[39].number, 40);
});

test('parseTribesCsv rejects invalid counts and reports line numbers for CSV errors', () => {
  assert.throws(
    () => parseTribesCsv(buildCsvRows(19)),
    (err) => err instanceof TribeCsvError && err.message.includes('19')
  );

  assert.throws(
    () => parseTribesCsv(buildCsvRows(25)),
    (err) => err instanceof TribeCsvError && err.message.includes('25')
  );

  const badHeader = 'name,aliases\nعتيبة,Otaibi';
  assert.throws(
    () => parseTribesCsv(badHeader),
    (err) => err instanceof TribeCsvError && err.lineNumber === 1 && err.message.includes('Line 1')
  );

  const emptyNameLine3 = 'official_name,aliases\nعتيبة,Otaibi\n,Mutairi';
  assert.throws(
    () => parseTribesCsv(emptyNameLine3),
    (err) => err instanceof TribeCsvError && err.lineNumber === 3 && err.message.includes('Line 3')
  );

  const dupNameLine3 = 'official_name,aliases\nعتيبة,Otaibi\nعتيبه,Otaibeh';
  assert.throws(
    () => parseTribesCsv(dupNameLine3),
    (err) => err instanceof TribeCsvError && err.lineNumber === 3 && err.message.includes('Line 3')
  );

  const badColsLine2 = 'official_name,aliases\nعتيبة,Otaibi,extra';
  assert.throws(
    () => parseTribesCsv(badColsLine2),
    (err) => err instanceof TribeCsvError && err.lineNumber === 2 && err.message.includes('Line 2')
  );
});

test('createTribeMatcher matches official names, aliases, Arabic variants, numbers, and ignores ordinary chat', () => {
  const tribes = loadTribesFromFile(path.join(PROJECT_ROOT, 'data', 'tribes.csv'));
  const matcher = createTribeMatcher(tribes);

  // Official names & variants
  assert.equal(matcher.matchComment('عتيبة')?.number, 1);
  assert.equal(matcher.matchComment('عُتيبَه')?.number, 1);
  assert.equal(matcher.matchComment('بني تميم')?.number, 14);
  assert.equal(matcher.matchComment('  ال مره  ')?.number, 18);

  // Aliases (Arabic & Latin case-insensitive)
  assert.equal(matcher.matchComment('OTAYBI')?.number, 1);
  assert.equal(matcher.matchComment('العتيبي وبس!')?.number, 1);
  assert.equal(matcher.matchComment('كلنا الدوسري')?.number, 7);

  // Numbers (ASCII, padded, Arabic-Indic, inside clear token phrase)
  assert.equal(matcher.matchComment('1')?.number, 1);
  assert.equal(matcher.matchComment('#14')?.number, 14);
  assert.equal(matcher.matchComment('رقم ١٤')?.number, 14);
  assert.equal(matcher.matchComment('05')?.number, 5);

  // Ordinary chat / substrings / out-of-range numbers / ambiguous multi-tribe comments -> null
  assert.equal(matcher.matchComment('السلام عليكم كيف الحال'), null);
  assert.equal(matcher.matchComment('محاربة الفساد'), null); // must NOT substring-match "حرب"
  assert.equal(matcher.matchComment('مبروك 1000 متابع'), null);
  assert.equal(matcher.matchComment('عتيبة ولا مطير؟'), null); // ambiguous 2 different tribes
  assert.equal(matcher.matchComment(''), null);
});

test('giftToPoints calculates coins * quantity * multiplier cleanly', () => {
  assert.equal(giftToPoints({ diamondCount: 1, quantity: 1, multiplier: 1 }), 1);
  assert.equal(giftToPoints({ diamondCount: 5, quantity: 3, multiplier: 1 }), 15);
  assert.equal(giftToPoints({ diamondCount: 10, quantity: 2, multiplier: 2 }), 40);
  assert.equal(giftToPoints({ diamondCount: 0, quantity: 5, multiplier: 2 }), 0);
  assert.equal(giftToPoints({ diamondCount: -5, quantity: 1, multiplier: 1 }), 0);
  assert.equal(giftToPoints({ diamondCount: NaN, quantity: 1, multiplier: 1 }), 0);
});

test('StreakTracker counts each streak unit once and never double-counts repeatEnd=true', () => {
  const tracker = new StreakTracker();
  const base = {
    viewer: { userId: 'u1', uniqueId: 'ahmed' },
    giftId: '5655',
    giftName: 'Rose',
    diamondCount: 1,
    giftType: 1,
    streakId: 'grp-100',
  };

  // Simulated streak: 1 -> 2 -> 5 -> final repeatEnd=true (still 5)
  assert.equal(tracker.consumeDelta({ ...base, repeatCount: 1, repeatEnd: false }), 1);
  assert.equal(tracker.consumeDelta({ ...base, repeatCount: 2, repeatEnd: false }), 1);
  assert.equal(tracker.consumeDelta({ ...base, repeatCount: 5, repeatEnd: false }), 3);
  assert.equal(tracker.consumeDelta({ ...base, repeatCount: 5, repeatEnd: true }), 0);

  // New streak later with same gift (even without streakId) starts fresh
  assert.equal(tracker.consumeDelta({ ...base, streakId: '', repeatCount: 1, repeatEnd: false }), 1);
  assert.equal(tracker.consumeDelta({ ...base, streakId: '', repeatCount: 1, repeatEnd: true }), 0);

  // Non-streakable gift (giftType !== 1) counts full repeatCount once
  assert.equal(
    tracker.consumeDelta({ ...base, giftType: 0, repeatCount: 3, repeatEnd: true }),
    3
  );
});

test('internal event factories normalize viewer data and reject missing viewer id', () => {
  const commentEv = createCommentEvent({
    source: 'test',
    viewer: { userId: '123', nickname: '  Mohammed \n', profilePictureUrl: 'https://example.com/a.png' },
    comment: 'عتيبة',
  });
  assert.equal(commentEv.type, 'comment');
  assert.equal(commentEv.viewer.displayName, 'Mohammed');
  assert.equal(commentEv.viewer.profilePictureUrl, 'https://example.com/a.png');

  const giftEv = createGiftEvent({
    source: 'tiktok',
    viewer: { uniqueId: 'sara', profilePictureUrl: 'javascript:alert(1)' },
    giftId: 5655,
    diamondCount: 10,
    repeatCount: 2,
    repeatEnd: false,
    giftType: 1,
  });
  assert.equal(giftEv.type, 'gift');
  assert.equal(giftEv.viewer.userId, 'handle:sara');
  assert.equal(giftEv.viewer.profilePictureUrl, ''); // unsafe URL stripped
  assert.equal(giftEv.diamondCount, 10);

  assert.throws(() => createCommentEvent({ viewer: {}, comment: 'hi' }));
});

test('StatePersistence saves atomically, creates backup, and recovers from corrupt primary state', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tribes-stage1-'));
  const stateFile = path.join(tmpDir, 'state.json');
  const backupFile = path.join(tmpDir, 'state.backup.json');
  const persistence = new StatePersistence({ stateFile, backupFile, debounceMs: 20 });

  await persistence.saveNow({ round: 1, points: { 1: 50 } });
  assert.equal(fs.existsSync(stateFile), true);
  assert.equal(fs.existsSync(backupFile), false);

  await persistence.saveNow({ round: 2, points: { 1: 120 } });
  assert.equal(fs.existsSync(backupFile), true);

  const loaded = persistence.loadState();
  assert.equal(loaded.recoveredFromBackup, false);
  assert.equal(loaded.state.round, 2);

  // Corrupt primary file and verify backup recovery
  fs.writeFileSync(stateFile, '{corrupt json', 'utf8');
  const recovered = persistence.loadState();
  assert.equal(recovered.recoveredFromBackup, true);
  assert.equal(recovered.state.round, 1);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('loadConfig loads defaults from config.json without exposing secrets', () => {
  const cfg = loadConfig();
  assert.equal(cfg.host, '127.0.0.1');
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.points.largeGiftThreshold, 100);
  assert.equal(typeof cfg.characterPoses.run.anchorX, 'number');
  assert.equal(typeof cfg.characterPoses.run.anchorY, 'number');
  assert.equal(typeof cfg.characterPoses.run.flagAngle, 'number');
  assert.equal(typeof cfg.characterPoses.jump.anchorX, 'number');
  assert.equal(typeof cfg.characterPoses.celebrate.anchorX, 'number');
});
