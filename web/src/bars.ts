import { STEP, type Bar, type IntervalName } from './types';

/** Binance has no 45-minute candles, so each one is built from three 15-minute candles. */
const BUILT_FROM: Partial<Record<IntervalName, IntervalName>> = { '45m': '15m' };

export const sourceOf = (interval: IntervalName): IntervalName => BUILT_FROM[interval] ?? interval;

/** Joins small candles into bigger ones. Used for history and for live updates. */
export class BarBuilder {
  private readonly step: number;
  private parts: Bar[] = [];

  constructor(private readonly interval: IntervalName) {
    this.step = STEP[interval];
  }

  /** History, oldest first. A first candle with its beginning missing is left out. */
  build(rows: Bar[]): Bar[] {
    if (sourceOf(this.interval) === this.interval) return rows;
    this.parts = [];
    const out: Bar[] = [];
    let start = rows.findIndex((r) => r.time % this.step === 0);
    if (start < 0) start = rows.length;
    for (const row of rows.slice(start)) {
      const bar = this.add(row);
      if (out.at(-1)?.time === bar.time) out[out.length - 1] = bar;
      else out.push(bar);
    }
    return out;
  }

  /** One new or updated small candle. Returns the big candle it belongs to. */
  add(row: Bar): Bar {
    if (sourceOf(this.interval) === this.interval) return row;
    const time = Math.floor(row.time / this.step) * this.step;
    this.parts = this.parts.filter((p) => p.time >= time && p.time < row.time);
    this.parts.push(row);
    return {
      time,
      open: this.parts[0].open,
      high: Math.max(...this.parts.map((p) => p.high)),
      low: Math.min(...this.parts.map((p) => p.low)),
      close: row.close,
      volume: this.parts.reduce((sum, p) => sum + p.volume, 0),
    };
  }
}

/** Milliseconds until the current candle closes. A quiet coin may not have opened its newest candle yet. */
export function untilClose(lastOpen: number, interval: IntervalName, now: number): number {
  const step = STEP[interval];
  const passed = Math.max(0, Math.floor((now - lastOpen) / step));
  return lastOpen + (passed + 1) * step - now;
}

/** Milliseconds until a candle closes, for a coin whose chart is not open. Weeks start on Monday. */
export function untilNextClose(interval: IntervalName, now: number): number {
  const step = STEP[interval];
  const shift = interval === '1w' ? 4 * STEP['1d'] : 0;
  return step - ((((now - shift) % step) + step) % step);
}

/** 4:07, 1:04:07 or 2d 04h */
export function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const two = (n: number) => String(Math.floor(n)).padStart(2, '0');
  if (s >= 86_400) return `${Math.floor(s / 86_400)}d ${two((s % 86_400) / 3600)}h`;
  const rest = `${two((s % 3600) / 60)}:${two(s % 60)}`;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${rest}` : rest;
}
