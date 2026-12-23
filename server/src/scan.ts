import { activeSpan, nextClose, priceAt, type Line } from './line.js';

export interface Candle {
  open: number; // open time, ms
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface Hit {
  time: number;
  linePrice: number;
}

export type Interval = '1s' | '1m' | '1h';
export const LENGTH: Record<Interval, number> = { '1s': 1_000, '1m': 60_000, '1h': 3_600_000 };
const FINER: Record<Interval, Interval | null> = { '1h': '1m', '1m': '1s', '1s': null };

export interface CandleSource {
  /** Every candle whose open time is in [start, end). */
  candles(interval: Interval, start: number, end: number): Promise<Candle[]>;
}

/**
 * Did price meet the line between `from` and the end of this candle?
 * `prevClose` closes the hole between two candles: if one ends at 100 and the
 * next opens at 102, a line at 101 was still crossed.
 */
export function touches(
  line: Line,
  candle: Candle,
  candleEnd: number,
  from: number,
  prevClose: number | null,
): boolean {
  const [born, dies] = activeSpan(line);
  const a = Math.max(from, born);
  const b = Math.min(candleEnd, dies);
  if (a > b || b < candle.open) return false;
  const v1 = priceAt(line, a);
  const v2 = priceAt(line, b);
  const before = prevClose ?? candle.o;
  if (line.kind === 'above' || line.kind === 'below') {
    return crosses(line, candle, before, candleEnd - candle.open > LENGTH['1s']);
  }
  const low = Math.min(candle.l, before);
  const high = Math.max(candle.h, before);
  return high >= Math.min(v1, v2) && low <= Math.max(v1, v2);
}

/**
 * Price alerts care about the direction. "Above 450" needs a price under 450
 * first and then 450 or more, so it stays quiet while price is already higher.
 * A big candle hides the order of its high and low: there this only says "maybe".
 */
function crosses(line: Line, candle: Candle, before: number, maybe: boolean): boolean {
  // Mirror "below" so that both directions use the same rule.
  const up = line.kind === 'above';
  const level = up ? line.p1 : -line.p1;
  const start = up ? before : -before;
  const high = up ? candle.h : -candle.l;
  const low = up ? candle.l : -candle.h;
  const close = up ? candle.c : -candle.c;
  if (maybe) return Math.min(start, low) < level && high >= level;
  return (start < level && high >= level) || (low < level && close >= level);
}

export function hitOf(line: Line, candle: Candle): Hit {
  const [born, dies] = activeSpan(line);
  const time = Math.min(Math.max(candle.open, born), dies);
  return { time, linePrice: priceAt(line, time) };
}

/** Did this one-second candle hit the line? `before` is the price just before it. */
export function hitIn(line: Line, candle: Candle, from: number, before: number | null): Hit | null {
  const end = candle.open + LENGTH['1s'];
  if (line.timeframe) return closeIn(line, candle, end, from, before) || null;
  return touches(line, candle, end, from, before) ? hitOf(line, candle) : null;
}

const isPast = (line: Line, price: number) => (line.kind === 'below' ? price < line.p1 : price > line.p1);

/**
 * Did a candle of the alert's timeframe close past the price, after `from` and
 * up to `end`? undefined: maybe, look at smaller candles.
 */
function closeIn(line: Line, candle: Candle, end: number, from: number, before: number | null): Hit | null | undefined {
  // A close in a quiet moment without candles: the last known price is the closing price.
  const early = nextClose(line.timeframe!, from);
  if (early <= candle.open && before !== null && isPast(line, before)) return { time: early, linePrice: line.p1 };
  const close = nextClose(line.timeframe!, Math.max(from, candle.open));
  if (close > end) return null;
  if (close === end) return isPast(line, candle.c) ? { time: end, linePrice: line.p1 } : null;
  return isPast(line, line.kind === 'below' ? candle.l : candle.h) ? undefined : null;
}

/** The same search for alerts that wait for a close. Closes fall on full minutes, so no seconds are needed. */
async function firstClose(line: Line, from: number, to: number, source: CandleSource): Promise<Hit | null> {
  const minute = LENGTH['1m'];
  const start = down(from, minute);
  const stop = down(to, minute);
  if (stop <= start) return null;
  let prev = (await source.candles('1m', start - minute, start)).at(-1)?.c ?? null;
  let cursor = from;

  const walk = async (interval: Interval, a: number, b: number): Promise<Hit | null> => {
    for (const candle of await source.candles(interval, a, b)) {
      const end = candle.open + LENGTH[interval];
      let hit = closeIn(line, candle, end, cursor, prev);
      if (hit === undefined) hit = await walk('1m', candle.open, end);
      if (hit) return hit;
      prev = candle.c;
      cursor = Math.max(cursor, end);
    }
    return null;
  };

  for (const seg of plan(start, stop)) {
    const hit = await walk(seg.interval, seg.start, seg.end);
    if (hit) return hit;
  }
  // Nothing was traded at the end of the period.
  const close = nextClose(line.timeframe!, cursor);
  return close <= stop && prev !== null && isPast(line, prev) ? { time: close, linePrice: line.p1 } : null;
}

interface Segment {
  interval: Interval;
  start: number;
  end: number;
}

const up = (t: number, step: number) => Math.ceil(t / step) * step;
const down = (t: number, step: number) => Math.floor(t / step) * step;

/**
 * Cover [from, to) with as few downloads as possible: seconds at the ragged
 * edges, minutes in the middle, and hours when the gap is long. Every segment
 * starts and ends exactly on a candle boundary, so nothing from before the
 * alert was set can leak in.
 */
export function plan(from: number, to: number): Segment[] {
  const out: Segment[] = [];
  const push = (interval: Interval, start: number, end: number) => {
    if (end > start) out.push({ interval, start, end });
  };
  const m1 = up(from, LENGTH['1m']);
  const m2 = down(to, LENGTH['1m']);
  if (m1 >= m2) {
    push('1s', from, to);
    return out;
  }
  push('1s', from, m1);
  const h1 = up(m1, LENGTH['1h']);
  const h2 = down(m2, LENGTH['1h']);
  if (h2 - h1 > 12 * LENGTH['1h']) {
    push('1m', m1, h1);
    push('1h', h1, h2);
    push('1m', h2, m2);
  } else {
    push('1m', m1, m2);
  }
  push('1s', m2, to);
  return out;
}

/**
 * Find the first moment in [from, to) when price met the line.
 *
 * Big candles are used as a quick filter. A candle that might contain a hit is
 * opened up into smaller ones, down to one second, so the answer is exact.
 */
export async function firstHit(
  line: Line,
  from: number,
  to: number,
  source: CandleSource,
): Promise<Hit | null> {
  if (line.timeframe) return firstClose(line, from, to, source);
  const start = down(from, 1000);
  if (to <= start) return null;

  // One extra second gives us the price just before the period starts.
  const seed = await source.candles('1s', start - 1000, start);
  const state = { prev: seed.at(-1)?.c ?? null, cursor: start };

  const walk = async (seg: Segment): Promise<Hit | null> => {
    const len = LENGTH[seg.interval];
    const finer = FINER[seg.interval];
    for (const candle of await source.candles(seg.interval, seg.start, seg.end)) {
      const end = candle.open + len;
      if (touches(line, candle, end, state.cursor, state.prev)) {
        if (!finer) return hitOf(line, candle);
        const inside: Segment = { interval: finer, start: candle.open, end };
        const hit = await walk(inside);
        if (hit) return hit;
        // No finer data for this period: the bigger candle is the best answer we have.
        if (!(await source.candles(finer, inside.start, inside.end)).length) return hitOf(line, candle);
      }
      state.prev = candle.c;
      state.cursor = end;
    }
    return null;
  };

  for (const seg of plan(start, to)) {
    const hit = await walk(seg);
    if (hit) return hit;
  }
  return null;
}
