import { EventEmitter } from 'node:events';
import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector';
import { createCommentEvent, createGiftEvent } from '../events.js';
import { STRINGS_AR } from '../strings.ar.js';

function safeJson(value) {
  return JSON.stringify(
    value,
    (_key, val) => (typeof val === 'bigint' ? val.toString() : val),
    2
  );
}

function extractProfilePictureUrl(user = {}) {
  return (
    user?.profilePicture?.url?.[0] ||
    user?.profilePicture?.urlList?.[0] ||
    user?.avatarThumb?.urlList?.[0] ||
    user?.avatarThumb?.url?.[0] ||
    user?.profilePictureUrl ||
    ''
  );
}

function formatTikTokError(err) {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err;
  const parts = [];
  if (err.name && err.name !== 'Error') parts.push(err.name);
  if (err.message) parts.push(err.message);
  if (err.info && err.info !== err.message) parts.push(err.info);
  if (err.exception?.message && err.exception.message !== err.message) {
    parts.push(err.exception.message);
  }
  if (Array.isArray(err.errors) && err.errors.length > 0) {
    const inner = err.errors
      .map((e) => e?.message || e?.info || String(e || ''))
      .filter(Boolean)
      .slice(0, 2)
      .join(' | ');
    if (inner) parts.push(inner);
  }
  return parts.join(': ') || 'Connection failed';
}

/**
 * Isolates all tiktok-live-connector interactions behind a single adapter.
 * Emits:
 * - 'status' ({ status: 'disconnected'|'connecting'|'connected'|'retrying', alert, error? })
 * - 'event' (normalized internal comment or gift event)
 */
