import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { ControlEvent } from 'tiktok-live-connector';

import { parseTribesCsv, createTribeMatcher } from '../src/tribes.js';
import { createCommentEvent, createGiftEvent } from '../src/events.js';
import { loadConfig } from '../src/config.js';
import { TournamentEngine } from '../src/tournament/engine.js';
import { createAppServer } from '../src/server.js';

function makeTribes(count) {
  const lines = ['official_name,aliases'];
  for (let i = 1; i <= count; i += 1) {
    lines.push(`قبيلة_${i},tribe${i}|ت${i}`);
  }
  return parseTribesCsv(lines.join('\n'));
}

test('Stage 7: active viewer can switch tribe at any time and gifts follow new tribe', () => {
  const tribes = makeTribes(20);
  const matcher = createTribeMatcher(tribes);
  const config = loadConfig();
  const engine = new TournamentEngine({ tribes, matcher, config });

  let now = 1_000_000;
  engine.startTournament(now);
  engine.advanceSeconds(config.tournament.drawDurationSeconds, now);

  const [laneA, laneB] = engine.getSnapshot().lanes;
  engine.handleEvent(
    createCommentEvent({ source: 'test', viewer: { userId: 'sw1', nickname: 'راشد' }, comment: laneA.officialName }),
    now
  );
  engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'sw1', nickname: 'راشد' }, giftId: '1', diamondCount: 10 }),
    now
  );
  assert.equal(engine.roundPoints[laneA.tribeId], 10);

  // Switch tribe mid-round to laneB
  engine.handleEvent(
    createCommentEvent({ source: 'test', viewer: { userId: 'sw1', nickname: 'راشد' }, comment: String(laneB.number) }),
    now
  );
  engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'sw1', nickname: 'راشد' }, giftId: '1', diamondCount: 25 }),
    now
  );
  assert.equal(engine.roundPoints[laneA.tribeId], 10);
  assert.equal(engine.roundPoints[laneB.tribeId], 25);
});

test('Stage 7: eliminated home-tribe viewer can support a qualified tribe in later round', () => {
  const tribes = makeTribes(20);
  const matcher = createTribeMatcher(tribes);
  const config = loadConfig();
  const engine = new TournamentEngine({ tribes, matcher, config });

  let now = 2_000_000;
  engine.startTournament(now);
  engine.advanceSeconds(config.tournament.drawDurationSeconds, now);

  // Give top 5 in Group A points; bottom 5 (including index 9) get 0 and are eliminated
  const groupALanes = engine.getSnapshot().lanes;
  for (let i = 0; i < 5; i += 1) {
    const tid = groupALanes[i].tribeId;
    engine.handleEvent(
      createCommentEvent({ source: 'test', viewer: { userId: `a${i}`, nickname: `A${i}` }, comment: String(tid) }),
      now
    );
    engine.handleEvent(
      createGiftEvent({ source: 'test', viewer: { userId: `a${i}`, nickname: `A${i}` }, giftId: '1', diamondCount: 50 - i * 5 }),
      now
    );
  }

  const eliminatedTribe = groupALanes[9].tribeId;
  const qualifiedTribe = groupALanes[0].tribeId;

  // Viewer picks the tribe that gets eliminated
  engine.handleEvent(
    createCommentEvent({ source: 'test', viewer: { userId: 'elimV', nickname: 'نايف' }, comment: String(eliminatedTribe) }),
    now
  );

  // Finish Group A and Group B to reach Stage 2
  engine.skipToResults(now);
  engine.advanceSeconds(config.tournament.resultsDisplaySeconds, now);

  const groupBLanes = engine.getSnapshot().lanes;
  for (let i = 0; i < 5; i += 1) {
    const tid = groupBLanes[i].tribeId;
    engine.handleEvent(
      createCommentEvent({ source: 'test', viewer: { userId: `b${i}`, nickname: `B${i}` }, comment: String(tid) }),
      now
    );
    engine.handleEvent(
      createGiftEvent({ source: 'test', viewer: { userId: `b${i}`, nickname: `B${i}` }, giftId: '1', diamondCount: 50 - i * 5 }),
      now
    );
  }
  engine.skipToResults(now);
  engine.advanceSeconds(config.tournament.resultsDisplaySeconds, now);

  // Now in Stage 2: eliminated viewer's gift is ignored until they pick a qualified tribe
  assert.equal(engine.eliminatedIds.has(eliminatedTribe), true);
  const ignored = engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'elimV', nickname: 'نايف' }, giftId: '1', diamondCount: 10 }),
    now
  );
  assert.equal(ignored.counted, false);

  engine.handleEvent(
    createCommentEvent({ source: 'test', viewer: { userId: 'elimV', nickname: 'نايف' }, comment: String(qualifiedTribe) }),
    now
  );
  const counted = engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'elimV', nickname: 'نايف' }, giftId: '1', diamondCount: 30 }),
    now
  );
  assert.equal(counted.counted, true);
  assert.equal(counted.tribeId, qualifiedTribe);
});

