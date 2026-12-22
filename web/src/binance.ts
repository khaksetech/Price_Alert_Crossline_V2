import { API_URL } from './config';
import type { Bar, IntervalName } from './types';

const REST = import.meta.env.VITE_BINANCE_REST?.split(',') ?? [
  'https://data-api.binance.vision',
  'https://api.binance.com',
];
const STREAM = import.meta.env.VITE_BINANCE_STREAM?.split(',') ?? [
  'wss://data-stream.binance.vision',
  'wss://stream.binance.com:9443',
];

let preferred = 0;

/** Straight from Binance, so the chart works even while the alert server sleeps. */
async function get<T>(name: string, params: Record<string, string>): Promise<T> {
  const query = new URLSearchParams(params);
  const routes = [
    ...REST.map((host) => `${host}/api/v3/${name}?${query}`),
    `${API_URL}/api/market/${encodeURIComponent(name)}?${query}`,
  ];
  let failure: unknown;
  for (let i = 0; i < routes.length; i++) {
    const index = (preferred + i) % routes.length;
    try {
      const res = await fetch(routes[index], { signal: AbortSignal.timeout(12_000) });
      if (!res.ok) throw new Error(`Price data answered ${res.status}`);
      const data = (await res.json()) as T;
      preferred = index;
      return data;
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

/** Candles exactly as the exchange has them. The newest ones, or the ones before a moment. */
export async function loadRows(symbol: string, interval: IntervalName, before?: number, limit = before ? 1000 : 700): Promise<Bar[]> {
  const rows = await get<[number, string, string, string, string, string][]>('klines', {
    symbol,
    interval,
    limit: String(limit),
    ...(before && { endTime: String(before - 1) }),
  });
  return rows.map((r) => ({
    time: r[0],
    open: +r[1],
    high: +r[2],
    low: +r[3],
    close: +r[4],
    volume: +r[5],
  }));
}

/** Smallest price step of a coin, e.g. 0.01. */
export async function loadTick(symbol: string): Promise<number> {
  const info = await get<{ symbols: { filters: { filterType: string; tickSize?: string }[] }[] }>('exchangeInfo', {
    symbol,
  });
  const filter = info.symbols[0]?.filters.find((f) => f.filterType === 'PRICE_FILTER');
  return Number(filter?.tickSize) || 0.01;
}

export interface Ticker {
  symbol: string;
  last: number;
  change: number;
  volume: number;
}

export async function loadTickers(symbols?: string[]): Promise<Ticker[]> {
  const rows = await get<
    { symbol: string; lastPrice: string; openPrice: string; quoteVolume: string; count: number }[]
  >('ticker/24hr', { type: 'MINI', ...(symbols && { symbols: JSON.stringify(symbols) }) });
  return rows
    .filter((r) => r.count > 0)
    .map((r) => ({
      symbol: r.symbol,
      last: +r.lastPrice,
      change: (+r.lastPrice / +r.openPrice - 1) * 100,
      volume: +r.quoteVolume,
    }));
}

interface StreamHandlers {
  onOpen?: () => void;
  onMessage: (data: any) => void;
}

/** Live data that reconnects by itself. Returns a function that stops it. */
export function openStream(streams: string[], { onOpen, onMessage }: StreamHandlers): () => void {
  let socket: WebSocket;
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout>;
  let last = Date.now();

  const connect = () => {
    last = Date.now();
    const host = STREAM[failures % STREAM.length];
    socket = new WebSocket(`${host}/stream?streams=${streams.map(encodeURIComponent).join('/')}`);
    socket.onopen = () => {
      if (!stopped) onOpen?.();
    };
    socket.onmessage = (event) => {
      if (stopped) return;
      last = Date.now();
      failures = 0;
      onMessage(JSON.parse(event.data).data);
    };
    socket.onclose = () => {
      if (stopped) return;
      timer = setTimeout(connect, Math.min(15_000, 700 * 2 ** failures++));
    };
  };
  // After a laptop sleeps, a dead connection can look open. Replace it.
  const watchdog = setInterval(() => {
    if (Date.now() - last > 45_000 && socket.readyState === WebSocket.OPEN) socket.close();
  }, 10_000);
  connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearInterval(watchdog);
    socket.close();
  };
}
