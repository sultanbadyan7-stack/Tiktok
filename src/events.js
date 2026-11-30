const MAX_DISPLAY_NAME_LENGTH = 40;
const MAX_COMMENT_LENGTH = 200;

export function sanitizeText(value, maxLength = 80) {
  if (value === null || value === undefined) return '';
  const cleaned = String(value)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLength) return cleaned;
  return cleaned.slice(0, maxLength);
}

export function sanitizePictureUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

export function normalizeViewer(rawViewer = {}) {
  const userId = sanitizeText(rawViewer.userId ?? rawViewer.id ?? '', 64);
  const uniqueId = sanitizeText(rawViewer.uniqueId ?? '', 64);
  const nickname = sanitizeText(rawViewer.nickname ?? rawViewer.displayName ?? '', MAX_DISPLAY_NAME_LENGTH);
  const displayName = nickname || uniqueId || 'مشاهد';
  const profilePictureUrl = sanitizePictureUrl(rawViewer.profilePictureUrl ?? rawViewer.avatarUrl ?? '');

  return {
    userId: userId || (uniqueId ? `handle:${uniqueId}` : ''),
    displayName,
    profilePictureUrl,
  };
}

export function createCommentEvent({
  source = 'tiktok',
  timestamp = Date.now(),
  viewer,
  comment,
}) {
  const normalizedViewer = normalizeViewer(viewer);
  if (!normalizedViewer.userId) {
    throw new Error('Comment event requires viewer.userId or uniqueId');
  }
  return {
    type: 'comment',
    source: source === 'test' ? 'test' : 'tiktok',
    timestamp: Number.isFinite(Number(timestamp)) ? Number(timestamp) : Date.now(),
    viewer: normalizedViewer,
    comment: sanitizeText(comment, MAX_COMMENT_LENGTH),
  };
}

export function createGiftEvent({
  source = 'tiktok',
  timestamp = Date.now(),
  viewer,
  giftId,
  giftName = '',
  diamondCount = 0,
  repeatCount = 1,
  repeatEnd = true,
  giftType = 0,
  streakId = '',
  rawFields = undefined,
}) {
  const normalizedViewer = normalizeViewer(viewer);
  if (!normalizedViewer.userId) {
    throw new Error('Gift event requires viewer.userId or uniqueId');
  }

  const parsedDiamond = Number(diamondCount);
  const parsedRepeat = Number(repeatCount);
  const parsedType = Number(giftType);

  return {
    type: 'gift',
    source: source === 'test' ? 'test' : 'tiktok',
    timestamp: Number.isFinite(Number(timestamp)) ? Number(timestamp) : Date.now(),
    viewer: normalizedViewer,
    giftId: sanitizeText(giftId ?? '0', 64) || '0',
    giftName: sanitizeText(giftName || 'هدية', 60) || 'هدية',
    diamondCount: Number.isFinite(parsedDiamond) && parsedDiamond >= 0 ? parsedDiamond : 0,
    repeatCount: Number.isFinite(parsedRepeat) && parsedRepeat > 0 ? Math.floor(parsedRepeat) : 1,
    repeatEnd: Boolean(repeatEnd),
    giftType: Number.isFinite(parsedType) ? parsedType : 0,
    streakId: sanitizeText(streakId ?? '', 80),
    ...(rawFields !== undefined ? { rawFields } : {}),
  };
}
