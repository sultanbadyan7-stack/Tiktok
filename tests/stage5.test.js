import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebcastEvent, ControlEvent } from 'tiktok-live-connector';

import { createAppServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';

class MockTikTokConnection extends EventEmitter {
  constructor(uniqueId, options) {
    super();
    this.uniqueId = uniqueId;
    this.options = options;
    this.disconnected = false;
  }

  async connect() {
    this.emit(ControlEvent.CONNECTED, { roomId: '999999' });
    return { roomId: '999999' };
  }

  async disconnect() {
    this.disconnected = true;
  }
}

test('Stage 5 TikTok adapter handles live events, malformed events, disconnect pause, and auto-reconnect resume', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tribes-stage5-'));
  const cfg = loadConfig();
  cfg.host = '127.0.0.1';
  cfg.port = 0;
  cfg.broadcasterUsername = 'test_host';
  cfg.connector = 'tiktok-live-connector';
  cfg.tiktok.connector = 'tiktok-live-connector';
  cfg.signApiKey = 'secret-test-key';
  cfg.tiktok.debugRawGifts = false;
  cfg.tiktok.reconnectMinDelayMs = 60;
  cfg.tiktok.reconnectMaxDelayMs = 200;
  cfg.paths.stateFile = path.join(tmpDir, 'state.json');
  cfg.paths.stateBackupFile = path.join(tmpDir, 'state.backup.json');
  cfg.tournament.drawDurationSeconds = 1;

  const createdConnections = [];
  const app = createAppServer({
    config: cfg,
    createTikTokConnection: (uniqueId, options) => {
      const conn = new MockTikTokConnection(uniqueId, options);
      createdConnections.push(conn);
      return conn;
    },
  });

  await app.start();

  try {
    // Wait briefly for initial connect
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(app.connectionState.status, 'connected');
    assert.equal(createdConnections[0].uniqueId, 'test_host');
    assert.equal(createdConnections[0].options.signApiKey, 'secret-test-key');

    // Start tournament and move past 1s draw (tick runs every 250ms)
    app.engine.startTournament(Date.now());
    await new Promise((r) => setTimeout(r, 1350));
    assert.equal(app.engine.phase, 'active');

    const lane = app.engine.getSnapshot().lanes[0];
    const conn1 = createdConnections[0];

    // Real-format TikTok chat event (with BigInt userId)
    conn1.emit(WebcastEvent.CHAT, {
      user: {
        userId: 700123456789012345n,
        uniqueId: 'ali_k',
        nickname: 'علي',
        profilePicture: { url: ['https://example.com/ali.png'] },
      },
      comment: lane.officialName,
    });

    // Malformed chat & gift events must not crash
    conn1.emit(WebcastEvent.CHAT, null);
    conn1.emit(WebcastEvent.CHAT, { user: {} });
    conn1.emit(WebcastEvent.GIFT, undefined);
    conn1.emit(WebcastEvent.GIFT, { giftDetails: { diamondCount: 'bad' } });

    // Streak gift events (1 -> 3 -> repeatEnd:true at 3) -> must count 3 * 5 = 15 once
    const baseGift = {
      user: { userId: 700123456789012345n, uniqueId: 'ali_k', nickname: 'علي' },
      giftId: 5655,
      groupId: 888888888888n,
      giftDetails: { giftName: 'قلب', diamondCount: 5, giftType: 1 },
    };
    conn1.emit(WebcastEvent.GIFT, { ...baseGift, repeatCount: 1, repeatEnd: false });
    conn1.emit(WebcastEvent.GIFT, { ...baseGift, repeatCount: 3, repeatEnd: false });
    conn1.emit(WebcastEvent.GIFT, { ...baseGift, repeatCount: 3, repeatEnd: true });

    assert.equal(app.engine.roundPoints[lane.tribeId], 15);

    // Simulate unexpected disconnect mid-round -> must pause timer & keep points
    conn1.emit(ControlEvent.DISCONNECTED, { code: 1006, reason: 'network drop' });
    assert.equal(app.connectionState.status, 'retrying');
    assert.ok(app.connectionState.alert.length > 0);
    assert.equal(app.engine.isPaused, true);
    assert.equal(app.engine.pauseReason, 'tiktok_disconnected');

    // Wait for automatic reconnect (60ms backoff) -> must resume and preserve points
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(createdConnections.length >= 2, true);
    assert.equal(app.connectionState.status, 'connected');
    assert.equal(app.connectionState.alert, '');
    assert.equal(app.engine.isPaused, false);
    assert.equal(app.engine.roundPoints[lane.tribeId], 15);
  } finally {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