export class TikTokAdapter extends EventEmitter {
  constructor({ config, createConnection } = {}) {
    super();
    this.config = config;
    this.createConnection =
      createConnection ||
      ((uniqueId, options) => new TikTokLiveConnection(uniqueId, options));

    this.broadcasterUsername = String(config?.broadcasterUsername || '')
      .trim()
      .replace(/^@/, '');
    this.minDelayMs = Number(config?.tiktok?.reconnectMinDelayMs || 2000);
    this.maxDelayMs = Number(config?.tiktok?.reconnectMaxDelayMs || 30000);
    this.debugRawGifts = Boolean(config?.tiktok?.debugRawGifts);
    this.enableExtendedGiftInfo = Boolean(config?.tiktok?.enableExtendedGiftInfo);

    this._currentDelayMs = this.minDelayMs;
    this._reconnectTimer = null;
    this._stopped = true;
    this._connection = null;
    this._wasConnectedOrConnecting = false;
    this._disableExtendedGiftsFallback = false;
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
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._connection) {
      try {
        await this._connection.disconnect();
      } catch {
        // Ignore disconnect errors on shutdown
      }
      this._connection = null;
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

  async _connectAttempt() {
    if (this._stopped || !this.broadcasterUsername) return;

    if (this._connection) {
      try {
        await this._connection.disconnect();
      } catch {
        // Ignore cleanup errors
      }
      this._connection = null;
    }

    this._wasConnectedOrConnecting = true;
    this.emit('status', {
      status: 'connecting',
      alert: '',
      broadcasterUsername: this.broadcasterUsername,
    });

    const useExtendedGifts = this.enableExtendedGiftInfo && !this._disableExtendedGiftsFallback;
    const options = {
      enableExtendedGiftInfo: useExtendedGifts,
      processInitialData: false,
      ...(this.config?.signApiKey ? { signApiKey: this.config.signApiKey } : {}),
    };

    let conn;
    try {
      conn = this.createConnection(this.broadcasterUsername, options);
    } catch (err) {
      const msg = formatTikTokError(err);
      console.error('[TikTokAdapter] Failed to create connection:', msg);
      this._scheduleReconnect(msg);
      return;
    }

    this._connection = conn;

    conn.on(ControlEvent.CONNECTED, (state) => {
      if (this._stopped || this._connection !== conn) return;
      this._currentDelayMs = this.minDelayMs;
      console.log(`[TikTokAdapter] Connected to @${this.broadcasterUsername} (roomId=${state?.roomId ?? 'unknown'})`);
      this.emit('status', {
        status: 'connected',
        alert: '',
        broadcasterUsername: this.broadcasterUsername,
      });
    });

    conn.on(ControlEvent.DISCONNECTED, (ev) => {
      if (this._stopped || this._connection !== conn) return;
      console.warn(`[TikTokAdapter] Disconnected (code=${ev?.code ?? 'unknown'}, reason=${ev?.reason ?? 'none'})`);
      this._scheduleReconnect(ev?.reason || 'Disconnected');
    });

    conn.on(ControlEvent.ERROR, (err) => {
      if (this._stopped || this._connection !== conn) return;
      const msg = formatTikTokError(err);
      console.error('[TikTokAdapter] Stream error:', msg);
    });

    conn.on(WebcastEvent.CHAT, (data) => {
      try {
        const userId = data?.user?.userId ?? data?.userId;
        const uniqueId = data?.user?.uniqueId;
        const nickname = data?.user?.nickname;
        const comment = data?.comment;
        if ((!userId && !uniqueId) || typeof comment !== 'string' || !comment.trim()) {
          return;
        }
        const internalEvent = createCommentEvent({
          source: 'tiktok',
          timestamp: Date.now(),
          viewer: {
            userId: userId !== undefined && userId !== null ? String(userId) : '',
            uniqueId: uniqueId ? String(uniqueId) : '',
            nickname: nickname ? String(nickname) : '',
            profilePictureUrl: extractProfilePictureUrl(data?.user),
          },
          comment,
        });
        this.emit('event', internalEvent);
      } catch (err) {
        console.warn('[TikTokAdapter] Ignored malformed chat event:', err.message);
      }
    });

    conn.on(WebcastEvent.GIFT, (data) => {
      try {
        if (this.debugRawGifts) {
          console.log('[TikTokAdapter][RAW GIFT]', safeJson(data));
        }
        const userId = data?.user?.userId ?? data?.userId;
        const uniqueId = data?.user?.uniqueId;
        if (!userId && !uniqueId) {
          return;
        }

        const diamondCount =
          data?.giftDetails?.diamondCount ??
          data?.extendedGiftInfo?.diamond_count ??
          data?.diamondCount ??
          0;
        const giftName =
          data?.giftDetails?.giftName ??
          data?.extendedGiftInfo?.name ??
          data?.giftName ??
          'هدية';
        const giftType =
          data?.giftDetails?.giftType ??
          data?.extendedGiftInfo?.type ??
          data?.giftType ??
          0;
        const repeatCount = data?.repeatCount ?? 1;
        const repeatEnd = data?.repeatEnd !== undefined ? Boolean(data.repeatEnd) : true;
        const streakId = data?.groupId !== undefined && data?.groupId !== null ? String(data.groupId) : '';

        const internalEvent = createGiftEvent({
          source: 'tiktok',
          timestamp: Date.now(),
          viewer: {
            userId: userId !== undefined && userId !== null ? String(userId) : '',
            uniqueId: uniqueId ? String(uniqueId) : '',
            nickname: data?.user?.nickname ? String(data.user.nickname) : '',
            profilePictureUrl: extractProfilePictureUrl(data?.user),
          },
          giftId: data?.giftId !== undefined && data?.giftId !== null ? String(data.giftId) : '0',
          giftName: String(giftName),
          diamondCount: Number(diamondCount),
          repeatCount: Number(repeatCount),
          repeatEnd,
          giftType: Number(giftType),
          streakId,
        });
        this.emit('event', internalEvent);
      } catch (err) {
        console.warn('[TikTokAdapter] Ignored malformed gift event:', err.message);
      }
    });

    try {
      await conn.connect();
    } catch (err) {
      if (this._stopped || this._connection !== conn) return;
      const msg = formatTikTokError(err);
      if (
        useExtendedGifts &&
        /gift|fetchWebcastSignature|SignatureMissingTokensError|Business plan/i.test(msg)
      ) {
        this._disableExtendedGiftsFallback = true;
      }
      console.warn(`[TikTokAdapter] Connect failed (${msg}); scheduling retry...`);
      this._scheduleReconnect(msg);
    }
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
