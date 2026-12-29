import { API_URL } from './config';
import { onSide, plainName, sideOf, type Side } from './format';
import { STEP, type Bar, type IntervalName } from './types';

const env = import.meta.env;

interface Source {
  rest: string[];
  path: string;
  stream: string[];
  /** Which address answered last. */
  preferred: number;
}

const SOURCES: Record<Side, Source> = {
  spot: {
    rest: env.VITE_BINANCE_REST?.split(',') ?? ['https://data-api.binance.vision', 'https://api.binance.com'],
    path: '/api/v3',
    stream: env.VITE_BINANCE_STREAM?.split(',') ?? ['wss://data-stream.binance.vision', 'wss://stream.binance.com:9443'],
    preferred: 0,
  },
  futures: {
    rest: env.VITE_BINANCE_FUTURES_REST?.split(',') ?? ['https://fapi.binance.com'],
    path: '/fapi/v1',
    stream: (env.VITE_BINANCE_FUTURES_STREAM?.split(',') ?? ['wss://fstream.binance.com']).map((h: string) => `${h}/market`),
    preferred: 0,
  },
};

/** Straight from Binance, so the chart works even while the alert server sleeps. */
async function get<T>(side: Side, name: string, params: Record<string, string> = {}): Promise<T> {
  const source = SOURCES[side];
  const query = new URLSearchParams(params);
  const routes = [
    ...source.rest.map((host) => `${host}${source.path}/${name}?${query}`),
    `${API_URL}/api/market/${encodeURIComponent(name)}?${new URLSearchParams({ ...params, market: side })}`,
  ];
  let failure: unknown;
  for (let i = 0; i < routes.length; i++) {
    const index = (source.preferred + i) % routes.length;
    try {
      const res = await fetch(routes[index], { signal: AbortSignal.timeout(12_000) });
      if (!res.ok) throw new Error(`Price data answered ${res.status}`);
      const data = (await res.json()) as T;
      source.preferred = index;
      return data;
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

/** Candles exactly as the exchange has them. The newest ones, or the ones before a moment. */
export async function loadRows(symbol: string, interval: IntervalName, before?: number, limit = before ? 1000 : 700): Promise<Bar[]> {
  const rows = await get<[number, string, string, string, string, string][]>(sideOf(symbol), 'klines', {
    symbol: plainName(symbol),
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

export interface Minute {
  time: number;
  /** Traded in this minute, in USDT (or whatever the coin is priced in). */
  total: number;
  /** The part bought by people who did not want to wait. */
  bought: number;
}

type Row = (string | number)[];

/** Raw candles that open from one moment up to another, oldest first. One request for every 1000. */
async function rowsBetween(symbol: string, interval: IntervalName, from: number, to: number): Promise<Row[]> {
  const block = 1000 * STEP[interval];
  const starts: number[] = [];
  for (let start = from; start < to; start += block) starts.push(start);
  const pages = await Promise.all(
    starts.map((start) =>
      get<Row[]>(sideOf(symbol), 'klines', {
        symbol: plainName(symbol),
        interval,
        startTime: String(start),
        endTime: String(Math.min(start + block, to) - 1),
        limit: '1000',
      }),
    ),
  );
  return pages.flat();
}

/** One-minute totals from one moment to another. */
export async function loadMinutes(symbol: string, from: number, to: number): Promise<Minute[]> {
  return (await rowsBetween(symbol, '1m', from, to)).map((r) => ({ time: +r[0], total: +r[7], bought: +r[10] }));
}

/** What a volume profile needs from a candle. */
export interface Candle {
  time: number;
  high: number;
  low: number;
  /** In coins, and the part bought by people who did not want to wait. */
  volume: number;
  bought: number;
  /** In USDT (or whatever the coin is priced in). */
  total: number;
}

export async function loadCandles(symbol: string, interval: IntervalName, from: number, to: number): Promise<Candle[]> {
  return (await rowsBetween(symbol, interval, from, to)).map((r) => ({
    time: +r[0],
    high: +r[2],
    low: +r[3],
    volume: +r[5],
    bought: +r[9],
    total: +r[7],
  }));
}

interface CoinInfo {
  symbols: { symbol: string; filters: { filterType: string; tickSize?: string }[] }[];
}

const stepOf = (coin: CoinInfo['symbols'][number] | undefined) =>
  Number(coin?.filters.find((f) => f.filterType === 'PRICE_FILTER')?.tickSize) || 0.01;

/** Futures gives the details of all coins in one big answer, so it is asked only once. */
let futuresSteps: Promise<Map<string, number>> | null = null;

/** Smallest price step of a coin, e.g. 0.01. */
export async function loadTick(symbol: string): Promise<number> {
  if (sideOf(symbol) === 'spot') {
    return stepOf((await get<CoinInfo>('spot', 'exchangeInfo', { symbol })).symbols[0]);
  }
  futuresSteps ??= get<CoinInfo>('futures', 'exchangeInfo').then(
    (info) => new Map(info.symbols.map((coin) => [coin.symbol, stepOf(coin)])),
  );
  try {
    return (await futuresSteps).get(plainName(symbol)) ?? 0.01;
  } catch (error) {
    futuresSteps = null; // ask again next time
    throw error;
  }
}

export interface Trade {
  id: number;
  time: number;
  price: number;
  amount: number;
  /** The side that did not want to wait. */
  buy: boolean;
}

/** The newest 1000 trades, oldest first. */
export async function loadTrades(symbol: string): Promise<Trade[]> {
  const rows = await get<{ a: number; T: number; p: string; q: string; m: boolean }[]>(sideOf(symbol), 'aggTrades', {
    symbol: plainName(symbol),
    limit: '1000',
  });
  return rows.map((r) => ({ id: r.a, time: r.T, price: +r.p, amount: +r.q, buy: !r.m }));
}

export interface Ticker {
  symbol: string;
  last: number;
  change: number;
  volume: number;
}

interface TickerRow {
  symbol: string;
  lastPrice: string;
  openPrice: string;
  quoteVolume: string;
  count: number;
}

const readTickers = (rows: TickerRow[], side: Side): Ticker[] =>
  rows
    .filter((r) => r.count > 0 && !(side === 'futures' && r.symbol.includes('_'))) // "_" means a contract with an end date
    .map((r) => ({
      symbol: onSide(r.symbol, side),
      last: +r.lastPrice,
      change: (+r.lastPrice / +r.openPrice - 1) * 100,
      volume: +r.quoteVolume,
    }));

/** Prices of a few coins, all from the same market. */
export async function loadTickers(symbols: string[], side: Side): Promise<Ticker[]> {
  const names = symbols.map(plainName);
  if (side === 'spot') {
    return readTickers(await get('spot', 'ticker/24hr', { type: 'MINI', symbols: JSON.stringify(names) }), side);
  }
  const rows = await Promise.all(
    names.map((symbol) => get<TickerRow>('futures', 'ticker/24hr', { symbol }).catch(() => null)),
  );
  return readTickers(rows.filter((row) => row !== null), side);
}

const coinLists: Partial<Record<Side, Promise<Ticker[]>>> = {};

/** Every coin of a market. Loaded once and kept. */
export function loadCoins(side: Side): Promise<Ticker[]> {
  return (coinLists[side] ??= get<TickerRow[]>(side, 'ticker/24hr', side === 'spot' ? { type: 'MINI' } : {})
    .then((rows) => readTickers(rows, side))
    .catch((error) => {
      delete coinLists[side];
      throw error;
    }));
}

/**
 * The same coin on the other market, or null when it isn't there.
 * Very cheap coins trade in packs on futures: PEPE is 1000PEPE there.
 */
export async function findTwin(symbol: string): Promise<string | null> {
  const side: Side = sideOf(symbol) === 'spot' ? 'futures' : 'spot';
  const name = plainName(symbol);
  const names =
    side === 'futures'
      ? [name, `1000${name}`, `1000000${name}`, `1M${name}`]
      : [name, name.replace(/^(1000000|1000|1M)(?=[A-Z])/, '')];
  const known = new Set((await loadCoins(side)).map((t) => t.symbol));
  return names.map((n) => onSide(n, side)).find((s) => known.has(s)) ?? null;
}

interface StreamHandlers {
  onOpen?: () => void;
  onMessage: (data: any) => void;
}

/** Live data that reconnects by itself. Returns a function that stops it. */
export function openStream(side: Side, streams: string[], { onOpen, onMessage }: StreamHandlers): () => void {
  let socket: WebSocket;
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout>;
  let last = Date.now();
  const hosts = SOURCES[side].stream;

  const connect = () => {
    last = Date.now();
    const host = hosts[failures % hosts.length];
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
