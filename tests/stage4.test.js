import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

import { createAppServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';

function waitForMessage(ws, predicate) {
  return new Promise((resolve, reject) => {
    const onMsg = (buf) => {
      const parsed = JSON.parse(buf.toString());
      if (predicate(parsed)) {
        ws.off('message', onMsg);
        resolve(parsed);
      }
    };
    ws.on('message', onMsg);
    ws.once('error', reject);
  });
}

test('Stage 4 /control routes, WS commands, streak test mode, emergency buttons, and resume prompt work', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tribes-stage4-'));
  const cfg = loadConfig();
  cfg.host = '127.0.0.1';
  cfg.port = 0;
  cfg.paths.stateFile = path.join(tmpDir, 'state.json');
  cfg.paths.stateBackupFile = path.join(tmpDir, 'state.backup.json');
  cfg.tournament.drawDurationSeconds = 1;
  cfg.tournament.resultsDisplaySeconds = 1;

  const app = createAppServer({ config: cfg });
  await app.start();
  const baseUrl = `http://127.0.0.1:${app.httpServer.address().port}`;

  try {
    for (const route of ['/control', '/control/control.css', '/control/control.js']) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200);
    }

    const ws = new WebSocket(`ws://127.0.0.1:${app.httpServer.address().port}/ws?role=control`);
    const metaMsg = await waitForMessage(ws, (m) => m.type === 'controlMeta');
    assert.equal(metaMsg.data.pendingResumePrompt, false);

    // Start tournament
    ws.send(JSON.stringify({ type: 'start', requestId: 1 }));
    const startAck = await waitForMessage(ws, (m) => m.type === 'commandResult' && m.requestId === 1);
    assert.equal(startAck.ok, true);
    assert.equal(app.engine.phase, 'draw');

    // Wait for draw (1s) -> active round
    await new Promise((r) => setTimeout(r, 1250));
    assert.equal(app.engine.phase, 'active');

    const activeLane = app.engine.getSnapshot().lanes[0];

    // Send fake comment choosing active tribe
    ws.send(
      JSON.stringify({
        type: 'testComment',
        requestId: 2,
        viewerId: 'tv1',
        viewerName: 'خالد',
        comment: activeLane.officialName,
      })
    );
    const cAck = await waitForMessage(ws, (m) => m.type === 'commandResult' && m.requestId === 2);
    assert.equal(cAck.ok, true);

    // Send fake streak gift (diamondCount=10, repeatCount=4, streakMode=true) -> must award 40 exactly once
    ws.send(
      JSON.stringify({
        type: 'testGift',
        requestId: 3,
        viewerId: 'tv1',
        viewerName: 'خالد',
        giftName: 'أسد',
        diamondCount: 10,
        repeatCount: 4,
        streakMode: true,
      })
    );
    const gAck = await waitForMessage(ws, (m) => m.type === 'commandResult' && m.requestId === 3);
    assert.equal(gAck.ok, true);
    assert.equal(gAck.data.pointsAdded, 40);
    assert.equal(app.engine.roundPoints[activeLane.tribeId], 40);

    // Manual adjustment without reason -> error, does not crash
    ws.send(
      JSON.stringify({
        type: 'adjustPoints',
        requestId: 4,
        tribeId: activeLane.tribeId,
        delta: 10,
        reason: '',
      })
    );
    const badAck = await waitForMessage(ws, (m) => m.type === 'commandResult' && m.requestId === 4);
    assert.equal(badAck.ok, false);

    // Manual adjustment with reason -> succeeds
    ws.send(
      JSON.stringify({
        type: 'adjustPoints',
        requestId: 5,
        tribeId: activeLane.tribeId,
        delta: 15,
        reason: 'تصحيح تجريبي',
      })
    );
    const goodAck = await waitForMessage(ws, (m) => m.type === 'commandResult' && m.requestId === 5);
    assert.equal(goodAck.ok, true);
    assert.equal(app.engine.roundPoints[activeLane.tribeId], 55);

    ws.close();
  } finally {
    await app.stop();
  }

  // Restart server and verify saved state triggers resume prompt
  const app2 = createAppServer({ config: cfg });
  await app2.start();
  try {
    assert.equal(app2.engine.phase, 'active');
    assert.equal(app2.engine.isPaused, true);

    const ws2 = new WebSocket(`ws://127.0.0.1:${app2.httpServer.address().port}/ws?role=control`);
    const meta2 = await waitForMessage(ws2, (m) => m.type === 'controlMeta');
    assert.equal(meta2.data.pendingResumePrompt, true);

    ws2.send(JSON.stringify({ type: 'resolveResumePrompt', requestId: 10, action: 'continue' }));
    const resAck = await waitForMessage(ws2, (m) => m.type === 'commandResult' && m.requestId === 10);
    assert.equal(resAck.ok, true);
    assert.equal(app2.engine.isPaused, false);

    ws2.close();
  } finally {
    await app2.stop();
  }

  // Write legacy/incompatible v1 state (10-tribe groups) and verify server does not crash and asks host to reset
  fs.writeFileSync(
    cfg.paths.stateFile,
    JSON.stringify({
      version: 1,
      tribeCount: 20,
      phase: 'active',
      stageIndex: 0,
      stageGroups: [Array.from({ length: 10 }, (_, i) => i + 1), Array.from({ length: 10 }, (_, i) => i + 11)],
      groupIndex: 0,
      activeTribeIds: Array.from({ length: 10 }, (_, i) => i + 1),
    }),
    'utf8'
  );

  const app3 = createAppServer({ config: cfg });
  await app3.start();
  try {
    assert.equal(app3.engine.phase, 'idle');
    const ws3 = new WebSocket(`ws://127.0.0.1:${app3.httpServer.address().port}/ws?role=control`);
    const meta3 = await waitForMessage(ws3, (m) => m.type === 'controlMeta');
    assert.equal(meta3.data.pendingResumePrompt, true);
    assert.equal(meta3.data.incompatibleSavedState, true);

    ws3.send(JSON.stringify({ type: 'resolveResumePrompt', requestId: 20, action: 'continue' }));
    const denyAck = await waitForMessage(ws3, (m) => m.type === 'commandResult' && m.requestId === 20);
    assert.equal(denyAck.ok, false);

    ws3.send(JSON.stringify({ type: 'resolveResumePrompt', requestId: 21, action: 'reset' }));
    const resetAck = await waitForMessage(ws3, (m) => m.type === 'commandResult' && m.requestId === 21);
    assert.equal(resetAck.ok, true);
    assert.equal(app3.engine.phase, 'idle');

    ws3.close();
  } finally {
    await app3.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
