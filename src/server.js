import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';

import { loadConfig, PROJECT_ROOT, resolveProjectPath } from './config.js';
import { loadTribesFromFile, createTribeMatcher } from './tribes.js';
import { createCommentEvent, createGiftEvent } from './events.js';
import { StatePersistence } from './state/persistence.js';
import { TournamentEngine } from './tournament/engine.js';
import { TikTokAdapter } from './tiktok/adapter.js';
import { TikSyncAdapter } from './tiktok/tiksync-adapter.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

function safeResolveUnder(baseDir, requestSubpath) {
  const cleanSub = decodeURIComponent(requestSubpath).replace(/^\/+/, '');
  const resolved = path.resolve(baseDir, cleanSub);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

function serveStaticFile(res, filePath) {
  if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(filePath).pipe(res);
}

function getAvailableAssets(assetsDir) {
  const manifestPath = path.join(assetsDir, 'manifest.json');
  const result = { images: {}, sounds: {}, fonts: [] };
  if (!fs.existsSync(manifestPath)) return result;

  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const [key, entry] of Object.entries(manifest.images || {})) {
      if (entry.unused) {
        result.images[key] = false;
        continue;
      }
      const rel = String(entry.path || '').replace(/^\/assets\/?/, '');
      const full = safeResolveUnder(assetsDir, rel);
      result.images[key] = Boolean(full && fs.existsSync(full));
    }
    for (const [key, entry] of Object.entries(manifest.sounds || {})) {
      const rel = String(entry.path || '').replace(/^\/assets\/?/, '');
      const full = safeResolveUnder(assetsDir, rel);
      result.sounds[key] = full && fs.existsSync(full) ? entry.path : null;
    }
    const fontsDir = path.join(assetsDir, 'fonts');
    if (fs.existsSync(fontsDir)) {
      const fontExts = new Set(['.woff2', '.woff', '.ttf', '.otf']);
      result.fonts = fs
        .readdirSync(fontsDir)
        .filter((name) => fontExts.has(path.extname(name).toLowerCase()))
        .sort()
        .map((name) => `/assets/fonts/${encodeURIComponent(name)}`);
    }
  } catch (err) {
    console.error('[Assets] Failed to read manifest.json:', err.message);
  }
  return result;
}

