import { STRINGS_AR } from '../strings.ar.js';

/**
 * Data-driven tournament structure definitions by tribe count (20 or 40).
 * Each stage defines groupCount, groupSize, advancePerGroup, and timing/theme flags.
 */
export const TOURNAMENT_FORMATS = {
  20: [
    {
      stageIndex: 0,
      key: 'groupStage',
      nameAr: STRINGS_AR.stages.groupStage,
      groupCount: 2,
      groupSize: 10,
      advancePerGroup: 5,
      isFinal: false,
    },
    {
      stageIndex: 1,
      key: 'quarterFinal',
      nameAr: STRINGS_AR.stages.quarterFinal,
      groupCount: 1,
      groupSize: 10,
      advancePerGroup: 5,
      isFinal: false,
    },
    {
      stageIndex: 2,
      key: 'semiFinal',
      nameAr: STRINGS_AR.stages.semiFinal,
      groupCount: 1,
      groupSize: 5,
      advancePerGroup: 2,
      isFinal: false,
    },
    {
      stageIndex: 3,
      key: 'final',
      nameAr: STRINGS_AR.stages.final,
      groupCount: 1,
      groupSize: 2,
      advancePerGroup: 1,
      isFinal: true,
    },
  ],
  40: [
    {
      stageIndex: 0,
      key: 'groupStage',
      nameAr: STRINGS_AR.stages.groupStage,
      groupCount: 4,
      groupSize: 10,
      advancePerGroup: 5,
      isFinal: false,
    },
    {
      stageIndex: 1,
      key: 'roundOf16',
      nameAr: STRINGS_AR.stages.roundOf16,
      groupCount: 2,
      groupSize: 10,
      advancePerGroup: 5,
      isFinal: false,
    },
    {
      stageIndex: 2,
      key: 'quarterFinal',
      nameAr: STRINGS_AR.stages.quarterFinal,
      groupCount: 1,
      groupSize: 10,
      advancePerGroup: 5,
      isFinal: false,
    },
    {
      stageIndex: 3,
      key: 'semiFinal',
      nameAr: STRINGS_AR.stages.semiFinal,
      groupCount: 1,
      groupSize: 5,
      advancePerGroup: 2,
      isFinal: false,
    },
    {
      stageIndex: 4,
      key: 'final',
      nameAr: STRINGS_AR.stages.final,
      groupCount: 1,
      groupSize: 2,
      advancePerGroup: 1,
      isFinal: true,
    },
  ],
};

export function generateStagesSpec(tribeCount) {
  const template = TOURNAMENT_FORMATS[tribeCount];
  if (!template) {
    throw new Error(`Unsupported tribe count ${tribeCount}; expected 20 or 40.`);
  }
  return template.map((stage) => ({ ...stage }));
}

const ARABIC_GROUP_LETTERS = ['أ', 'ب', 'ج', 'د', 'هـ', 'و'];

export function formatRoundDisplayName(stageSpec, groupIndex, isTieBreaker = false) {
  if (isTieBreaker) {
    return `${STRINGS_AR.stages.tieBreaker} — ${stageSpec.nameAr}`;
  }
  if (stageSpec.groupCount > 1) {
    const letter = ARABIC_GROUP_LETTERS[groupIndex] || String(groupIndex + 1);
    return `${stageSpec.nameAr} - ${STRINGS_AR.stages.groupLabel} ${letter}`;
  }
  return stageSpec.nameAr;
}

/**
 * Distributes qualified tribe IDs from the completed stage into groups for the next stage.
 * Uses round-robin interleaving across nextStage.groupCount so group winners are balanced.
 */
export function distributeIntoGroups(tribeIds, groupCount) {
  const groups = Array.from({ length: groupCount }, () => []);
  for (let i = 0; i < tribeIds.length; i += 1) {
    groups[i % groupCount].push(tribeIds[i]);
  }
  return groups;
}
