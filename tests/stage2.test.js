import test from 'node:test';
import assert from 'node:assert/strict';

import { parseTribesCsv, createTribeMatcher } from '../src/tribes.js';
import { createCommentEvent, createGiftEvent } from '../src/events.js';
import { loadConfig } from '../src/config.js';
import { TournamentEngine } from '../src/tournament/engine.js';
import { formatRoundDisplayName, generateStagesSpec } from '../src/tournament/stages.js';

function makeTribes(count) {
  const lines = ['official_name,aliases'];
  for (let i = 1; i <= count; i += 1) {
    lines.push(`قبيلة_${i},tribe${i}|ت${i}`);
  }
  return parseTribesCsv(lines.join('\n'));
}

function createEngine(count) {
  const tribes = makeTribes(count);
  const matcher = createTribeMatcher(tribes);
  const config = loadConfig();
  // Deterministic RNG
  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  return { engine: new TournamentEngine({ tribes, matcher, config, rng }), tribes, config };
}

test('stage generation defines 5/4-tribe groups and top-2 qualification for 20 and 40 tribes', () => {
  const spec20 = generateStagesSpec(20);
  assert.equal(spec20.length, 3);
  assert.deepEqual(
    spec20.map((s) => [s.groupCount, s.groupSize, s.advancePerGroup, s.isFinal]),
    [
      [4, 5, 2, false],
      [2, 4, 2, false],
      [1, 4, 1, true],
    ]
  );

  const spec40 = generateStagesSpec(40);
  assert.equal(spec40.length, 4);
  assert.deepEqual(
    spec40.map((s) => [s.groupCount, s.groupSize, s.advancePerGroup, s.isFinal]),
    [
      [8, 5, 2, false],
      [4, 4, 2, false],
      [2, 4, 2, false],
      [1, 4, 1, true],
    ]
  );

  const names = Array.from({ length: 8 }, (_, i) => formatRoundDisplayName(spec40[0], i));
  assert.equal(new Set(names).size, 8);
  assert.throws(() => generateStagesSpec(16));
});

function runSimulatedTournament(count) {
  const { engine, config } = createEngine(count);
  let now = 1_000_000;
  engine.startTournament(now);
  assert.equal(engine.phase, 'draw');
  assert.equal(engine.drawAssignments.length, count === 20 ? 4 : 8);
  for (const grp of engine.drawAssignments) {
    assert.equal(grp.tribes.length, 5);
  }

  // Gifts during draw must not count
  const drawGiftRes = engine.handleEvent(
    createGiftEvent({
      source: 'test',
      viewer: { userId: 'v0', nickname: 'V0' },
      giftId: '1',
      giftName: 'Rose',
      diamondCount: 10,
    }),
    now
  );
  assert.equal(drawGiftRes.counted, false);

  // Finish draw
  now += config.tournament.drawDurationSeconds * 1000;
  engine.advanceSeconds(config.tournament.drawDurationSeconds, now);
  assert.equal(engine.phase, 'active');

  let roundsPlayed = 0;
  while (engine.phase !== 'champion') {
    if (engine.phase === 'final_suspense') {
      assert.equal(engine.isFinalStage(), true);
      now += config.tournament.finalSuspenseSeconds * 1000;
      engine.advanceSeconds(config.tournament.finalSuspenseSeconds, now);
      assert.equal(engine.phase, 'active');
    }

    if (engine.phase === 'active') {
      roundsPlayed += 1;
      const snap = engine.getSnapshot();
      const activeIds = snap.lanes.map((l) => l.tribeId);
      const expectedBarCount = snap.stageIndex === 0 ? 5 : 4;
      assert.equal(activeIds.length, expectedBarCount);

      // Have one viewer per active tribe pick it and send descending gifts so there are no ties
      activeIds.forEach((tribeId, idx) => {
        const userId = `supporter_${roundsPlayed}_${idx}`;
        engine.handleEvent(
          createCommentEvent({
            source: 'test',
            viewer: { userId, nickname: `داعم_${idx}` },
            comment: String(tribeId),
          }),
          now
        );
        const coins = (activeIds.length - idx) * 10;
        const res = engine.handleEvent(
          createGiftEvent({
            source: 'test',
            viewer: { userId, nickname: `داعم_${idx}` },
            giftId: '100',
            giftName: 'Gift',
            diamondCount: coins,
            repeatCount: 1,
          }),
          now
        );
        assert.equal(res.counted, true);
        assert.equal(res.pointsAdded, coins);
      });

      // If final, send 3 distinct supporters for the leader to verify top 3 list
      if (snap.isFinal) {
        assert.equal(activeIds.length, 4);
        const winnerId = activeIds[0];
        ['topA', 'topB', 'topC'].forEach((uid, i) => {
          engine.handleEvent(
            createCommentEvent({
              source: 'test',
              viewer: { userId: uid, nickname: uid },
              comment: String(winnerId),
            }),
            now
          );
          engine.handleEvent(
            createGiftEvent({
              source: 'test',
              viewer: { userId: uid, nickname: uid },
              giftId: '200',
              giftName: 'Crown',
              diamondCount: (3 - i) * 50,
            }),
            now
          );
        });
      }

      const roundSec = snap.isFinal
        ? config.tournament.finalDurationSeconds
        : config.tournament.roundDurationSeconds;
      now += roundSec * 1000;
      engine.advanceSeconds(roundSec, now);
    }

    if (engine.phase === 'results') {
      const resSnap = engine.getSnapshot();
      assert.ok(resSnap.resultsData);
      assert.equal(resSnap.resultsData.qualifiedTribes.length, 2);
      assert.ok(resSnap.resultsData.roundWinner);
      assert.ok(resSnap.resultsData.topSupporter);
      assert.ok(resSnap.resultsData.nextRound);

      // Gifts during results must not count
      const duringResults = engine.handleEvent(
        createGiftEvent({
          source: 'test',
          viewer: { userId: 'supporter_1_0', nickname: 'داعم_0' },
          giftId: '1',
          diamondCount: 50,
        }),
        now
      );
      assert.equal(duringResults.counted, false);

      now += config.tournament.resultsDisplaySeconds * 1000;
      engine.advanceSeconds(config.tournament.resultsDisplaySeconds, now);
    }
  }

  return { engine, roundsPlayed };
}

