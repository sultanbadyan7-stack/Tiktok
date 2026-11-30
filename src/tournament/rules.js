/**
 * Tunable lane movement scale: returns normalized progress in [minProgress, 1.0].
 * Ensures the leader is always at 1.0 and nobody sits completely at 0.
 */
export function computeLaneProgress(points, leaderPoints, minProgress = 0.06) {
  const safePoints = Math.max(0, Number(points) || 0);
  const safeLeader = Math.max(0, Number(leaderPoints) || 0);
  if (safeLeader <= 0 || safePoints <= 0) {
    return minProgress;
  }
  const ratio = safePoints / safeLeader;
  return Math.min(1, Math.max(minProgress, minProgress + (1 - minProgress) * ratio));
}

/**
 * Sorts tribe entries by points descending, then tribe number ascending for deterministic ties.
 */
export function rankTribeScores(tribeIds, pointsMap, tribesById) {
  return [...tribeIds]
    .map((tribeId) => {
      const tribe = tribesById.get(tribeId);
      return {
        tribeId,
        number: tribe ? tribe.number : tribeId,
        officialName: tribe ? tribe.officialName : String(tribeId),
        points: Math.max(0, Number(pointsMap[tribeId] || 0)),
      };
    })
    .sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      return a.number - b.number;
    })
    .map((entry, idx) => ({
      ...entry,
      rank: idx + 1,
    }));
}

/**
 * Evaluates round standings against advanceCount and detects ties at the qualification line.
 */
export function evaluateRoundStandings(rankedEntries, advanceCount) {
  if (rankedEntries.length <= advanceCount) {
    return {
      hasTie: false,
      strictlyQualified: rankedEntries,
      tiedAtLine: [],
      strictlyEliminated: [],
      slotsRemaining: 0,
    };
  }

  const cutoffPoints = rankedEntries[advanceCount - 1].points;
  const nextPoints = rankedEntries[advanceCount].points;

  if (cutoffPoints !== nextPoints) {
    return {
      hasTie: false,
      strictlyQualified: rankedEntries.slice(0, advanceCount),
      tiedAtLine: [],
      strictlyEliminated: rankedEntries.slice(advanceCount),
      slotsRemaining: 0,
    };
  }

  const strictlyQualified = rankedEntries.filter((e) => e.points > cutoffPoints);
  const tiedAtLine = rankedEntries.filter((e) => e.points === cutoffPoints);
  const strictlyEliminated = rankedEntries.filter((e) => e.points < cutoffPoints);
  const slotsRemaining = advanceCount - strictlyQualified.length;

  return {
    hasTie: true,
    cutoffPoints,
    strictlyQualified,
    tiedAtLine,
    strictlyEliminated,
    slotsRemaining,
  };
}

/**
 * Returns sorted top supporters for a given tribe from per-round supporter totals.
 * roundSupportersByTribe: { [tribeId]: { [userId]: { userId, displayName, profilePictureUrl, points } } }
 */
export function getTopSupportersForTribe(roundSupportersByTribe, tribeId, limit = 3) {
  const bucket = roundSupportersByTribe?.[tribeId];
  if (!bucket) return [];
  return Object.values(bucket)
    .filter((s) => s.points > 0)
    .sort((a, b) => b.points - a.points)
    .slice(0, limit)
    .map((s) => ({ ...s }));
}