test('Stage 7: tie in the Final triggers 1-minute tie-breaker before crowning Champion', () => {
  const tribes = makeTribes(20);
  const matcher = createTribeMatcher(tribes);
  const config = loadConfig();
  const engine = new TournamentEngine({ tribes, matcher, config });

  let now = 3_000_000;
  engine.startTournament(now);
  engine.advanceSeconds(config.tournament.drawDurationSeconds, now);

  // Play quickly through Group A, Group B, Stage 2, Semi-Final
  while (!engine.isFinalStage()) {
    if (engine.phase === 'active') {
      engine.getSnapshot().lanes.forEach((l, idx) => {
        engine.handleEvent(
          createCommentEvent({ source: 'test', viewer: { userId: `p${l.tribeId}`, nickname: `P${l.tribeId}` }, comment: String(l.number) }),
          now
        );
        engine.handleEvent(
          createGiftEvent({ source: 'test', viewer: { userId: `p${l.tribeId}`, nickname: `P${l.tribeId}` }, giftId: '1', diamondCount: (20 - idx) * 10 }),
          now
        );
      });
      engine.skipToResults(now);
    } else if (engine.phase === 'results') {
      engine.advanceSeconds(config.tournament.resultsDisplaySeconds, now);
    }
  }

  // Final suspense -> Final active
  assert.equal(engine.phase, 'final_suspense');
  engine.advanceSeconds(config.tournament.finalSuspenseSeconds, now);
  assert.equal(engine.phase, 'active');

  const [f1, f2] = engine.getSnapshot().lanes;
  // Tie both finalists at 100 points
  [f1, f2].forEach((f) => {
    engine.handleEvent(
      createCommentEvent({ source: 'test', viewer: { userId: `fin_${f.tribeId}`, nickname: `Fin${f.tribeId}` }, comment: String(f.number) }),
      now
    );
    engine.handleEvent(
      createGiftEvent({ source: 'test', viewer: { userId: `fin_${f.tribeId}`, nickname: `Fin${f.tribeId}` }, giftId: '1', diamondCount: 100 }),
      now
    );
  });

  engine.advanceSeconds(config.tournament.finalDurationSeconds, now);
  assert.equal(engine.phase, 'active');
  assert.equal(engine.getSnapshot().isTieBreaker, true);
  assert.equal(engine.getSnapshot().remainingSeconds, 60);

  // Break tie in Final tie-breaker
  engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: `fin_${f1.tribeId}`, nickname: `Fin${f1.tribeId}` }, giftId: '1', diamondCount: 5 }),
    now
  );
  engine.advanceSeconds(60, now);

  assert.equal(engine.phase, 'champion');
  assert.equal(engine.championData.tribe.tribeId, f1.tribeId);
});

test('Stage 7: host manual pause stays paused even if TikTok reconnects', async () => {
  class MockConn extends EventEmitter {
    async connect() {
      this.emit(ControlEvent.CONNECTED, { roomId: '1' });
    }
    async disconnect() {}
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tribes-stage7-pause-'));
  const cfg = loadConfig();
  cfg.host = '127.0.0.1';
  cfg.port = 0;
  cfg.broadcasterUsername = 'host_user';
  cfg.tiktok.reconnectMinDelayMs = 40;
  cfg.paths.stateFile = path.join(tmpDir, 'state.json');
  cfg.paths.stateBackupFile = path.join(tmpDir, 'state.backup.json');

  let connRef;
  const app = createAppServer({
    config: cfg,
    createTikTokConnection: () => {
      connRef = new MockConn();
      return connRef;
    },
  });
  await app.start();

  try {
    await new Promise((r) => setTimeout(r, 25));
    app.engine.startTournament(Date.now());
    app.engine.pause('host');
    connRef.emit(ControlEvent.DISCONNECTED, { code: 1006, reason: 'drop' });
    await new Promise((r) => setTimeout(r, 80));

    // Must remain paused because pauseReason was 'host'
    assert.equal(app.engine.isPaused, true);
    assert.equal(app.engine.pauseReason, 'host');
  } finally {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Stage 7: full tournament runs to Champion via /control WebSocket test mode commands', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tribes-stage7-e2e-'));
  const cfg = loadConfig();
  cfg.host = '127.0.0.1';
  cfg.port = 0;
  cfg.paths.stateFile = path.join(tmpDir, 'state.json');
  cfg.paths.stateBackupFile = path.join(tmpDir, 'state.backup.json');
  cfg.tournament.drawDurationSeconds = 0;
  cfg.tournament.resultsDisplaySeconds = 0;
  cfg.tournament.finalSuspenseSeconds = 0;

  const app = createAppServer({ config: cfg });
  await app.start();
  const ws = new WebSocket(`ws://127.0.0.1:${app.httpServer.address().port}/ws?role=control`);

  try {
    await new Promise((resolve) => ws.once('open', resolve));

    const sendCmd = (payload) =>
      new Promise((resolve) => {
        const reqId = Math.random();
        const handler = (buf) => {
          const msg = JSON.parse(buf.toString());
          if (msg.type === 'commandResult' && msg.requestId === reqId) {
            ws.off('message', handler);
            resolve(msg);
          }
        };
        ws.on('message', handler);
        ws.send(JSON.stringify({ ...payload, requestId: reqId }));
      });

    await sendCmd({ type: 'start' });
    app.engine.advanceSeconds(1);

    let safety = 0;
    while (app.engine.phase !== 'champion' && safety < 20) {
      safety += 1;
      if (app.engine.phase === 'final_suspense') {
        app.engine.advanceSeconds(1);
      }
      if (app.engine.phase === 'active') {
        await sendCmd({ type: 'testFillRoundPoints' });
        await sendCmd({ type: 'skipToResults' });
      }
      if (app.engine.phase === 'results') {
        app.engine.advanceSeconds(1);
      }
    }

    assert.equal(app.engine.phase, 'champion');
    assert.ok(app.engine.getSnapshot().championData.tribe.officialName);
  } finally {
    ws.close();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