test('20-tribe tournament runs to completion across all 3 stages (7 rounds)', () => {
  const { engine, roundsPlayed } = runSimulatedTournament(20);
  assert.equal(roundsPlayed, 7); // 4 groups of 5 + 2 semifinals of 4 + 1 final of 4
  assert.equal(engine.phase, 'champion');
  const snap = engine.getSnapshot();
  assert.ok(snap.championData);
  assert.equal(snap.championData.topSupporters.length, 3);
  assert.equal(snap.remainingTribesCount, 1);
});

test('40-tribe tournament runs to completion across all 4 stages (15 rounds)', () => {
  const { engine, roundsPlayed } = runSimulatedTournament(40);
  assert.equal(roundsPlayed, 15); // 8 groups of 5 + 4 groups of 4 + 2 semifinals of 4 + 1 final of 4
  assert.equal(engine.phase, 'champion');
  const snap = engine.getSnapshot();
  assert.ok(snap.championData);
  assert.equal(snap.championData.topSupporters.length, 3);
  assert.equal(snap.remainingTribesCount, 1);
});

test('x2 double points triggers in last 60s of regular rounds and last 120s of final', () => {
  const { engine, config } = createEngine(20);
  let now = 2_000_000;
  engine.startTournament(now);
  engine.advanceSeconds(config.tournament.drawDurationSeconds, now);

  const activeId = engine.getSnapshot().lanes[0].tribeId;
  engine.handleEvent(
    createCommentEvent({ source: 'test', viewer: { userId: 'u1', nickname: 'U1' }, comment: String(activeId) }),
    now
  );

  // At 240s remaining -> x1
  engine.advanceSeconds(60, now);
  assert.equal(engine.isDoublePoints(), false);
  const r1 = engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'u1', nickname: 'U1' }, giftId: '1', diamondCount: 10 }),
    now
  );
  assert.equal(r1.pointsAdded, 10);

  // Advance to 55s remaining -> x2
  engine.advanceSeconds(185, now);
  assert.equal(engine.isDoublePoints(), true);
  const r2 = engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'u1', nickname: 'U1' }, giftId: '1', diamondCount: 10 }),
    now
  );
  assert.equal(r2.pointsAdded, 20);
});

