import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tiksyncPkg from 'tiksync';

import { createAppServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { TikSyncAdapter } from '../src/tiktok/tiksync-adapter.js';
import { StreakTracker } from '../src/points.js';

const { TikSyncEvents } = tiksyncPkg;

class MockTikSyncConnection extends EventEmitter {
  constructor(uniqueId, options) {
    super();
    this.uniqueId = uniqueId;
    this.options = options;
    this.disconnected = false;
  }

  connect() {
    // Emulates TikSync SDK: returns a pending promise on success and signals via TikSyncEvents.CONNECTED.
    queueMicrotask(() => {
      if (!this.disconnected) {
        this.emit(TikSyncEvents.CONNECTED, {
          roomId: '777888',
          roomInfo: { id: '777888' },
          viewerCount: 42,
          likeCount: 100,
        });
      }
    });
    return new Promise(() => {});
  }

  disconnect() {
    this.disconnected = true;
  }
}

test('loadConfig defaults connector to tiksync, validates allowed values, and ignores apiKey in config.json', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tribes-cfg-'));
  try {
    const defaultCfg = loadConfig();
    assert.equal(defaultCfg.connector, 'tiksync');
    assert.equal(defaultCfg.tiktok.connector, 'tiksync');

    const switchPath = path.join(tmpDir, 'switch.json');
    fs.writeFileSync(
      switchPath,
      JSON.stringify({
        connector: 'tiktok-live-connector',
        tiktok: { apiKey: 'should-be-stripped', tiksyncApiKey: 'should-be-stripped' },
      }),
      'utf8'
    );
    const switchedCfg = loadConfig(switchPath);
    assert.equal(switchedCfg.connector, 'tiktok-live-connector');
    assert.equal(switchedCfg.tiktok.connector, 'tiktok-live-connector');
    assert.equal(switchedCfg.tiktok.apiKey, undefined);
    assert.equal(switchedCfg.tiktok.tiksyncApiKey, undefined);

    const invalidPath = path.join(tmpDir, 'invalid.json');
    fs.writeFileSync(invalidPath, JSON.stringify({ connector: 'unknown-sdk' }), 'utf8');
    assert.throws(() => loadConfig(invalidPath), /Invalid connector/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TikSyncAdapter missing TIKSYNC_API_KEY reports disconnected alert without crashing', () => {
  const prevKey = process.env.TIKSYNC_API_KEY;
  delete process.env.TIKSYNC_API_KEY;

  try {
    const cfg = loadConfig();
    cfg.broadcasterUsername = 'live_host';
    const adapter = new TikSyncAdapter({ config: cfg });
    const statuses = [];
    adapter.on('status', (s) => statuses.push(s));

    adapter.start();
    assert.equal(statuses.length, 1);
    assert.equal(statuses[0].status, 'disconnected');
    assert.ok(statuses[0].alert.length > 0);
    assert.match(statuses[0].lastError, /TIKSYNC_API_KEY/);
  } finally {
    if (prevKey !== undefined) {
      process.env.TIKSYNC_API_KEY = prevKey;
    }
  }
});

test('TikSyncAdapter maps chat/gift events, handles missing fields, streak repeatEnd & fallback, pause and auto-reconnect', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tribes-tiksync-'));
  const cfg = loadConfig();
  cfg.host = '127.0.0.1';
  cfg.port = 0;
  cfg.broadcasterUsername = '@tiksync_host';
  cfg.connector = 'tiksync';
  cfg.tiktok.connector = 'tiksync';
  cfg.tiktok.debugRawGifts = false;
  cfg.tiktok.reconnectMinDelayMs = 50;
  cfg.tiktok.reconnectMaxDelayMs = 150;
  cfg.paths.stateFile = path.join(tmpDir, 'state.json');
  cfg.paths.stateBackupFile = path.join(tmpDir, 'state.backup.json');
  cfg.tournament.drawDurationSeconds = 1;

  const createdConnections = [];
  const app = createAppServer({
    config: cfg,
    createTikTokConnection: (uniqueId, options) => {
      const conn = new MockTikSyncConnection(uniqueId, options);
      createdConnections.push(conn);
      return conn;
    },
  });

  await app.start();

  try {
    assert.ok(app.tiktokAdapter instanceof TikSyncAdapter);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(app.connectionState.status, 'connected');
    assert.equal(createdConnections[0].uniqueId, 'tiksync_host');

    app.engine.startTournament(Date.now());
    await new Promise((r) => setTimeout(r, 1350));
    assert.equal(app.engine.phase, 'active');

    const [laneA, laneB] = app.engine.getSnapshot().lanes;
    const conn1 = createdConnections[0];

    // Two distinct viewers where TikSync _normalizeUser defaulted userId to '0' -> must not collide!
    conn1.emit(TikSyncEvents.CHAT, {
      userId: '0',
      uniqueId: 'viewer_one',
      nickname: 'مشاهد ١',
      profilePictureUrl: 'https://example.com/v1.png',
      comment: laneA.officialName,
    });
    conn1.emit(TikSyncEvents.CHAT, {
      userId: '0',
      uniqueId: 'viewer_two',
      nickname: 'مشاهد ٢',
      comment: laneB.officialName,
    });

    // Malformed events must be safely ignored
    conn1.emit(TikSyncEvents.CHAT, null);
    conn1.emit(TikSyncEvents.CHAT, { comment: 'no user' });
    conn1.emit(TikSyncEvents.GIFT, undefined);
    conn1.emit(TikSyncEvents.GIFT, { uniqueId: '', diamondCount: 10 });

    // Streak gift WITH repeatEnd (1 -> 3 -> repeatEnd:true at 3) -> counts 3 * 5 = 15 once for laneA
    conn1.emit(TikSyncEvents.GIFT, {
      userId: '0',
      uniqueId: 'viewer_one',
      nickname: 'مشاهد ١',
      profilePictureUrl: 'https://example.com/v1.png',
      giftId: 5655,
      giftName: 'Rose',
      diamondCount: 5,
      giftType: 1,
      repeatCount: 1,
      repeatEnd: false,
      streakId: 's-1',
    });
    conn1.emit(TikSyncEvents.GIFT, {
      userId: '0',
      uniqueId: 'viewer_one',
      nickname: 'مشاهد ١',
      giftId: 5655,
      giftName: 'Rose',
      diamondCount: 5,
      giftType: 1,
      repeatCount: 3,
      repeatEnd: false,
      streakId: 's-1',
    });
    conn1.emit(TikSyncEvents.GIFT, {
      userId: '0',
      uniqueId: 'viewer_one',
      nickname: 'مشاهد ١',
      giftId: 5655,
      giftName: 'Rose',
      diamondCount: 5,
      giftType: 1,
      repeatCount: 3,
      repeatEnd: true,
      streakId: 's-1',
    });
    assert.equal(app.engine.roundPoints[laneA.tribeId], 15);

    // Streak gift WITHOUT repeatEnd or giftType -> fallback must count 4 * 2 = 8 once for laneB
    conn1.emit(TikSyncEvents.GIFT, {
      userId: '0',
      uniqueId: 'viewer_two',
      nickname: 'مشاهد ٢',
      giftId: 101,
      giftName: 'Heart',
      diamondCount: 2,
      repeatCount: 1,
    });
    conn1.emit(TikSyncEvents.GIFT, {
      userId: '0',
      uniqueId: 'viewer_two',
      nickname: 'مشاهد ٢',
      giftId: 101,
      giftName: 'Heart',
      diamondCount: 2,
      repeatCount: 2,
    });
    conn1.emit(TikSyncEvents.GIFT, {
      userId: '0',
      uniqueId: 'viewer_two',
      nickname: 'مشاهد ٢',
      giftId: 101,
      giftName: 'Heart',
      diamondCount: 2,
      repeatCount: 4,
    });
    // Optional duplicate trailing packet at repeatCount=4 without repeatEnd -> must add 0
    conn1.emit(TikSyncEvents.GIFT, {
      userId: '0',
      uniqueId: 'viewer_two',
      nickname: 'مشاهد ٢',
      giftId: 101,
      giftName: 'Heart',
      diamondCount: 2,
      repeatCount: 4,
    });
    assert.equal(app.engine.roundPoints[laneB.tribeId], 8);

    // Separate single gift (repeatCount=1, no repeatEnd) from viewer_two -> must add +2
    conn1.emit(TikSyncEvents.GIFT, {
      userId: '0',
      uniqueId: 'viewer_two',
      nickname: 'مشاهد ٢',
      giftId: 101,
      giftName: 'Heart',
      diamondCount: 2,
      repeatCount: 1,
    });
    assert.equal(app.engine.roundPoints[laneB.tribeId], 10);

    // Unexpected disconnect pauses timer and preserves scores
    conn1.emit(TikSyncEvents.DISCONNECTED, { code: 1006, reason: 'connection_lost' });
    assert.equal(app.connectionState.status, 'retrying');
    assert.ok(app.connectionState.alert.length > 0);
    assert.equal(app.engine.isPaused, true);
    assert.equal(app.engine.pauseReason, 'tiktok_disconnected');

    // Auto-reconnect restores connected state and resumes timer
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(createdConnections.length >= 2, true);
    assert.equal(app.connectionState.status, 'connected');
    assert.equal(app.connectionState.alert, '');
    assert.equal(app.engine.isPaused, false);
    assert.equal(app.engine.roundPoints[laneA.tribeId], 15);
    assert.equal(app.engine.roundPoints[laneB.tribeId], 10);
  } finally {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TikSyncAdapter fallback counts consecutive repeatCount=1 gifts without repeatEnd accurately', () => {
  const cfg = loadConfig();
  cfg.broadcasterUsername = 'host';
  let mockConn;
  const adapter = new TikSyncAdapter({
    config: cfg,
    createConnection: () => {
      mockConn = new MockTikSyncConnection('host', {});
      return mockConn;
    },
  });

  const tracker = new StreakTracker();
  let totalQty = 0;
  adapter.on('event', (ev) => {
    if (ev.type === 'gift') {
      totalQty += tracker.consumeDelta(ev);
    }
  });

  adapter.start();
  // Two rapid single gifts (repeatCount=1, repeatCount=1) -> 2
  mockConn.emit(TikSyncEvents.GIFT, { uniqueId: 'u1', giftId: '99', diamondCount: 1, repeatCount: 1 });
  mockConn.emit(TikSyncEvents.GIFT, { uniqueId: 'u1', giftId: '99', diamondCount: 1, repeatCount: 1 });
  assert.equal(totalQty, 2);

  adapter.stop();
});
