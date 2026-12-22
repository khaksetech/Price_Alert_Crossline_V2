import WebSocket from 'ws';

/**
 * Answers one question: which exchanges can THIS server read futures prices from?
 * Exchanges refuse some server locations, and that can only be seen from the server itself.
 */
interface Source {
  name: string;
  history: string;
  live: { url: string; hello?: object };
}

const SOURCES: Source[] = [
  {
    name: 'Binance Spot',
    history: 'https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=2',
    live: { url: 'wss://data-stream.binance.vision/stream?streams=btcusdt@kline_1s' },
  },
  {
    name: 'Binance Futures',
    history: 'https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=2',
    live: { url: 'wss://fstream.binance.com/market/stream?streams=btcusdt@kline_1m' },
  },
  {
    name: 'OKX Futures',
    history: 'https://www.okx.com/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=1m&limit=2',
    live: {
      url: 'wss://ws.okx.com:8443/ws/v5/business',
      hello: { op: 'subscribe', args: [{ channel: 'candle1s', instId: 'BTC-USDT-SWAP' }] },
    },
  },
];

async function history(url: string): Promise<string> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (res.ok) return 'works';
    if (res.status === 451 || res.status === 403) return `refused at this location (${res.status})`;
    if (res.status === 429 || res.status === 418) return `busy, try again later (${res.status})`;
    return `problem (${res.status})`;
  } catch {
    return 'no answer';
  }
}

function live({ url, hello }: Source['live']): Promise<string> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url, { handshakeTimeout: 8000 });
    const finish = (result: string) => {
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.on('error', () => {});
      socket.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => finish('no prices came'), 10_000);
    socket.on('open', () => hello && socket.send(JSON.stringify(hello)));
    socket.on('message', (raw) => {
      if ('data' in JSON.parse(raw.toString())) finish('works');
    });
    socket.on('unexpected-response', (_request, response) => finish(`refused (${response.statusCode})`));
    socket.on('error', () => finish('no answer'));
  });
}

let latest: { at: number; text: Promise<string> } | null = null;

export function checkSources(sources = SOURCES): Promise<string> {
  // Anyone can open the page, so the real check runs at most once a minute.
  if (!latest || Date.now() - latest.at > 60_000) {
    latest = {
      at: Date.now(),
      text: Promise.all(
        sources.map(async (source) => {
          const [past, now] = await Promise.all([history(source.history), live(source.live)]);
          return `${source.name}\n  Price history: ${past}\n  Live prices:   ${now}`;
        }),
      ).then((parts) => `Crossline price check\n\n${parts.join('\n\n')}\n`),
    };
  }
  return latest.text;
}
