import { buildApp } from './app.js';
import { Safe } from './auth.js';
import { openDb } from './db.js';
import { Engine } from './engine.js';
import { Market } from './market.js';
import { Telegram } from './telegram.js';

const env = process.env;
const live = env.NODE_ENV === 'production' || Boolean(env.RENDER);
const list = (value: string | undefined, fallback: string[]) =>
  value
    ? value.split(',').map((item) => item.trim().replace(/\/$/, '')).filter(Boolean)
    : fallback;

if (live && !env.DATABASE_URL) {
  console.error('DATABASE_URL is missing. Render deletes local files when it sleeps, so alerts need a hosted database.');
  process.exit(1);
}
if (live && (env.APP_SECRET ?? '').length < 16) {
  console.error('APP_SECRET is missing or too short. Set it to a long random text.');
  process.exit(1);
}

if (live && !env.WEB_URL) {
  console.warn('WEB_URL is not set, so browsers will be refused. Set it to the address of your Vercel app.');
}

const secret = env.APP_SECRET ?? 'only-for-your-own-computer';
const db = await openDb(env.DATABASE_URL, './data');
const markets = {
  spot: new Market(
    list(env.BINANCE_REST, ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api-gcp.binance.com']),
  ),
  futures: new Market(list(env.BINANCE_FUTURES_REST, ['https://fapi.binance.com']), '/fapi/v1'),
};
const telegram = new Telegram(db, env.TELEGRAM_BOT_TOKEN, new Safe(secret), env.TELEGRAM_API);
const engine = new Engine(
  db,
  markets,
  telegram,
  {
    spot: list(env.BINANCE_STREAM, ['wss://data-stream.binance.vision', 'wss://stream.binance.com:9443']),
    futures: list(env.BINANCE_FUTURES_STREAM, ['wss://fstream.binance.com']),
  },
  env.OLD_PRICES === 'on',
);
const app = await buildApp({
  db,
  engine,
  markets,
  telegram,
  secret,
  origins: live ? list(env.WEB_URL, []) : true,
  inviteCode: env.INVITE_CODE,
});

const port = Number(env.PORT) || 4000;
await app.listen({ port, host: '0.0.0.0' });
console.log(`Alert server is running on port ${port}`);

// Answer requests first, then read the missed prices, so a waking server feels quick.
engine.start().catch((error) => {
  console.error('Could not start watching alerts:', error);
  process.exit(1); // Render starts it again
});

let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    await app.close();
    await engine.stop().catch((error) => console.warn(error.message));
    await db.close();
    process.exit(0);
  });
}
