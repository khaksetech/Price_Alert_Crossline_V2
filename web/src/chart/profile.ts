import { loadCandles, type Candle } from '../binance';
import { STEP, type IntervalName } from '../types';

/** The same settings as the usual fixed range profile: 24 rows, and 70% of the volume in the value area. */
const ROWS = 24;
const VALUE_AREA = 0.7;
/** Small candles tell better at which price the volume was traded. At most this many are loaded. */
const MOST = 2000;
const SOURCES: IntervalName[] = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
const REFRESH = 30_000;

export interface Span {
  symbol: string;
  /** From the start of the first candle up to the end of the last one. */
  t1: number;
  t2: number;
}

export interface Profile {
  low: number;
  high: number;
  /** From the lowest price to the highest. bought and sold: by people who did not want to wait. */
  rows: { bought: number; sold: number }[];
  /** Volume of the biggest row. */
  most: number;
  /** Point of control: the price with the most volume. */
  poc: number;
  /** The first and last row of the value area, and its prices. */
  area: [first: number, last: number];
  vah: number;
  val: number;
  /** Traded in total, in USDT (or whatever the coin is priced in), and the bought part from 0 to 1. */
  total: number;
  buying: number;
  /** Made from the candles on the screen while the exact numbers load. Buyers and sellers are not known yet. */
  rough: boolean;
}

/** Spreads the volume of each candle evenly over the prices it touched. */
export function buildProfile(candles: Candle[], step: number, t1: number, t2: number, rough = false): Profile | null {
  // A candle that is only partly inside counts for that part.
  const parts = candles
    .map((c) => ({ ...c, share: (Math.min(t2, c.time + step) - Math.max(t1, c.time)) / step }))
    .filter((c) => c.share > 0);
  if (!parts.length) return null;
  let low = Infinity;
  let high = -Infinity;
  for (const c of parts) {
    low = Math.min(low, c.low);
    high = Math.max(high, c.high);
  }
  const size = (high - low) / ROWS;
  const rows = Array.from({ length: ROWS }, () => ({ bought: 0, sold: 0 }));
  let total = 0;
  let boughtTotal = 0;
  let volume = 0;
  for (const c of parts) {
    const bought = c.bought * c.share;
    const sold = (c.volume - c.bought) * c.share;
    total += c.total * c.share;
    boughtTotal += bought;
    volume += bought + sold;
    const at = (price: number) => (size > 0 ? Math.min(ROWS - 1, Math.max(0, Math.floor((price - low) / size))) : 0);
    const first = at(c.low);
    const last = at(c.high);
    for (let i = first; i <= last; i++) {
      const inside = Math.min(c.high, low + (i + 1) * size) - Math.max(c.low, low + i * size);
      const part = first === last ? 1 : Math.max(0, inside) / (c.high - c.low);
      rows[i].bought += bought * part;
      rows[i].sold += sold * part;
    }
  }
  if (!volume) return null;

  const sums = rows.map((r) => r.bought + r.sold);
  const most = Math.max(...sums);
  const top = sums.indexOf(most);
  // The value area grows from the biggest row to the bigger neighbor, until it holds 70%.
  let first = top;
  let last = top;
  let held = most;
  while (held < volume * VALUE_AREA && (first > 0 || last < ROWS - 1)) {
    const below = first > 0 ? sums[first - 1] : -1;
    const above = last < ROWS - 1 ? sums[last + 1] : -1;
    held += Math.max(above, below);
    if (above >= below) last++;
    else first--;
  }
  return {
    low,
    high,
    rows,
    most,
    poc: low + (top + 0.5) * size,
    area: [first, last],
    vah: low + (last + 1) * size,
    val: low + first * size,
    total,
    buying: boughtTotal / volume,
    rough,
  };
}

/** The smallest candles that cover a period without too many requests. */
export function sourceFor(length: number): IntervalName {
  return SOURCES.find((name) => length / STEP[name] <= MOST) ?? '1d';
}

interface Item extends Span {
  source: IntervalName;
  candles: Candle[];
  profile: Profile | null;
  /** The exchange time of the last good answer. */
  loadedAt: number;
  busy: boolean;
}

const keyOf = ({ symbol, t1, t2 }: Span) => `${symbol} ${t1} ${t2}`;

/** Loads the volume behind the profiles on the chart. One that reaches past now stays up to date. */
export class ProfileFeed {
  private items = new Map<string, Item>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly now: () => number,
    private readonly onLoaded: () => void,
  ) {
    this.timer = setInterval(() => {
      if (document.hidden) return;
      // Again after the end, because the last candle was not finished before.
      for (const item of this.items.values()) if (item.loadedAt < item.t2) void this.load(item);
    }, REFRESH);
  }

  stop(): void {
    clearInterval(this.timer);
    this.items.clear();
  }

  follow(spans: Span[]): void {
    const wanted = new Map<string, Item>();
    for (const { symbol, t1, t2 } of spans) {
      const key = keyOf({ symbol, t1, t2 });
      const known = this.items.get(key);
      wanted.set(key, known ?? { symbol, t1, t2, source: '1m', candles: [], profile: null, loadedAt: 0, busy: false });
    }
    const added = [...wanted].filter(([key]) => !this.items.has(key));
    this.items = wanted;
    for (const [, item] of added) void this.load(item);
  }

  get(span: Span): Profile | null {
    return this.items.get(keyOf(span))?.profile ?? null;
  }

  private async load(item: Item): Promise<void> {
    if (item.busy) return;
    item.busy = true;
    try {
      const now = this.now();
      const end = Math.min(item.t2, now);
      const source = sourceFor(end - item.t1);
      const step = STEP[source];
      if (source !== item.source) item.candles = [];
      item.source = source;
      // The newest candle was still open, so it is asked for again.
      const from = item.candles.at(-1)?.time ?? Math.floor(item.t1 / step) * step;
      const fresh = await loadCandles(item.symbol, source, from, end);
      item.candles = [...item.candles.filter((c) => c.time < from), ...fresh];
      item.profile = buildProfile(item.candles, step, item.t1, item.t2);
      item.loadedAt = now;
      if (this.items.get(keyOf(item)) === item) this.onLoaded();
    } catch {
      // Tried again by the timer.
    } finally {
      item.busy = false;
    }
  }
}