test('ties at qualification line trigger repeatable 1-minute tie-breaker rounds starting from zero', () => {
  const { engine, config } = createEngine(20);
  let now = 3_000_000;
  engine.startTournament(now);
  engine.advanceSeconds(config.tournament.drawDurationSeconds, now);

  const lanes = engine.getSnapshot().lanes;
  assert.equal(lanes.length, 5);
  // Rank 1 gets high points, Rank 2 and Rank 3 tie at 50 points, Ranks 4..5 get 0
  engine.handleEvent(
    createCommentEvent({ source: 'test', viewer: { userId: 'hi0', nickname: 'Hi0' }, comment: String(lanes[0].tribeId) }),
    now
  );
  engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'hi0', nickname: 'Hi0' }, giftId: '1', diamondCount: 200 }),
    now
  );
  for (let i = 1; i <= 2; i += 1) {
    const tid = lanes[i].tribeId;
    engine.handleEvent(
      createCommentEvent({ source: 'test', viewer: { userId: `tie${i}`, nickname: `Tie${i}` }, comment: String(tid) }),
      now
    );
    engine.handleEvent(
      createGiftEvent({ source: 'test', viewer: { userId: `tie${i}`, nickname: `Tie${i}` }, giftId: '1', diamondCount: 50 }),
      now
    );
  }

  engine.advanceSeconds(config.tournament.roundDurationSeconds, now);

  // Should enter 1-minute tie-breaker between ONLY the 2 tied tribes, starting at 0 points
  assert.equal(engine.phase, 'active');
  const tbSnap1 = engine.getSnapshot();
  assert.equal(tbSnap1.isTieBreaker, true);
  assert.equal(tbSnap1.lanes.length, 2);
  assert.equal(tbSnap1.remainingSeconds, 60);
  assert.equal(tbSnap1.lanes[0].points, 0);
  assert.equal(tbSnap1.lanes[1].points, 0);

  // End tie-breaker 1 still tied at 0 -> repeats another 1-minute tie-breaker
  engine.advanceSeconds(60, now);
  assert.equal(engine.phase, 'active');
  assert.equal(engine.getSnapshot().isTieBreaker, true);
  assert.equal(engine.getSnapshot().lanes.length, 2);

  // Break the tie in attempt #2
  const winnerTieId = engine.getSnapshot().lanes[0].tribeId;
  engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'tie1', nickname: 'Tie1' }, giftId: '1', diamondCount: 5 }),
    now
  );
  const tie1 = engine.viewers.get('tie1');
  assert.equal(tie1.supportTribeId, winnerTieId);

  engine.advanceSeconds(60, now);
  assert.equal(engine.phase, 'results');
  assert.equal(engine.resultsData.qualifiedTribes.length, 2);
  assert.equal(engine.resultsData.eliminatedTribes.length, 3);
});

