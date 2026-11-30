import { EventEmitter } from 'node:events';
import { giftToPoints, StreakTracker } from '../points.js';
import { STRINGS_AR } from '../strings.ar.js';
import { performDraw } from './draw.js';
import {
  computeLaneProgress,
  evaluateRoundStandings,
  getTopSupportersForTribe,
  rankTribeScores,
} from './rules.js';
import {
  distributeIntoGroups,
  formatRoundDisplayName,
  generateStagesSpec,
  getFormatSignature,
} from './stages.js';

export const STATE_SCHEMA_VERSION = 2;

const MAX_RECENT_SUPPORTERS = 15;
const MAX_EVENT_LOG = 100;

export class TournamentEngine extends EventEmitter {
  constructor({ tribes, matcher, config, rng = Math.random }) {
    super();
    this.tribes = tribes;
    this.tribesById = new Map(tribes.map((t) => [t.id, t]));
    this.matcher = matcher;
    this.config = config;
    this.rng = rng;
    this.streakTracker = new StreakTracker();

    this._initFreshState();
  }

  _initFreshState() {
    this.phase = 'idle'; // idle | draw | final_suspense | active | results | champion
    this.isPaused = false;
    this.pauseReason = '';

    this.stages = generateStagesSpec(this.tribes.length);
    this.stageIndex = 0;
    this.stageGroups = [];
    this.groupIndex = 0;
    this.stageQualifiedIds = [];
    this.eliminatedIds = new Set();

    this.drawAssignments = []; // [{ groupIndex, groupNameAr, tribes: [...] }]
    this.activeTribeIds = [];
    this.roundPoints = {};
    this.roundSupportersByTribe = {};
    this.tieContext = null;

    this.phaseTotalMs = 0;
    this.phaseRemainingMs = 0;
    this._lastTickMs = null;

    this.resultsData = null;
    this.championData = null;

    this.viewers = new Map();
    this.lastHintAtByUser = new Map();
    this.recentSupporters = [];
    this.eventLog = [];
  }

