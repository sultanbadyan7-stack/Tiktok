/**
 * Single conversion function from gift event data to points.
 * Points = coin value (diamondCount) * quantity * roundMultiplier.
 */
export function giftToPoints({ diamondCount, quantity = 1, multiplier = 1 }) {
  const unitValue = Number(diamondCount);
  const qty = Number(quantity);
  const mult = Number(multiplier);

  if (!Number.isFinite(unitValue) || unitValue <= 0) return 0;
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  if (!Number.isFinite(mult) || mult <= 0) return 0;

  return Math.round(unitValue * qty * mult);
}

/**
 * Tracks gift streaks per (userId, giftId, streakId) so each gift unit
 * is counted exactly once across incremental streak updates and the final repeatEnd event.
 */
export class StreakTracker {
  constructor({ ttlMs = 5 * 60 * 1000 } = {}) {
    this.ttlMs = ttlMs;
    this.activeStreaks = new Map();
  }

  _cleanup(now) {
    for (const [key, entry] of this.activeStreaks.entries()) {
      if (now - entry.updatedAt > this.ttlMs) {
        this.activeStreaks.delete(key);
      }
    }
  }

  _buildKey(giftEvent) {
    const userId = String(giftEvent?.viewer?.userId || 'unknown');
    const giftId = String(giftEvent?.giftId || 'unknown');
    const streakId = String(giftEvent?.streakId || 'default');
    return `${userId}:${giftId}:${streakId}`;
  }

  /**
   * Returns the incremental quantity to award for this gift event (0 or positive integer).
   */
  consumeDelta(giftEvent, now = Date.now()) {
    this._cleanup(now);

    const rawRepeatCount = Number(giftEvent?.repeatCount ?? 1);
    const repeatCount = Number.isFinite(rawRepeatCount) && rawRepeatCount > 0 ? Math.floor(rawRepeatCount) : 1;
    const isStreakable = Number(giftEvent?.giftType) === 1;
    const repeatEnd = Boolean(giftEvent?.repeatEnd);

    if (!isStreakable) {
      return repeatCount;
    }

    const key = this._buildKey(giftEvent);
    const existing = this.activeStreaks.get(key);
    const lastCount = existing ? existing.lastCount : 0;
    const delta = Math.max(0, repeatCount - lastCount);

    if (repeatEnd) {
      this.activeStreaks.delete(key);
    } else {
      this.activeStreaks.set(key, {
        lastCount: Math.max(lastCount, repeatCount),
        updatedAt: now,
      });
    }

    return delta;
  }

  reset() {
    this.activeStreaks.clear();
  }
}