test('Section 7 outside-round viewer rules: 60s hint cooldown, temp support, and auto-return to home tribe', () => {
  const { engine, config } = createEngine(20);
  let now = 4_000_000;
  engine.startTournament(now);
  engine.advanceSeconds(config.tournament.drawDurationSeconds, now);

  const groupATribe = engine.stageGroups[0][0];
  const groupBTribe = engine.stageGroups[1][0];

  const hints = [];
  engine.on('outsideRoundHint', (h) => hints.push(h));

  // Viewer picks home tribe in Group B while Group A is running
  engine.handleEvent(
    createCommentEvent({ source: 'test', viewer: { userId: 'v1', nickname: 'سالم' }, comment: String(groupBTribe) }),
    now
  );

  // Gift during Group A is not counted and shows hint once
  const g1 = engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'v1', nickname: 'سالم' }, giftId: '1', diamondCount: 10 }),
    now
  );
  assert.equal(g1.counted, false);
  assert.equal(g1.hintShown, true);
  assert.equal(hints.length, 1);

  // Second gift 20s later -> still ignored, hint throttled
  now += 20_000;
  const g2 = engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'v1', nickname: 'سالم' }, giftId: '1', diamondCount: 10 }),
    now
  );
  assert.equal(g2.counted, false);
  assert.equal(g2.hintShown, false);
  assert.equal(hints.length, 1);

  // Third gift 45s later (65s total) -> hint shows again
  now += 45_000;
  const g3 = engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'v1', nickname: 'سالم' }, giftId: '1', diamondCount: 10 }),
    now
  );
  assert.equal(g3.hintShown, true);
  assert.equal(hints.length, 2);

  // Viewer temporarily supports a Group A tribe
  engine.handleEvent(
    createCommentEvent({ source: 'test', viewer: { userId: 'v1', nickname: 'سالم' }, comment: String(groupATribe) }),
    now
  );
  const viewerMid = engine.viewers.get('v1');
  assert.equal(viewerMid.homeTribeId, groupBTribe);
  assert.equal(viewerMid.supportTribeId, groupATribe);

  const g4 = engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'v1', nickname: 'سالم' }, giftId: '1', diamondCount: 15 }),
    now
  );
  assert.equal(g4.counted, true);
  assert.equal(g4.tribeId, groupATribe);

  // Finish Group A cleanly (give top 2 distinct points) and enter Group B
  engine.stageGroups[0].slice(0, 2).forEach((tid, idx) => {
    engine.handleEvent(
      createCommentEvent({ source: 'test', viewer: { userId: `ga_${idx}`, nickname: `GA${idx}` }, comment: String(tid) }),
      now
    );
    engine.handleEvent(
      createGiftEvent({ source: 'test', viewer: { userId: `ga_${idx}`, nickname: `GA${idx}` }, giftId: '1', diamondCount: 100 - idx * 5 }),
      now
    );
  });
  engine.skipToResults(now);
  engine.advanceSeconds(config.tournament.resultsDisplaySeconds, now);

  // Group B is now active; supportTribeId must automatically return to Group B home tribe!
  assert.equal(engine.phase, 'active');
  const viewerAfter = engine.viewers.get('v1');
  assert.equal(viewerAfter.homeTribeId, groupBTribe);
  assert.equal(viewerAfter.supportTribeId, groupBTribe);
});

test('host emergency controls (pause, resume, replay, manual adjust, skip) and state restore work', () => {
  const { engine, tribes, matcher, config } = createEngine(20);
  let now = 5_000_000;
  engine.startTournament(now);
  engine.advanceSeconds(config.tournament.drawDurationSeconds, now);

  const tid = engine.getSnapshot().lanes[0].tribeId;
  engine.handleEvent(
    createCommentEvent({ source: 'test', viewer: { userId: 'u1', nickname: 'U1' }, comment: String(tid) }),
    now
  );
  engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'u1', nickname: 'U1' }, giftId: '1', diamondCount: 25 }),
    now
  );

  // Pause blocks timer & gifts
  engine.pause('tiktok_disconnected');
  const remBefore = engine.getSnapshot().remainingSeconds;
  engine.advanceSeconds(30, now);
  assert.equal(engine.getSnapshot().remainingSeconds, remBefore);
  const pausedGift = engine.handleEvent(
    createGiftEvent({ source: 'test', viewer: { userId: 'u1', nickname: 'U1' }, giftId: '1', diamondCount: 10 }),
    now
  );
  assert.equal(pausedGift.counted, false);

  engine.resume(now);
  engine.adjustTribePoints(tid, 50, 'تعويض خطأ تقني');
  assert.equal(engine.roundPoints[tid], 75);

  // Serialize and restore into a new instance
  const saved = engine.serialize();
  assert.equal(TournamentEngine.isSavedStateCompatible(saved, 20).compatible, true);
  const restored = TournamentEngine.fromSavedState(saved, { tribes, matcher, config });
  assert.equal(restored.roundPoints[tid], 75);
  assert.equal(restored.viewers.get('u1').homeTribeId, tid);

  // Old / incompatible state must be detected cleanly
  const legacySaved = {
    version: 1,
    tribeCount: 20,
    phase: 'active',
    stageIndex: 0,
    stageGroups: [Array.from({ length: 10 }, (_, i) => i + 1), Array.from({ length: 10 }, (_, i) => i + 11)],
  };
  assert.equal(TournamentEngine.isSavedStateCompatible(legacySaved, 20).compatible, false);

  // Replay resets points to 0 and restores full timer
  restored.replayRound(now);
  assert.equal(restored.roundPoints[tid], 0);
  assert.equal(restored.getSnapshot().remainingSeconds, config.tournament.roundDurationSeconds);
});
