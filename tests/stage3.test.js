import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';

import { createAppServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';

test('Stage 3 HTTP routes, asset manifest, traversal guard, and read-only WS /game work', async () => {
  const cfg = loadConfig();
  cfg.host = '127.0.0.1';
  cfg.port = 0; // Ephemeral port

  const app = createAppServer({ config: cfg, isDemo: true });
  await app.start();
  const address = app.httpServer.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // Static routes
    for (const route of [
      '/game',
      '/game/theme.css',
      '/game/game.css',
      '/game/game.js',
      '/game/config.json',
      '/strings.ar.js',
      '/assets/manifest.json',
      '/assets/available.json',
      '/control',
    ]) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `Expected 200 for ${route}`);
    }

    const gameCfgRes = await fetch(`${baseUrl}/game/config.json`);
    const gameCfgJson = await gameCfgRes.json();
    assert.equal(typeof gameCfgJson.characterPoses.run.anchorX, 'number');
    assert.equal(typeof gameCfgJson.characterPoses.jump.flagAngle, 'number');
    assert.equal(typeof gameCfgJson.characterPoses.celebrate.anchorY, 'number');

    // Available assets should report booleans/null cleanly without 404s
    const availRes = await fetch(`${baseUrl}/assets/available.json`);
    const availJson = await availRes.json();
    assert.equal(typeof availJson.images.characterRun, 'boolean');
    assert.equal(availJson.sounds.roundStart, null);

    // Path traversal guard
    const travRes = await fetch(`${baseUrl}/assets/..%2F..%2Fpackage.json`);
    assert.equal(travRes.status, 404);

    // WebSocket connection receives immediate snapshot
    const ws = new WebSocket(`ws://127.0.0.1:${address.port}/ws?role=game`);
    const firstMsg = await new Promise((resolve, reject) => {
      ws.once('message', (buf) => resolve(JSON.parse(buf.toString())));
      ws.once('error', reject);
    });

    assert.equal(firstMsg.type, 'snapshot');
    assert.equal(firstMsg.data.phase, 'draw');
    assert.equal(firstMsg.data.drawAssignments.length, 2);

    // Game role must ignore any client command attempts
    ws.send(JSON.stringify({ type: 'reset' }));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(app.engine.phase, 'draw');

    ws.close();
  } finally {
    await app.stop();
  }
});
