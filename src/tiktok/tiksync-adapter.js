import { EventEmitter } from 'node:events';
import tiksyncPkg from 'tiksync';
import { createCommentEvent, createGiftEvent } from '../events.js';
import { STRINGS_AR } from '../strings.ar.js';

const { TikSync, TikSyncEvents } = tiksyncPkg;

function safeJson(value) {
  return JSON.stringify(
    value,
    (_key, val) => (typeof val === 'bigint' ? val.toString() : val),
    2
  );
}

function extractProfilePictureUrl(data = {}) {
  const user = data?.user || {};
  return (
    data?.profilePictureUrl ||
    user?.profilePictureUrl ||
    user?.profilePicture?.url?.[0] ||
    user?.profilePicture?.urlList?.[0] ||
    user?.avatarThumb?.urlList?.[0] ||
    user?.avatarThumb?.url?.[0] ||
    data?.avatarUrl ||
    ''
  );
}

function extractViewer(data = {}) {
  const user = data?.user || {};
  const rawUserId = data?.userId ?? user?.userId ?? user?.id;
  const uniqueId = String(data?.uniqueId ?? user?.uniqueId ?? user?.displayId ?? '').trim();
  const nickname = String(data?.nickname ?? user?.nickname ?? user?.name ?? '').trim();

  // TikSync's _normalizeUser defaults missing userId to '0'. Avoid collapsing distinct viewers to '0' when uniqueId is known.
  const idStr = rawUserId !== undefined && rawUserId !== null ? String(rawUserId).trim() : '';
  const validUserId = idStr && idStr !== '0' ? idStr : '';

  if (!validUserId && !uniqueId) {
    return null;
  }

  return {
    userId: validUserId,
    uniqueId,
    nickname,
    profilePictureUrl: extractProfilePictureUrl(data),
  };
}

function formatTikSyncError(err) {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err;
  const parts = [];
  if (err.name && err.name !== 'Error') parts.push(err.name);
  if (err.message) parts.push(err.message);
  if (err.code !== undefined && err.code !== null && !String(err.message || '').includes(String(err.code))) {
    parts.push(`code ${err.code}`);
  }
  return parts.join(': ') || 'Connection failed';
}

/**
 * Isolates all TikSync SDK interactions behind the same adapter contract as TikTokAdapter.
 * Emits:
 * - 'status' ({ status: 'disconnected'|'connecting'|'connected'|'retrying', alert, broadcasterUsername, lastError?, retryInMs? })
 * - 'event' (normalized internal comment or gift event)
 */
export class TikSyncAdapter extends EventEmitter {
  constructor({ config, createConnection } = {}) {
    super();
    this.config = config;
    this._hasCustomCreateConnection = typeof createConnection === 'function';
    this.createConnection =
      createConnection ||
      ((uniqueId, options) => new TikSync(uniqueId, options));

    this.broadcasterUsername = String(config?.broadcasterUsername || '')
      .trim()
      .replace(/^@/, '');
    this.minDelayMs = Number(config?.tiktok?.reconnectMinDelayMs || 2000);
    this.maxDelayMs = Number(config?.tiktok?.reconnectMaxDelayMs || 30000);
    this.debugRawGifts = Boolean(config?.tiktok?.debugRawGifts);
    this.fallbackStreakWindowMs = Number(config?.tiktok?.fallbackStreakWindowMs || 6000);

    this._currentDelayMs = this.minDelayMs;
    this._reconnectTimer = null;
    this._stopped = true;
    this._connection = null;
    this._fallbackStreaks = new Map();
    this._streakSeq = 0;
  }

  start() {
    this._stopped = false;
    if (!this.broadcasterUsername) {
      this.emit('status', {
        status: 'disconnected',
        alert: '',
        broadcasterUsername: '',
      });
      return;
    }
    this._connectAttempt();
  }

