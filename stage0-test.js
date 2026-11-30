// Stage 0 discovery script: connects to a TikTok LIVE stream and logs comments and raw gift fields.
// Usage: node stage0-test.js <broadcaster_username>

import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector';

const rawUsername = process.argv[2] || process.env.TIKTOK_USERNAME || '';
const uniqueId = rawUsername.trim().replace(/^@/, '');
const signApiKey = process.env.TIKTOK_SIGN_API_KEY?.trim() || undefined;

if (!uniqueId) {
  console.error('Usage: node stage0-test.js <broadcaster_username>');
  console.error('Example: node stage0-test.js some_live_user');
  console.error('Optional env var: TIKTOK_SIGN_API_KEY=your_key');
  process.exit(1);
}

const safeJson = (value) =>
  JSON.stringify(
    value,
    (_key, val) => (typeof val === 'bigint' ? val.toString() : val),
    2
  );

console.log(`Connecting to TikTok LIVE for @${uniqueId}...`);
console.log(`Sign API key provided: ${signApiKey ? 'YES (hidden)' : 'NO (using default free Euler Stream tier)'}`);

const connection = new TikTokLiveConnection(uniqueId, {
  enableExtendedGiftInfo: true,
  processInitialData: false,
  ...(signApiKey ? { signApiKey } : {}),
});

connection.on(ControlEvent.CONNECTED, (state) => {
  console.log(`\n[CONNECTED] roomId=${state.roomId}, availableGifts=${state.availableGifts ? 'loaded' : 'not loaded'}`);
  console.log('Listening for chat comments and gifts... Press Ctrl+C to stop.\n');
});

connection.on(ControlEvent.DISCONNECTED, (ev) => {
  console.log(`\n[DISCONNECTED] code=${ev?.code ?? 'unknown'}, reason=${ev?.reason ?? 'none'}`);
});

connection.on(ControlEvent.ERROR, (err) => {
  console.error('\n[ERROR]', err?.info || '', err?.exception?.message || err);
});

connection.on(WebcastEvent.CHAT, (data) => {
  const userId = data?.user?.userId ?? data?.userId ?? '';
  const handle = data?.user?.uniqueId ?? '';
  const nickname = data?.user?.nickname ?? '';
  const comment = data?.comment ?? '';
  console.log(`[CHAT] @${handle} (${nickname}, userId=${userId}): ${comment}`);
});

connection.on(WebcastEvent.GIFT, (data) => {
  const userId = data?.user?.userId ?? '';
  const handle = data?.user?.uniqueId ?? '';
  const nickname = data?.user?.nickname ?? '';
  const giftId = data?.giftId ?? '';
  const giftName = data?.giftDetails?.giftName ?? data?.extendedGiftInfo?.name ?? 'unknown';
  const diamondCount = data?.giftDetails?.diamondCount ?? data?.extendedGiftInfo?.diamond_count ?? 'unknown';
  const giftType = data?.giftDetails?.giftType ?? data?.extendedGiftInfo?.type ?? 'unknown';
  const repeatCount = data?.repeatCount ?? 'unknown';
  const repeatEnd = data?.repeatEnd ?? 'unknown';
  const groupId = data?.groupId ?? '';

  console.log('\n==================================================');
  console.log(
    `[GIFT] @${handle} (${nickname}, userId=${userId}) -> ${giftName} (giftId=${giftId}) | diamondCount=${diamondCount} | repeatCount=${repeatCount} | repeatEnd=${repeatEnd} | giftType=${giftType} | groupId=${groupId}`
  );
  console.log('--- RAW GIFT EVENT FIELDS ---');
  console.log(safeJson(data));
  console.log('==================================================\n');
});

try {
  await connection.connect();
} catch (err) {
  console.error('\n[CONNECTION FAILED]', err?.name || 'Error', '-', err?.message || err);
  console.error('Make sure the account is currently LIVE and the username is spelled correctly.');
  process.exit(1);
}
