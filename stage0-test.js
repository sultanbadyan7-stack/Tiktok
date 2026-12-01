// Stage 0 discovery script: connects to a TikTok LIVE stream via TikSync and logs chat and gift events.
// Usage: TIKSYNC_API_KEY=... node stage0-test.js <broadcaster_username>

import tiksyncPkg from 'tiksync';

const { TikSync, TikSyncEvents } = tiksyncPkg;

const rawUsername = process.argv[2] || process.env.TIKTOK_USERNAME || '';
const uniqueId = rawUsername.trim().replace(/^@/, '');
const apiKey = process.env.TIKSYNC_API_KEY?.trim() || '';

if (!uniqueId) {
  console.error('Usage: TIKSYNC_API_KEY=your_key node stage0-test.js <broadcaster_username>');
  console.error('Example: TIKSYNC_API_KEY=your_key node stage0-test.js some_live_user');
  process.exit(1);
}

if (!apiKey) {
  console.error('Error: TIKSYNC_API_KEY environment variable is required.');
  console.error('Set it in your shell: export TIKSYNC_API_KEY="your_key"');
  process.exit(1);
}

const safeJson = (value) =>
  JSON.stringify(
    value,
    (_key, val) => (typeof val === 'bigint' ? val.toString() : val),
    2
  );

console.log(`Connecting to TikTok LIVE via TikSync for @${uniqueId}...`);
console.log('TIKSYNC_API_KEY provided: YES (hidden)');

const connection = new TikSync(uniqueId, { apiKey });

connection.on(TikSyncEvents.CONNECTED, (state) => {
  console.log(`\n[CONNECTED] roomId=${state?.roomId ?? 'unknown'}, viewers=${state?.viewerCount ?? 0}`);
  console.log('Listening for chat comments and gifts... Press Ctrl+C to stop.\n');
});

connection.on(TikSyncEvents.DISCONNECTED, (ev) => {
  console.log(`\n[DISCONNECTED] code=${ev?.code ?? 'unknown'}, reason=${ev?.reason ?? 'none'}`);
});

connection.on(TikSyncEvents.STREAM_END, (ev) => {
  console.log(`\n[STREAM_END] action=${ev?.action ?? 'unknown'}`);
});

connection.on(TikSyncEvents.ERROR, (err) => {
  console.error('\n[ERROR]', err?.message || err);
});

connection.on(TikSyncEvents.CHAT, (data) => {
  const userId = data?.userId ?? data?.user?.userId ?? '';
  const handle = data?.uniqueId ?? data?.user?.uniqueId ?? '';
  const nickname = data?.nickname ?? data?.user?.nickname ?? '';
  const comment = data?.comment ?? data?.text ?? '';
  console.log(`[CHAT] @${handle} (${nickname}, userId=${userId}): ${comment}`);
});

connection.on(TikSyncEvents.GIFT, (data) => {
  const userId = data?.userId ?? data?.user?.userId ?? '';
  const handle = data?.uniqueId ?? data?.user?.uniqueId ?? '';
  const nickname = data?.nickname ?? data?.user?.nickname ?? '';
  const giftId = data?.giftId ?? data?.giftDetails?.giftId ?? '';
  const giftName = data?.giftName ?? data?.giftDetails?.giftName ?? data?.extendedGiftInfo?.name ?? 'unknown';
  const diamondCount = data?.diamondCount ?? data?.diamond_count ?? data?.giftDetails?.diamondCount ?? data?.extendedGiftInfo?.diamond_count ?? 'unknown';
  const giftType = data?.giftType ?? data?.giftDetails?.giftType ?? data?.extendedGiftInfo?.type ?? 'unknown';
  const repeatCount = data?.repeatCount ?? 'unknown';
  const repeatEnd = data?.repeatEnd ?? data?.repeat_end ?? 'not_provided';
  const groupId = data?.streakId ?? data?.groupId ?? '';

  console.log('\n==================================================');
  console.log(
    `[GIFT] @${handle} (${nickname}, userId=${userId}) -> ${giftName} (giftId=${giftId}) | diamondCount=${diamondCount} | repeatCount=${repeatCount} | repeatEnd=${repeatEnd} | giftType=${giftType} | streakId=${groupId}`
  );
  console.log('--- RAW GIFT EVENT FIELDS ---');
  console.log(safeJson(data));
  console.log('==================================================\n');
});

const shutdown = () => {
  try {
    connection.disconnect();
  } catch {
    // Ignore
  }
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// Note: TikSync.connect() resolves only on error/close; connection success emits TikSyncEvents.CONNECTED.
Promise.resolve(connection.connect()).catch((err) => {
  console.error('\n[CONNECTION FAILED]', err?.name || 'Error', '-', err?.message || err);
  console.error('Make sure the account is currently LIVE and the username/API key are valid.');
  process.exit(1);
});