  _log(kind, message, meta = {}) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      kind,
      message,
      meta,
    };
    this.eventLog.unshift(entry);
    if (this.eventLog.length > MAX_EVENT_LOG) {
      this.eventLog.length = MAX_EVENT_LOG;
    }
    this.emit('log', entry);
  }

  _notifyStateChanged() {
    this.emit('stateChanged', this.serialize());
  }

  getCurrentStage() {
    return this.stages[this.stageIndex] || null;
  }

  isFinalStage() {
    const stage = this.getCurrentStage();
    return Boolean(stage?.isFinal);
  }

  isDoublePoints() {
    if (this.phase !== 'active' || this.tieContext) {
      return false;
    }
    const stage = this.getCurrentStage();
    if (!stage) return false;
    const lastSec = stage.isFinal
      ? this.config.tournament.finalDoublePointsLastSeconds
      : this.config.tournament.doublePointsLastSeconds;
    return this.phaseRemainingMs <= lastSec * 1000 && this.phaseRemainingMs > 0;
  }

  /**
   * Starts a fresh tournament from the random World Cup draw.
   */
  startTournament(now = Date.now()) {
    this._initFreshState();
    this.streakTracker.reset();

    const stage0 = this.stages[0];
    const groups = performDraw(this.tribes, stage0.groupCount, this.rng);
    this.stageGroups = groups;
    this.drawAssignments = groups.map((tribeIds, idx) => ({
      groupIndex: idx,
      groupNameAr: formatRoundDisplayName(stage0, idx, false),
      tribes: tribeIds.map((id) => {
        const t = this.tribesById.get(id);
        return { tribeId: t.id, number: t.number, officialName: t.officialName };
      }),
    }));

    this.phase = 'draw';
    this.phaseTotalMs = this.config.tournament.drawDurationSeconds * 1000;
    this.phaseRemainingMs = this.phaseTotalMs;
    this._lastTickMs = now;

    this._log('system', 'Tournament started: random group draw in progress');
    this.emit('phaseChanged', { phase: this.phase });
    this._notifyStateChanged();
  }

  resetTournament() {
    this._initFreshState();
    this.streakTracker.reset();
    this._log('system', 'Tournament reset to idle');
    this.emit('phaseChanged', { phase: this.phase });
    this._notifyStateChanged();
  }

  pause(reason = 'host') {
    if (this.phase === 'idle' || this.phase === 'champion') return false;
    if (this.isPaused && this.pauseReason === reason) return false;
    this.isPaused = true;
    this.pauseReason = reason;
    this._lastTickMs = null;
    this._log('system', `Tournament paused (${reason})`, { reason });
    this.emit('phaseChanged', { phase: this.phase, isPaused: true, pauseReason: reason });
    this._notifyStateChanged();
    return true;
  }

  resume(now = Date.now()) {
    if (!this.isPaused) return false;
    this.isPaused = false;
    this.pauseReason = '';
    this._lastTickMs = now;
    this._log('system', 'Tournament resumed');
    this.emit('phaseChanged', { phase: this.phase, isPaused: false });
    this._notifyStateChanged();
    return true;
  }

  replayRound(now = Date.now()) {
    if (this.phase !== 'active' && this.phase !== 'results') {
      return false;
    }

    if (this.phase === 'results') {
      // Revert any eliminations/qualifications added by the just-finished round if replaying before advance.
      if (this.resultsData) {
        const prevQualifiedIds = this.resultsData.qualifiedTribes.map((t) => t.tribeId);
        const prevEliminatedIds = this.resultsData.eliminatedTribes.map((t) => t.tribeId);
        for (const id of prevEliminatedIds) {
          this.eliminatedIds.delete(id);
        }
        this.stageQualifiedIds = this.stageQualifiedIds.filter((id) => !prevQualifiedIds.includes(id));
        this.activeTribeIds = [
          ...prevQualifiedIds,
          ...prevEliminatedIds,
        ];
      }
      this.resultsData = null;
      this.tieContext = null;
    }

    this._resetRoundScores(this.activeTribeIds);
    const stage = this.getCurrentStage();
    const durationSec = this.tieContext
      ? this.config.tournament.tieBreakerDurationSeconds
      : stage.isFinal
        ? this.config.tournament.finalDurationSeconds
        : this.config.tournament.roundDurationSeconds;

    this.phase = 'active';
    this.phaseTotalMs = durationSec * 1000;
    this.phaseRemainingMs = this.phaseTotalMs;
    this._lastTickMs = now;
    this._returnHomeSupportersForActiveRound();

    this._log('system', 'Current round replayed (points reset to 0)');
    this.emit('roundStart', { roundNameAr: this._getCurrentRoundNameAr(), isReplay: true });
    this.emit('phaseChanged', { phase: this.phase });
    this._notifyStateChanged();
    return true;
  }

  skipToResults(now = Date.now()) {
    if (this.phase !== 'active') return false;
    this.phaseRemainingMs = 0;
    this._finishActiveRound(now);
    return true;
  }

  adjustTribePoints(tribeId, delta, reason = '') {
    const id = Number(tribeId);
    const numericDelta = Number(delta);
    if (!this.tribesById.has(id)) {
      throw new Error(`Unknown tribeId: ${tribeId}`);
    }
    if (!Number.isFinite(numericDelta) || numericDelta === 0) {
      throw new Error('Points adjustment delta must be a non-zero number');
    }
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      throw new Error('Points adjustment requires a reason');
    }
    if (this.phase !== 'active') {
      throw new Error('Manual point adjustment is only available during an active round');
    }
    if (!this.activeTribeIds.includes(id)) {
      throw new Error('Tribe is not active in the current round');
    }

    const prev = this.roundPoints[id] || 0;
    const next = Math.max(0, Math.round(prev + numericDelta));
    this.roundPoints[id] = next;

    const tribe = this.tribesById.get(id);
    this._log(
      'manual_edit',
      `${tribe.officialName}: ${numericDelta > 0 ? `+${numericDelta}` : numericDelta} (${cleanReason})`,
      { tribeId: id, delta: numericDelta, prev, next, reason: cleanReason }
    );
    this._notifyStateChanged();
    return next;
  }

  /**
   * Advances the engine clock using a real or simulated timestamp (ms).
   */
  tick(now = Date.now()) {
    if (this.phase === 'idle' || this.phase === 'champion' || this.isPaused) {
      return;
    }
    if (this._lastTickMs === null) {
      this._lastTickMs = now;
      return;
    }
    const elapsedMs = Math.max(0, now - this._lastTickMs);
    this._lastTickMs = now;
    if (elapsedMs > 0) {
      this.advanceMs(elapsedMs, now);
    }
  }

  /**
   * Deterministic time step helper (ideal for both tick loop and automated simulation tests).
   */
  advanceSeconds(seconds, now = Date.now()) {
    this.advanceMs(seconds * 1000, now);
  }

  advanceMs(ms, now = Date.now()) {
    if (this.phase === 'idle' || this.phase === 'champion' || this.isPaused) {
      return;
    }

    let remainingStep = Math.max(0, ms);
    while (remainingStep > 0 && this.phase !== 'idle' && this.phase !== 'champion' && !this.isPaused) {
      if (this.phaseRemainingMs > remainingStep) {
        this.phaseRemainingMs -= remainingStep;
        remainingStep = 0;
      } else {
        remainingStep -= this.phaseRemainingMs;
        this.phaseRemainingMs = 0;
        this._handlePhaseExpired(now);
      }
    }
    this._lastTickMs = now;
  }

  _handlePhaseExpired(now) {
    if (this.phase === 'draw') {
      this._startGroupRound(now);
      return;
    }
    if (this.phase === 'final_suspense') {
      this._startActiveFinalRound(now);
      return;
    }
    if (this.phase === 'active') {
      this._finishActiveRound(now);
      return;
    }
    if (this.phase === 'results') {
      this._advanceAfterResults(now);
    }
  }

  _resetRoundScores(tribeIds) {
    this.roundPoints = {};
    this.roundSupportersByTribe = {};
    for (const id of tribeIds) {
      this.roundPoints[id] = 0;
      this.roundSupportersByTribe[id] = {};
    }
  }

  _returnHomeSupportersForActiveRound() {
    const activeSet = new Set(this.activeTribeIds);
    for (const viewer of this.viewers.values()) {
      if (viewer.homeTribeId && activeSet.has(viewer.homeTribeId)) {
        viewer.supportTribeId = viewer.homeTribeId;
      }
    }
  }

  _startGroupRound(now) {
    const stage = this.getCurrentStage();
    const groupTribeIds = this.stageGroups[this.groupIndex];
    this.tieContext = null;
    this.resultsData = null;
    this.activeTribeIds = [...groupTribeIds];
    this._resetRoundScores(this.activeTribeIds);
    this._returnHomeSupportersForActiveRound();

    if (stage.isFinal) {
      this.phase = 'final_suspense';
      this.phaseTotalMs = this.config.tournament.finalSuspenseSeconds * 1000;
      this.phaseRemainingMs = this.phaseTotalMs;
      this._lastTickMs = now;
      this._log('system', 'Final suspense countdown started');
      this.emit('phaseChanged', { phase: this.phase });
      this._notifyStateChanged();
      return;
    }

    this.phase = 'active';
    this.phaseTotalMs = this.config.tournament.roundDurationSeconds * 1000;
    this.phaseRemainingMs = this.phaseTotalMs;
    this._lastTickMs = now;

    const roundNameAr = this._getCurrentRoundNameAr();
    this._log('system', `Round started: ${roundNameAr}`);
    this.emit('roundStart', { roundNameAr, isFinal: false, isTieBreaker: false });
    this.emit('phaseChanged', { phase: this.phase });
    this._notifyStateChanged();
  }

  _startActiveFinalRound(now) {
    this.phase = 'active';
    this.phaseTotalMs = this.config.tournament.finalDurationSeconds * 1000;
    this.phaseRemainingMs = this.phaseTotalMs;
    this._lastTickMs = now;
    this._returnHomeSupportersForActiveRound();

    const roundNameAr = this._getCurrentRoundNameAr();
    this._log('system', `Final round started: ${roundNameAr}`);
    this.emit('roundStart', { roundNameAr, isFinal: true, isTieBreaker: false });
    this.emit('phaseChanged', { phase: this.phase });
    this._notifyStateChanged();
  }

  _finishActiveRound(now) {
    const stage = this.getCurrentStage();
    const ranked = rankTribeScores(this.activeTribeIds, this.roundPoints, this.tribesById);
    const advanceCount = this.tieContext ? this.tieContext.slotsNeeded : stage.advancePerGroup;
    const evaluation = evaluateRoundStandings(ranked, advanceCount);

    if (evaluation.hasTie) {
      // Preserve original round winner & supporter context on first tie detection.
      const prevAlreadyQualified = this.tieContext ? this.tieContext.alreadyQualifiedIds : [];
      const prevAlreadyEliminated = this.tieContext ? this.tieContext.alreadyEliminatedIds : [];
      const newlyQualifiedIds = evaluation.strictlyQualified.map((e) => e.tribeId);
      const newlyEliminatedIds = evaluation.strictlyEliminated.map((e) => e.tribeId);

      for (const id of newlyEliminatedIds) {
        this.eliminatedIds.add(id);
      }

      const originalRanked = this.tieContext ? this.tieContext.originalRanked : ranked;
      const originalWinner = originalRanked[0];
      const originalTopSupporter = this.tieContext
        ? this.tieContext.originalTopSupporter
        : getTopSupportersForTribe(this.roundSupportersByTribe, originalWinner.tribeId, 1)[0] || null;

      const tiedIds = evaluation.tiedAtLine.map((e) => e.tribeId);
      const attempt = this.tieContext ? this.tieContext.attempt + 1 : 1;

      this.tieContext = {
        active: true,
        attempt,
        slotsNeeded: evaluation.slotsRemaining,
        alreadyQualifiedIds: [...prevAlreadyQualified, ...newlyQualifiedIds],
        alreadyEliminatedIds: [...prevAlreadyEliminated, ...newlyEliminatedIds],
        tiedTribeIds: tiedIds,
        originalRanked,
        originalTopSupporter,
      };

      this.activeTribeIds = [...tiedIds];
      this._resetRoundScores(this.activeTribeIds);
      this._returnHomeSupportersForActiveRound();

      this.phase = 'active';
      this.phaseTotalMs = this.config.tournament.tieBreakerDurationSeconds * 1000;
      this.phaseRemainingMs = this.phaseTotalMs;
      this._lastTickMs = now;

      this._log(
        'system',
        `Tie-breaker #${attempt} started for ${tiedIds.length} tribes (${evaluation.slotsRemaining} slot(s))`
      );
      this.emit('roundStart', {
        roundNameAr: this._getCurrentRoundNameAr(),
        isTieBreaker: true,
        attempt,
      });
      this.emit('phaseChanged', { phase: this.phase });
      this._notifyStateChanged();
      return;
    }

    // Round resolved without tie (either directly or after tie-breaker).
    let qualifiedEntries;
    let eliminatedEntries;
    let roundWinnerEntry;
    let topSupporter;

    if (this.tieContext) {
      const tieQualIds = new Set([
        ...this.tieContext.alreadyQualifiedIds,
        ...evaluation.strictlyQualified.map((e) => e.tribeId),
      ]);
      const tieElimIds = new Set([
        ...this.tieContext.alreadyEliminatedIds,
        ...evaluation.strictlyEliminated.map((e) => e.tribeId),
      ]);

      for (const id of tieElimIds) {
        this.eliminatedIds.add(id);
      }

      // Use tie-breaker rankings for tied tribes, original rankings for others.
      const tieRankById = new Map(ranked.map((e) => [e.tribeId, e]));
      qualifiedEntries = this.tieContext.originalRanked
        .filter((e) => tieQualIds.has(e.tribeId))
        .map((e) => tieRankById.get(e.tribeId) || e);
      eliminatedEntries = this.tieContext.originalRanked
        .filter((e) => tieElimIds.has(e.tribeId))
        .map((e) => tieRankById.get(e.tribeId) || e);

      roundWinnerEntry = stage.isFinal ? ranked[0] : this.tieContext.originalRanked[0];
      topSupporter = stage.isFinal
        ? getTopSupportersForTribe(this.roundSupportersByTribe, roundWinnerEntry.tribeId, 1)[0] || null
        : this.tieContext.originalTopSupporter;
    } else {
      qualifiedEntries = evaluation.strictlyQualified;
      eliminatedEntries = evaluation.strictlyEliminated;
      for (const e of eliminatedEntries) {
        this.eliminatedIds.add(e.tribeId);
      }
      roundWinnerEntry = ranked[0];
      topSupporter =
        getTopSupportersForTribe(this.roundSupportersByTribe, roundWinnerEntry.tribeId, 1)[0] || null;
    }

    if (stage.isFinal) {
      const winner = qualifiedEntries[0] || ranked[0];
      const runnerUp = eliminatedEntries[0] || ranked[1] || null;
      const topThreeSupporters = getTopSupportersForTribe(
        this.roundSupportersByTribe,
        winner.tribeId,
        3
      );
      this.championData = {
        tribe: winner,
        runnerUp,
        topSupporters: topThreeSupporters,
      };
      this.tieContext = null;
      this.phase = 'champion';
      this.phaseTotalMs = 0;
      this.phaseRemainingMs = 0;
      this._lastTickMs = null;

      this._log('system', `Champion crowned: ${winner.officialName}`);
      this.emit('roundEnd', { isFinal: true, champion: this.championData });
      this.emit('champion', this.championData);
      this.emit('phaseChanged', { phase: this.phase });
      this._notifyStateChanged();
      return;
    }

    // Record qualified tribes for this stage.
    const newlyQualifiedIds = qualifiedEntries.map((e) => e.tribeId);
    this.stageQualifiedIds.push(...newlyQualifiedIds);

    const nextPreview = this._computeNextRoundPreview();
    this.resultsData = {
      roundNameAr: this._getCurrentRoundNameAr(),
      isTieBreaker: Boolean(this.tieContext),
      qualifiedTribes: qualifiedEntries,
      eliminatedTribes: eliminatedEntries,
      roundWinner: roundWinnerEntry,
      topSupporter,
      nextRound: nextPreview,
    };

    this.tieContext = null;
    this.phase = 'results';
    this.phaseTotalMs = this.config.tournament.resultsDisplaySeconds * 1000;
    this.phaseRemainingMs = this.phaseTotalMs;
    this._lastTickMs = now;

    this._log('system', `Round finished: ${this.resultsData.roundNameAr}`);
    this.emit('roundEnd', this.resultsData);
    this.emit('phaseChanged', { phase: this.phase });
    this._notifyStateChanged();
  }

  _computeNextRoundPreview() {
    const currentStage = this.getCurrentStage();
    if (!currentStage) return null;

    if (this.groupIndex + 1 < this.stageGroups.length) {
      const nextGroupIdx = this.groupIndex + 1;
      const nextIds = this.stageGroups[nextGroupIdx];
      return {
        roundNameAr: formatRoundDisplayName(currentStage, nextGroupIdx, false),
        isFinal: currentStage.isFinal,
        tribes: nextIds.map((id) => {
          const t = this.tribesById.get(id);
          return { tribeId: t.id, number: t.number, officialName: t.officialName };
        }),
      };
    }

    const nextStage = this.stages[this.stageIndex + 1];
    if (!nextStage) return null;
    const nextGroups = distributeIntoGroups(this.stageQualifiedIds, nextStage.groupCount);
    const nextIds = nextGroups[0] || [];
    return {
      roundNameAr: formatRoundDisplayName(nextStage, 0, false),
      isFinal: nextStage.isFinal,
      tribes: nextIds.map((id) => {
        const t = this.tribesById.get(id);
        return { tribeId: t.id, number: t.number, officialName: t.officialName };
      }),
    };
  }

  _advanceAfterResults(now) {
    if (this.groupIndex + 1 < this.stageGroups.length) {
      this.groupIndex += 1;
      this._startGroupRound(now);
      return;
    }

    const nextStageIndex = this.stageIndex + 1;
    if (nextStageIndex >= this.stages.length) {
      // Safety fallback; final transitions directly to champion.
      this.phase = 'champion';
      this._notifyStateChanged();
      return;
    }

    const nextStage = this.stages[nextStageIndex];
    this.stageIndex = nextStageIndex;
    this.stageGroups = distributeIntoGroups(this.stageQualifiedIds, nextStage.groupCount);
    this.stageQualifiedIds = [];
    this.groupIndex = 0;

    this._startGroupRound(now);
  }

  _getCurrentRoundNameAr() {
    const stage = this.getCurrentStage();
    if (!stage) return '';
    return formatRoundDisplayName(stage, this.groupIndex, Boolean(this.tieContext));
  }

  _upsertViewer(viewerData) {
    const existing = this.viewers.get(viewerData.userId);
    if (existing) {
      if (viewerData.displayName) existing.displayName = viewerData.displayName;
      if (viewerData.profilePictureUrl) existing.profilePictureUrl = viewerData.profilePictureUrl;
      return existing;
    }
    const created = {
      userId: viewerData.userId,
      displayName: viewerData.displayName,
      profilePictureUrl: viewerData.profilePictureUrl || '',
      homeTribeId: null,
      supportTribeId: null,
    };
    this.viewers.set(created.userId, created);
    return created;
  }

  /**
   * Processes a normalized internal comment or gift event.
   */
  handleEvent(event, now = event?.timestamp || Date.now()) {
    if (!event || typeof event !== 'object') {
      return { ignored: true, reason: 'invalid_event' };
    }
    if (event.type === 'comment') {
      return this._handleCommentEvent(event, now);
    }
    if (event.type === 'gift') {
      return this._handleGiftEvent(event, now);
    }
    return { ignored: true, reason: 'unsupported_event_type' };
  }

  _handleCommentEvent(event, now) {
    const viewer = this._upsertViewer(event.viewer);
    const matchedTribe = this.matcher.matchComment(event.comment);

    if (!matchedTribe) {
      this._log('ignored_comment', `${viewer.displayName}: ${event.comment}`, {
        userId: viewer.userId,
      });
      return { matched: false, viewer };
    }

    const activeSet = new Set(this.activeTribeIds);
    const isRoundRunning = this.phase === 'active';
    const homeIsActive = Boolean(viewer.homeTribeId && activeSet.has(viewer.homeTribeId));
    const chosenIsActive = activeSet.has(matchedTribe.id);

    if (!viewer.homeTribeId) {
      viewer.homeTribeId = matchedTribe.id;
      viewer.supportTribeId = matchedTribe.id;
    } else if (homeIsActive) {
      // Viewer's home tribe is active; picking another tribe switches their tribe.
      viewer.homeTribeId = matchedTribe.id;
      viewer.supportTribeId = matchedTribe.id;
    } else if (isRoundRunning && chosenIsActive) {
      // Home tribe is eliminated or waiting; temporarily support an active tribe in this round.
      viewer.supportTribeId = matchedTribe.id;
    } else {
      // Between rounds or switching to another non-active tribe updates home tribe.
      viewer.homeTribeId = matchedTribe.id;
      viewer.supportTribeId = matchedTribe.id;
    }

    this._log(
      'matched_comment',
      `${viewer.displayName} -> ${matchedTribe.officialName} (#${matchedTribe.number})`,
      {
        userId: viewer.userId,
        homeTribeId: viewer.homeTribeId,
        supportTribeId: viewer.supportTribeId,
        comment: event.comment,
      }
    );

    this.emit('commentMatched', {
      viewer: { ...viewer },
      tribe: matchedTribe,
      timestamp: now,
    });
    this._notifyStateChanged();

    return {
      matched: true,
      tribe: matchedTribe,
      viewer: { ...viewer },
    };
  }

  _handleGiftEvent(event, now) {
    const viewer = this._upsertViewer(event.viewer);
    const delta = this.streakTracker.consumeDelta(event, now);

    if (delta <= 0) {
      return { counted: false, pointsAdded: 0, reason: 'streak_duplicate' };
    }

    if (this.phase !== 'active' || this.isPaused) {
      const reason = this.isPaused ? 'paused' : 'inactive_phase';
      this._log(
        'gift',
        `Ignored gift (${reason}): ${viewer.displayName} sent ${event.giftName}`,
        { userId: viewer.userId, reason }
      );
      return { counted: false, pointsAdded: 0, reason };
    }

    const activeSet = new Set(this.activeTribeIds);
    if (!viewer.supportTribeId || !activeSet.has(viewer.supportTribeId)) {
      const cooldownMs = (this.config.tournament.outsideRoundHintCooldownSeconds || 60) * 1000;
      const lastHint = this.lastHintAtByUser.get(viewer.userId) || 0;
      let hintShown = false;

      if (now - lastHint >= cooldownMs) {
        this.lastHintAtByUser.set(viewer.userId, now);
        hintShown = true;
        this.emit('outsideRoundHint', {
          viewer: { ...viewer },
          message: STRINGS_AR.game.outsideRoundHint,
          timestamp: now,
        });
      }

      this._log(
        'gift',
        `Ignored gift (outside round): ${viewer.displayName} sent ${event.giftName}`,
        { userId: viewer.userId, hintShown }
      );

      return { counted: false, pointsAdded: 0, reason: 'outside_round', hintShown };
    }

    const multiplier = this.isDoublePoints() ? 2 : 1;
    const pointsAdded = giftToPoints({
      diamondCount: event.diamondCount,
      quantity: delta,
      multiplier,
    });

    if (pointsAdded <= 0) {
      return { counted: false, pointsAdded: 0, reason: 'zero_value' };
    }

    const tribeId = viewer.supportTribeId;
    const tribe = this.tribesById.get(tribeId);

    this.roundPoints[tribeId] = (this.roundPoints[tribeId] || 0) + pointsAdded;
    if (!this.roundSupportersByTribe[tribeId]) {
      this.roundSupportersByTribe[tribeId] = {};
    }
    const existingSupporter = this.roundSupportersByTribe[tribeId][viewer.userId];
    if (existingSupporter) {
      existingSupporter.displayName = viewer.displayName;
      existingSupporter.profilePictureUrl = viewer.profilePictureUrl;
      existingSupporter.points += pointsAdded;
    } else {
      this.roundSupportersByTribe[tribeId][viewer.userId] = {
        userId: viewer.userId,
        displayName: viewer.displayName,
        profilePictureUrl: viewer.profilePictureUrl,
        points: pointsAdded,
      };
    }

    const isLarge = pointsAdded >= (this.config.points.largeGiftThreshold || 100);
    const giftSummary = {
      id: `${now}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: now,
      viewer: {
        userId: viewer.userId,
        displayName: viewer.displayName,
        profilePictureUrl: viewer.profilePictureUrl,
      },
      tribeId,
      tribeName: tribe.officialName,
      giftName: event.giftName,
      diamondCount: event.diamondCount,
      quantity: delta,
      multiplier,
      points: pointsAdded,
      isLarge,
    };

    this.recentSupporters.unshift(giftSummary);
    if (this.recentSupporters.length > MAX_RECENT_SUPPORTERS) {
      this.recentSupporters.length = MAX_RECENT_SUPPORTERS;
    }

    this._log(
      'gift',
      `${viewer.displayName} -> ${tribe.officialName}: +${pointsAdded} (${event.giftName} x${delta}${multiplier === 2 ? ' [x2]' : ''})`,
      giftSummary
    );

    this.emit('giftCounted', giftSummary);
    this._notifyStateChanged();

    return {
      counted: true,
      pointsAdded,
      tribeId,
      multiplier,
      isLarge,
    };
  }

  getSnapshot() {
    const stage = this.getCurrentStage();
    const ranked = rankTribeScores(this.activeTribeIds, this.roundPoints, this.tribesById);
    const leaderPoints = ranked[0]?.points || 0;

    const lanes = ranked.map((entry) => ({
      ...entry,
      progress: computeLaneProgress(entry.points, leaderPoints),
    }));

    return {
      phase: this.phase,
      isPaused: this.isPaused,
      pauseReason: this.pauseReason,
      stageIndex: this.stageIndex,
      totalStages: this.stages.length,
      isFinal: Boolean(stage?.isFinal),
      isTieBreaker: Boolean(this.tieContext),
      isDoublePoints: this.isDoublePoints(),
      roundNameAr: this._getCurrentRoundNameAr(),
      remainingSeconds: Math.ceil(this.phaseRemainingMs / 1000),
      totalSeconds: Math.ceil(this.phaseTotalMs / 1000),
      remainingTribesCount: this.tribes.length - this.eliminatedIds.size,
      leader: lanes[0] || null,
      lanes,
      drawAssignments: this.drawAssignments,
      resultsData: this.resultsData,
      championData: this.championData,
      recentSupporters: this.recentSupporters,
      eventLog: this.eventLog,
      allTribes: this.tribes.map((t) => ({
        id: t.id,
        number: t.number,
        officialName: t.officialName,
        eliminated: this.eliminatedIds.has(t.id),
        active: this.activeTribeIds.includes(t.id),
      })),
    };
  }

  serialize() {
    return {
      version: STATE_SCHEMA_VERSION,
      formatSignature: getFormatSignature(this.tribes.length),
      savedAt: Date.now(),
      tribeCount: this.tribes.length,
      phase: this.phase,
      isPaused: this.isPaused,
      pauseReason: this.pauseReason,
      stageIndex: this.stageIndex,
      stageGroups: this.stageGroups,
      groupIndex: this.groupIndex,
      stageQualifiedIds: this.stageQualifiedIds,
      eliminatedIds: [...this.eliminatedIds],
      drawAssignments: this.drawAssignments,
      activeTribeIds: this.activeTribeIds,
      roundPoints: this.roundPoints,
      roundSupportersByTribe: this.roundSupportersByTribe,
      tieContext: this.tieContext,
      phaseTotalMs: this.phaseTotalMs,
      phaseRemainingMs: this.phaseRemainingMs,
      resultsData: this.resultsData,
      championData: this.championData,
      viewers: [...this.viewers.values()],
      recentSupporters: this.recentSupporters,
      eventLog: this.eventLog,
    };
  }

  static isSavedStateCompatible(saved, tribeCount) {
    if (!saved || typeof saved !== 'object') {
      return { compatible: false, reason: 'missing_saved_state' };
    }
    if (saved.version !== STATE_SCHEMA_VERSION) {
      return { compatible: false, reason: 'legacy_state_version' };
    }
    if (saved.tribeCount !== tribeCount) {
      return { compatible: false, reason: 'tribe_count_mismatch' };
    }

    let expectedSignature;
    let stages;
    try {
      expectedSignature = getFormatSignature(tribeCount);
      stages = generateStagesSpec(tribeCount);
    } catch {
      return { compatible: false, reason: 'unsupported_tribe_count' };
    }

    if (saved.formatSignature !== expectedSignature) {
      return { compatible: false, reason: 'format_signature_mismatch' };
    }

    const phase = saved.phase || 'idle';
    if (phase === 'idle') {
      return { compatible: true };
    }

    const validPhases = new Set(['draw', 'final_suspense', 'active', 'results', 'champion']);
    if (!validPhases.has(phase)) {
      return { compatible: false, reason: 'unknown_phase' };
    }

    const sIdx = saved.stageIndex;
    if (!Number.isInteger(sIdx) || sIdx < 0 || sIdx >= stages.length) {
      return { compatible: false, reason: 'invalid_stage_index' };
    }

    const stageSpec = stages[sIdx];
    const groups = saved.stageGroups;
    if (!Array.isArray(groups) || groups.length !== stageSpec.groupCount) {
      return { compatible: false, reason: 'group_count_mismatch' };
    }
    for (const grp of groups) {
      if (!Array.isArray(grp) || grp.length !== stageSpec.groupSize) {
        return { compatible: false, reason: 'group_size_mismatch' };
      }
    }

    const gIdx = saved.groupIndex;
    if (!Number.isInteger(gIdx) || gIdx < 0 || gIdx >= stageSpec.groupCount) {
      return { compatible: false, reason: 'invalid_group_index' };
    }

    if (Array.isArray(saved.activeTribeIds) && saved.activeTribeIds.length > stageSpec.groupSize) {
      return { compatible: false, reason: 'active_tribes_overflow' };
    }

    return { compatible: true };
  }

  static fromSavedState(saved, { tribes, matcher, config, rng = Math.random }) {
    const engine = new TournamentEngine({ tribes, matcher, config, rng });
    const check = TournamentEngine.isSavedStateCompatible(saved, tribes.length);
    if (!check.compatible) {
      return engine;
    }

    engine.phase = saved.phase || 'idle';
    engine.isPaused = Boolean(saved.isPaused);
    engine.pauseReason = saved.pauseReason || '';
    engine.stageIndex = Number(saved.stageIndex || 0);
    engine.stageGroups = Array.isArray(saved.stageGroups) ? saved.stageGroups : [];
    engine.groupIndex = Number(saved.groupIndex || 0);
    engine.stageQualifiedIds = Array.isArray(saved.stageQualifiedIds) ? saved.stageQualifiedIds : [];
    engine.eliminatedIds = new Set(Array.isArray(saved.eliminatedIds) ? saved.eliminatedIds : []);
    engine.drawAssignments = Array.isArray(saved.drawAssignments) ? saved.drawAssignments : [];
    engine.activeTribeIds = Array.isArray(saved.activeTribeIds) ? saved.activeTribeIds : [];
    engine.roundPoints = saved.roundPoints || {};
    engine.roundSupportersByTribe = saved.roundSupportersByTribe || {};
    engine.tieContext = saved.tieContext || null;
    engine.phaseTotalMs = Number(saved.phaseTotalMs || 0);
    engine.phaseRemainingMs = Number(saved.phaseRemainingMs || 0);
    engine.resultsData = saved.resultsData || null;
    engine.championData = saved.championData || null;
    engine.recentSupporters = Array.isArray(saved.recentSupporters) ? saved.recentSupporters : [];
    engine.eventLog = Array.isArray(saved.eventLog) ? saved.eventLog : [];

    engine.viewers = new Map();
    if (Array.isArray(saved.viewers)) {
      for (const v of saved.viewers) {
        if (v?.userId) {
          engine.viewers.set(v.userId, { ...v });
        }
      }
    }

    return engine;
  }
}