export function createAppServer({ config: customConfig, isDemo = false, createTikTokConnection } = {}) {
  const config = customConfig || loadConfig();
  if (isDemo) {
    config.tournament = {
      ...config.tournament,
      drawDurationSeconds: 6,
      roundDurationSeconds: 30,
      doublePointsLastSeconds: 10,
      resultsDisplaySeconds: 8,
      finalSuspenseSeconds: 6,
      finalDurationSeconds: 30,
      finalDoublePointsLastSeconds: 10,
      tieBreakerDurationSeconds: 15,
    };
  }

  const tribesPath = resolveProjectPath(config.paths.tribesCsv);
  const tribes = loadTribesFromFile(tribesPath);
  const matcher = createTribeMatcher(tribes);

  const persistence = new StatePersistence({
    stateFile: resolveProjectPath(config.paths.stateFile),
    backupFile: resolveProjectPath(config.paths.stateBackupFile),
  });

  let engine;
  let pendingResumePrompt = false;
  let incompatibleSavedState = false;
  let incompatibleReason = '';

  if (!isDemo) {
    const loaded = persistence.loadState();
    if (loaded.state && loaded.state.phase && loaded.state.phase !== 'idle') {
      const compat = TournamentEngine.isSavedStateCompatible(loaded.state, tribes.length);
      if (!compat.compatible) {
        engine = new TournamentEngine({ tribes, matcher, config });
        pendingResumePrompt = true;
        incompatibleSavedState = true;
        incompatibleReason = compat.reason || 'incompatible_structure';
        console.warn(
          `[Server] Incompatible saved state detected (${incompatibleReason}); host must reset in /control.`
        );
      } else {
        engine = TournamentEngine.fromSavedState(loaded.state, { tribes, matcher, config });
        if (engine.phase !== 'champion') {
          engine.pause('startup_resume');
        }
        pendingResumePrompt = true;
        console.log(
          `[Server] Loaded saved tournament state (phase=${engine.phase}${loaded.recoveredFromBackup ? ', recovered from backup' : ''}).`
        );
      }
    } else {
      engine = new TournamentEngine({ tribes, matcher, config });
    }
  } else {
    engine = new TournamentEngine({ tribes, matcher, config });
  }

  const connectionState = {
    status: 'disconnected', // disconnected | connecting | connected | retrying
    alert: '',
    broadcasterUsername: config.broadcasterUsername || '',
    lastError: '',
  };

  const selectedConnector = config.connector || config.tiktok?.connector || 'tiksync';
  const AdapterClass = selectedConnector === 'tiktok-live-connector' ? TikTokAdapter : TikSyncAdapter;
  const tiktokAdapter = !isDemo
    ? new AdapterClass({ config, createConnection: createTikTokConnection })
    : null;

  if (tiktokAdapter) {
    tiktokAdapter.on('status', (statusInfo) => {
      connectionState.status = statusInfo.status || 'disconnected';
      connectionState.alert = statusInfo.alert || '';
      connectionState.broadcasterUsername = statusInfo.broadcasterUsername ?? connectionState.broadcasterUsername;
      connectionState.lastError = statusInfo.lastError || '';

      if (statusInfo.status === 'retrying') {
        if (engine.phase !== 'idle' && engine.phase !== 'champion' && !engine.isPaused) {
          engine.pause('tiktok_disconnected');
        }
      } else if (statusInfo.status === 'connected') {
        if (engine.isPaused && engine.pauseReason === 'tiktok_disconnected' && !pendingResumePrompt) {
          engine.resume(Date.now());
        }
      }

      broadcastControlMeta();
      broadcastSnapshot();
    });

    tiktokAdapter.on('event', (internalEvent) => {
      engine.handleEvent(internalEvent);
    });
  }

  const publicDir = path.join(PROJECT_ROOT, 'public');
  const gameDir = path.join(publicDir, 'game');
  const controlDir = path.join(publicDir, 'control');
  const assetsDir = path.join(publicDir, 'assets');
  const stringsFile = path.join(PROJECT_ROOT, 'src', 'strings.ar.js');

  const httpServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${config.host}:${config.port}`);
    const pathname = reqUrl.pathname;

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method not allowed');
      return;
    }

    if (pathname === '/') {
      res.writeHead(302, { Location: '/game' });
      res.end();
      return;
    }

    if (pathname === '/strings.ar.js') {
      serveStaticFile(res, stringsFile);
      return;
    }

    if (pathname === '/assets/available.json') {
      const available = getAvailableAssets(assetsDir);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(available));
      return;
    }

    if (pathname === '/game' || pathname === '/game/') {
      serveStaticFile(res, path.join(gameDir, 'index.html'));
      return;
    }
    if (pathname.startsWith('/game/')) {
      const sub = pathname.slice('/game/'.length);
      serveStaticFile(res, safeResolveUnder(gameDir, sub));
      return;
    }

    if (pathname === '/control' || pathname === '/control/') {
      serveStaticFile(res, path.join(controlDir, 'index.html'));
      return;
    }
    if (pathname.startsWith('/control/')) {
      const sub = pathname.slice('/control/'.length);
      serveStaticFile(res, safeResolveUnder(controlDir, sub));
      return;
    }

    if (pathname.startsWith('/assets/')) {
      const sub = pathname.slice('/assets/'.length);
      serveStaticFile(res, safeResolveUnder(assetsDir, sub));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

  const wss = new WebSocketServer({ noServer: true });
  const clients = new Map(); // ws -> { role }

  function broadcast(payload, targetRole = null) {
    const raw = JSON.stringify(payload);
    for (const [ws, meta] of clients.entries()) {
      if (targetRole && meta.role !== targetRole) continue;
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(raw);
      }
    }
  }

  function broadcastSnapshot() {
    broadcast({ type: 'snapshot', data: engine.getSnapshot() });
  }

  function getControlMeta() {
    return {
      pendingResumePrompt,
      incompatibleSavedState,
      incompatibleReason,
      connectionState: { ...connectionState },
    };
  }

  function broadcastControlMeta() {
    broadcast({ type: 'controlMeta', data: getControlMeta() }, 'control');
  }

  async function handleControlCommand(msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      throw new Error('Invalid control message');
    }

    const now = Date.now();
    switch (msg.type) {
      case 'resolveResumePrompt': {
        if (incompatibleSavedState && msg.action !== 'reset') {
          throw new Error('Saved state is from an incompatible tournament format; reset is required');
        }
        pendingResumePrompt = false;
        incompatibleSavedState = false;
        incompatibleReason = '';
        if (msg.action === 'reset') {
          engine.resetTournament();
          await persistence.clearState();
        } else if (engine.isPaused && engine.pauseReason === 'startup_resume') {
          engine.resume(now);
        }
        broadcastControlMeta();
        broadcastSnapshot();
        return { ok: true };
      }

      case 'start': {
        pendingResumePrompt = false;
        incompatibleSavedState = false;
        incompatibleReason = '';
        engine.startTournament(now);
        broadcastControlMeta();
        return { ok: true };
      }

      case 'reset': {
        pendingResumePrompt = false;
        incompatibleSavedState = false;
        incompatibleReason = '';
        engine.resetTournament();
        await persistence.clearState();
        broadcastControlMeta();
        return { ok: true };
      }

      case 'pause': {
        engine.pause('host');
        return { ok: true };
      }

      case 'resume': {
        pendingResumePrompt = false;
        engine.resume(now);
        broadcastControlMeta();
        return { ok: true };
      }

      case 'replayRound': {
        const replayed = engine.replayRound(now);
        if (!replayed) {
          throw new Error('Cannot replay round in current phase');
        }
        return { ok: true };
      }

      case 'skipToResults': {
        const skipped = engine.skipToResults(now);
        if (!skipped) {
          throw new Error('Skip to results is only available during an active round');
        }
        return { ok: true };
      }

      case 'adjustPoints': {
        const tribeId = Number(msg.tribeId);
        const delta = Number(msg.delta);
        const reason = String(msg.reason || '').trim();
        engine.adjustTribePoints(tribeId, delta, reason);
        return { ok: true };
      }

      case 'testComment': {
        const viewerId = String(msg.viewerId || '').trim() || `test_user_${Date.now()}`;
        const viewerName = String(msg.viewerName || '').trim() || 'مشاهد تجريبي';
        const comment = String(msg.comment || '').trim();
        if (!comment) {
          throw new Error('Comment text cannot be empty');
        }
        const event = createCommentEvent({
          source: 'test',
          timestamp: now,
          viewer: { userId: viewerId, nickname: viewerName },
          comment,
        });
        const result = engine.handleEvent(event, now);
        return { ok: true, result };
      }

      case 'testGift': {
        const viewerId = String(msg.viewerId || '').trim() || `test_user_${Date.now()}`;
        const viewerName = String(msg.viewerName || '').trim() || 'مشاهد تجريبي';
        const giftName = String(msg.giftName || '').trim() || 'وردة';
        const diamondCount = Number(msg.diamondCount);
        const repeatCount = Math.max(1, Math.min(100, Math.floor(Number(msg.repeatCount || 1))));
        const streakMode = Boolean(msg.streakMode);

        if (!Number.isFinite(diamondCount) || diamondCount <= 0) {
          throw new Error('Gift coin value must be greater than 0');
        }

        if (streakMode) {
          const streakId = `test_streak_${now}_${Math.random().toString(36).slice(2, 6)}`;
          let totalAwarded = 0;
          for (let step = 1; step <= repeatCount; step += 1) {
            const ev = createGiftEvent({
              source: 'test',
              timestamp: now,
              viewer: { userId: viewerId, nickname: viewerName },
              giftId: `test_${giftName}`,
              giftName,
              diamondCount,
              repeatCount: step,
              repeatEnd: false,
              giftType: 1,
              streakId,
            });
            const res = engine.handleEvent(ev, now);
            totalAwarded += res.pointsAdded || 0;
          }
          // Send final repeatEnd=true event to confirm streak deduplication
          const finalEv = createGiftEvent({
            source: 'test',
            timestamp: now,
            viewer: { userId: viewerId, nickname: viewerName },
            giftId: `test_${giftName}`,
            giftName,
            diamondCount,
            repeatCount,
            repeatEnd: true,
            giftType: 1,
            streakId,
          });
          const finalRes = engine.handleEvent(finalEv, now);
          totalAwarded += finalRes.pointsAdded || 0;
          return { ok: true, pointsAdded: totalAwarded };
        }

        const ev = createGiftEvent({
          source: 'test',
          timestamp: now,
          viewer: { userId: viewerId, nickname: viewerName },
          giftId: `test_${giftName}`,
          giftName,
          diamondCount,
          repeatCount,
          repeatEnd: true,
          giftType: 0,
        });
        const res = engine.handleEvent(ev, now);
        return { ok: true, result: res };
      }

      case 'testFillRoundPoints': {
        const snap = engine.getSnapshot();
        if (snap.phase !== 'active' || snap.lanes.length === 0) {
          throw new Error('Active round required to fill test points');
        }
        snap.lanes.forEach((lane, idx) => {
          const uid = `quick_${lane.tribeId}`;
          const uname = `داعم_${lane.number}`;
          engine.handleEvent(
            createCommentEvent({
              source: 'test',
              timestamp: now,
              viewer: { userId: uid, nickname: uname },
              comment: String(lane.number),
            }),
            now
          );
          const coins = Math.max(5, (snap.lanes.length - idx) * 15 + Math.floor(Math.random() * 10));
          engine.handleEvent(
            createGiftEvent({
              source: 'test',
              timestamp: now,
              viewer: { userId: uid, nickname: uname },
              giftId: 'quick_gift',
              giftName: 'هدية سريعة',
              diamondCount: coins,
              repeatCount: 1,
            }),
            now
          );
        });
        return { ok: true };
      }

      default:
        throw new Error(`Unknown command: ${msg.type}`);
    }
  }

  httpServer.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', `http://${config.host}:${config.port}`);
    if (reqUrl.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const role = reqUrl.searchParams.get('role') === 'control' ? 'control' : 'game';
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, role);
    });
  });

  wss.on('connection', (ws, _req, role) => {
    clients.set(ws, { role });
    ws.send(JSON.stringify({ type: 'snapshot', data: engine.getSnapshot() }));
    if (role === 'control') {
      ws.send(JSON.stringify({ type: 'controlMeta', data: getControlMeta() }));
    }

    ws.on('message', async (rawBuf) => {
      // /game clients are strictly read-only
      if (role !== 'control') {
        return;
      }
      let msg;
      try {
        msg = JSON.parse(rawBuf.toString());
      } catch {
        ws.send(JSON.stringify({ type: 'commandResult', ok: false, error: 'Malformed JSON' }));
        return;
      }

      try {
        const res = await handleControlCommand(msg);
        ws.send(
          JSON.stringify({
            type: 'commandResult',
            requestId: msg.requestId || null,
            ok: true,
            data: res,
          })
        );
      } catch (err) {
        ws.send(
          JSON.stringify({
            type: 'commandResult',
            requestId: msg.requestId || null,
            ok: false,
            error: err.message,
          })
        );
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
    });
  });

  // Wire engine events to WebSocket broadcast + persistence
  let lastBroadcastSecond = -1;
  engine.on('stateChanged', (serialized) => {
    if (!isDemo) {
      persistence.scheduleSave(serialized);
    }
    lastBroadcastSecond = Math.ceil(engine.phaseRemainingMs / 1000);
    broadcastSnapshot();
  });

  for (const evName of ['giftCounted', 'outsideRoundHint', 'roundStart', 'roundEnd', 'champion', 'phaseChanged']) {
    engine.on(evName, (data) => {
      broadcast({ type: evName, data });
    });
  }

  const tickInterval = setInterval(() => {
    const prevPhase = engine.phase;
    const prevDouble = engine.isDoublePoints();
    engine.tick(Date.now());
    const remSec = Math.ceil(engine.phaseRemainingMs / 1000);
    if (
      engine.phase !== prevPhase ||
      engine.isDoublePoints() !== prevDouble ||
      (engine.phase !== 'idle' && engine.phase !== 'champion' && !engine.isPaused && remSec !== lastBroadcastSecond)
    ) {
      lastBroadcastSecond = remSec;
      broadcastSnapshot();
    }
  }, 250);

  let demoTimer = null;
  if (isDemo) {
    engine.startTournament(Date.now());
    const fakeNames = ['محمد', 'سارة', 'فهد', 'نورة', 'خالد', 'عبدالله', 'ريم', 'سلطان'];
    const fakeGifts = [
      { giftId: '1', giftName: 'وردة', diamondCount: 1 },
      { giftId: '2', giftName: 'قلب', diamondCount: 5 },
      { giftId: '3', giftName: 'صقر', diamondCount: 50 },
      { giftId: '4', giftName: 'تاج ذهبي', diamondCount: 150 },
    ];

    demoTimer = setInterval(() => {
      const snap = engine.getSnapshot();
      if (snap.phase === 'champion') {
        setTimeout(() => {
          if (engine.phase === 'champion') {
            engine.startTournament(Date.now());
          }
        }, 8000);
        return;
      }
      if (snap.phase !== 'active' || snap.lanes.length === 0) return;

      const lane = snap.lanes[Math.floor(Math.random() * snap.lanes.length)];
      const name = fakeNames[Math.floor(Math.random() * fakeNames.length)];
      const userId = `demo_${name}`;

      engine.handleEvent(
        createCommentEvent({
          source: 'test',
          viewer: { userId, nickname: name },
          comment: String(lane.number),
        })
      );

      const gift = fakeGifts[Math.floor(Math.random() * fakeGifts.length)];
      engine.handleEvent(
        createGiftEvent({
          source: 'test',
          viewer: { userId, nickname: name },
          giftId: gift.giftId,
          giftName: gift.giftName,
          diamondCount: gift.diamondCount,
          repeatCount: 1,
        })
      );
    }, 900);
  }

  async function start() {
    await new Promise((resolve) => {
      httpServer.listen(config.port, config.host, resolve);
    });
    console.log(`[Server] Listening on http://${config.host}:${config.port}`);
    console.log(`[Server] Game screen:   http://${config.host}:${config.port}/game`);
    console.log(`[Server] Transparent:   http://${config.host}:${config.port}/game?transparent=1`);
    console.log(`[Server] Control panel: http://${config.host}:${config.port}/control`);
    if (isDemo) {
      console.log('[Server] Running in Stage 3 DEMO mode (automated simulation)');
    } else if (tiktokAdapter) {
      tiktokAdapter.start();
    }
    return { host: config.host, port: config.port };
  }

  async function stop() {
    clearInterval(tickInterval);
    if (demoTimer) clearInterval(demoTimer);
    if (tiktokAdapter) {
      await tiktokAdapter.stop();
    }
    for (const [ws] of clients.entries()) {
      ws.terminate();
    }
    wss.close();
    await persistence.flush();
    await new Promise((resolve) => httpServer.close(resolve));
  }

  return {
    config,
    engine,
    persistence,
    connectionState,
    tiktokAdapter,
    httpServer,
    wss,
    start,
    stop,
    handleControlCommand,
  };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  const isDemo = process.argv.includes('--demo');
  const app = createAppServer({ isDemo });
  await app.start();

  const shutdown = async () => {
    console.log('\n[Server] Shutting down...');
    await app.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