  async stop() {
    this._stopped = true;
    this._fallbackStreaks.clear();
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._connection) {
      const conn = this._connection;
      this._connection = null;
      try {
        await Promise.resolve(conn.disconnect());
      } catch {
        // Ignore disconnect errors on shutdown
      }
    }
  }

  forceReconnect() {
    if (!this.broadcasterUsername || this._stopped) return;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._currentDelayMs = this.minDelayMs;
    this._connectAttempt();
  }

  _resolveStreakFields({ viewer, giftId, repeatCount, rawGiftType, rawRepeatEnd, rawStreakId }, now = Date.now()) {
    const cleanStreakId =
      rawStreakId !== undefined && rawStreakId !== null ? String(rawStreakId).trim() : '';

    if (rawRepeatEnd !== undefined && rawRepeatEnd !== null) {
      const repeatEnd = Boolean(rawRepeatEnd);
      const giftType =
        rawGiftType !== undefined && rawGiftType !== null
          ? Number(rawGiftType)
          : repeatEnd === false || cleanStreakId
            ? 1
            : 0;
      return {
        giftType: Number.isFinite(giftType) ? giftType : 0,
        repeatEnd,
        streakId: cleanStreakId,
      };
    }

    // Fallback when TikSync does not expose repeatEnd:
    // If giftType is explicitly non-streakable (e.g. 0, 2, 4) and no streakId was sent, count immediately.
    const hasExplicitType = rawGiftType !== undefined && rawGiftType !== null;
    const parsedType = hasExplicitType ? Number(rawGiftType) : NaN;
    if (hasExplicitType && Number.isFinite(parsedType) && parsedType !== 1 && !cleanStreakId) {
      return {
        giftType: parsedType,
        repeatEnd: true,
        streakId: '',
      };
    }

    // Expire stale fallback streak windows
    for (const [k, entry] of this._fallbackStreaks.entries()) {
      if (now - entry.updatedAt > this.fallbackStreakWindowMs) {
        this._fallbackStreaks.delete(k);
      }
    }

    const viewerKey = viewer.userId || (viewer.uniqueId ? `handle:${viewer.uniqueId}` : 'unknown');
    const baseKey = cleanStreakId
      ? `${viewerKey}:${giftId}:${cleanStreakId}`
      : `${viewerKey}:${giftId}`;
    const prev = this._fallbackStreaks.get(baseKey);

    if (cleanStreakId) {
      if (prev && repeatCount === prev.lastRepeatCount && repeatCount > 1) {
        this._fallbackStreaks.delete(baseKey);
        return { giftType: 1, repeatEnd: true, streakId: cleanStreakId };
      }
      this._fallbackStreaks.set(baseKey, {
        streakId: cleanStreakId,
        lastRepeatCount: repeatCount,
        updatedAt: now,
      });
      return { giftType: 1, repeatEnd: false, streakId: cleanStreakId };
    }

    if (prev && repeatCount > prev.lastRepeatCount) {
      prev.lastRepeatCount = repeatCount;
      prev.updatedAt = now;
      return { giftType: 1, repeatEnd: false, streakId: prev.streakId };
    }

    if (prev && repeatCount === prev.lastRepeatCount && repeatCount > 1) {
      const existingId = prev.streakId;
      this._fallbackStreaks.delete(baseKey);
      return { giftType: 1, repeatEnd: true, streakId: existingId };
    }

    // New single gift or start of a new streak
    this._streakSeq += 1;
    const syntheticStreakId = `ts_streak_${now}_${this._streakSeq}`;
    this._fallbackStreaks.set(baseKey, {
      streakId: syntheticStreakId,
      lastRepeatCount: repeatCount,
      updatedAt: now,
    });
    return {
      giftType: 1,
      repeatEnd: false,
      streakId: syntheticStreakId,
    };
  }

  async _connectAttempt() {
    if (this._stopped || !this.broadcasterUsername) return;

    if (this._connection) {
      const prevConn = this._connection;
      this._connection = null;
      try {
        await Promise.resolve(prevConn.disconnect());
      } catch {
        // Ignore cleanup errors
      }
    }

    // API key must come ONLY from the TIKSYNC_API_KEY environment variable.
    const apiKey = (process.env.TIKSYNC_API_KEY || '').trim();
    if (!apiKey && !this._hasCustomCreateConnection) {
      const msg = 'TIKSYNC_API_KEY is missing from environment variables';
      console.error(`[TikSyncAdapter] ${msg}`);
      this.emit('status', {
        status: 'disconnected',
        alert: STRINGS_AR.control.disconnectedAlert,
        broadcasterUsername: this.broadcasterUsername,
        lastError: msg,
      });
      return;
    }

    this.emit('status', {
      status: 'connecting',
      alert: '',
      broadcasterUsername: this.broadcasterUsername,
    });

    const options = {
      apiKey,
      maxReconnectAttempts: 0,
    };

    let conn;
    try {
      conn = this.createConnection(this.broadcasterUsername, options);
    } catch (err) {
      const msg = formatTikSyncError(err);
      console.error('[TikSyncAdapter] Failed to create connection:', msg);
      this._scheduleReconnect(msg);
      return;
    }

    this._connection = conn;

    conn.on(TikSyncEvents.CONNECTED, (state) => {
      if (this._stopped || this._connection !== conn) return;
      this._currentDelayMs = this.minDelayMs;
      console.log(
        `[TikSyncAdapter] Connected to @${this.broadcasterUsername} (roomId=${state?.roomId ?? 'unknown'})`
      );
      this.emit('status', {
        status: 'connected',
        alert: '',
        broadcasterUsername: this.broadcasterUsername,
      });
    });

    conn.on(TikSyncEvents.DISCONNECTED, (ev) => {
      if (this._stopped || this._connection !== conn) return;
      console.warn(
        `[TikSyncAdapter] Disconnected (code=${ev?.code ?? 'unknown'}, reason=${ev?.reason ?? 'none'})`
      );
      try {
        conn.disconnect();
      } catch {
        // Prevent TikSync's internal reconnect loop from racing with our adapter's timer
      }
      this._scheduleReconnect(ev?.reason || 'Disconnected');
    });

    conn.on(TikSyncEvents.STREAM_END, () => {
      if (this._stopped || this._connection !== conn) return;
      console.warn('[TikSyncAdapter] Stream ended; scheduling reconnect check...');
      try {
        conn.disconnect();
      } catch {
        // Ignore
      }
      this._scheduleReconnect('stream_end');
    });

    conn.on(TikSyncEvents.ERROR, (err) => {
      if (this._stopped || this._connection !== conn) return;
      const msg = formatTikSyncError(err);
      console.error('[TikSyncAdapter] Stream error:', msg);
      if (err?.code === 4401 || err?.code === 4400) {
        this._scheduleReconnect(msg);
      }
    });

    conn.on(TikSyncEvents.CHAT, (data) => {
      try {
        const viewer = extractViewer(data);
        const comment = data?.comment ?? data?.text ?? data?.content;
        if (!viewer || typeof comment !== 'string' || !comment.trim()) {
          return;
        }
        const internalEvent = createCommentEvent({
          source: 'tiktok',
          timestamp: Date.now(),
          viewer,
          comment,
        });
        this.emit('event', internalEvent);
      } catch (err) {
        console.warn('[TikSyncAdapter] Ignored malformed chat event:', err.message);
      }
    });

    conn.on(TikSyncEvents.GIFT, (data) => {
      try {
        if (this.debugRawGifts) {
          console.log('[TikSyncAdapter][RAW GIFT]', safeJson(data));
        }
        const viewer = extractViewer(data);
        if (!viewer) {
          return;
        }

        const rawGiftId =
          data?.giftId ??
          data?.gift_id ??
          data?.giftDetails?.giftId ??
          data?.giftDetails?.id ??
          data?.gift?.id ??
          data?.extendedGiftInfo?.id ??
          '0';
        const giftId = rawGiftId !== undefined && rawGiftId !== null ? String(rawGiftId) : '0';

        const giftName =
          data?.giftName ??
          data?.gift_name ??
          data?.giftDetails?.giftName ??
          data?.giftDetails?.name ??
          data?.extendedGiftInfo?.name ??
          data?.gift?.name ??
          'هدية';

        const diamondCount =
          data?.diamondCount ??
          data?.diamond_count ??
          data?.giftDetails?.diamondCount ??
          data?.extendedGiftInfo?.diamond_count ??
          data?.gift?.diamondCount ??
          data?.gift?.diamond_count ??
          0;

        const rawRepeatCount = Number(data?.repeatCount ?? data?.repeat_count ?? 1);
        const repeatCount =
          Number.isFinite(rawRepeatCount) && rawRepeatCount > 0 ? Math.floor(rawRepeatCount) : 1;

        const rawGiftType =
          data?.giftType ??
          data?.gift_type ??
          data?.giftDetails?.giftType ??
          data?.extendedGiftInfo?.type ??
          data?.gift?.type;

        const rawRepeatEnd =
          data?.repeatEnd ??
          data?.repeat_end ??
          data?.isStreakEnd ??
          data?.streakEnd ??
          data?.isFinal;

        const rawStreakId = data?.streakId ?? data?.streak_id ?? data?.groupId ?? data?.group_id;

        const { giftType, repeatEnd, streakId } = this._resolveStreakFields({
          viewer,
          giftId,
          repeatCount,
          rawGiftType,
          rawRepeatEnd,
          rawStreakId,
        });

        const internalEvent = createGiftEvent({
          source: 'tiktok',
          timestamp: Date.now(),
          viewer,
          giftId,
          giftName: String(giftName || 'هدية'),
          diamondCount: Number(diamondCount),
          repeatCount,
          repeatEnd,
          giftType,
          streakId,
        });
        this.emit('event', internalEvent);
      } catch (err) {
        console.warn('[TikSyncAdapter] Ignored malformed gift event:', err.message);
      }
    });

    // Note: TikSync._connectWs() resolves only on error/close (success arrives via TikSyncEvents.CONNECTED).
    // Do NOT await conn.connect() here, or it would hang indefinitely once connected.
    Promise.resolve(conn.connect()).catch((err) => {
      if (this._stopped || this._connection !== conn) return;
      const msg = formatTikSyncError(err);
      console.warn(`[TikSyncAdapter] Connect failed (${msg}); scheduling retry...`);
      this._scheduleReconnect(msg);
    });
  }

  _scheduleReconnect(errorMessage) {
    if (this._stopped || this._reconnectTimer) return;
    const delay = this._currentDelayMs;
    this._currentDelayMs = Math.min(this.maxDelayMs, Math.round(this._currentDelayMs * 1.5));

    this.emit('status', {
      status: 'retrying',
      alert: STRINGS_AR.control.disconnectedAlert,
      broadcasterUsername: this.broadcasterUsername,
      lastError: errorMessage,
      retryInMs: delay,
    });

    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._connectAttempt();
    }, delay);
  }
}
