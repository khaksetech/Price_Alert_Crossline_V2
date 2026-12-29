const MINUTE = 60_000;
export const TIMEFRAMES = {
  '1m': MINUTE,
  '5m': 5 * MINUTE,
  '15m': 15 * MINUTE,
  '30m': 30 * MINUTE,
  '45m': 45 * MINUTE,
  '1h': 60 * MINUTE,
  '2h': 120 * MINUTE,
  '4h': 240 * MINUTE,
  '1d': 1440 * MINUTE,
  '1w': 7 * 1440 * MINUTE,
};
export type Timeframe = keyof typeof TIMEFRAMES;

/** The first moment after t when a candle closes. Weeks start on Monday, like on Binance. */
export function nextClose(timeframe: Timeframe, t: number): number {
  const step = TIMEFRAMES[timeframe];
  const shift = timeframe === '1w' ? 4 * TIMEFRAMES['1d'] : 0;
  return (Math.floor((t - shift) / step) + 1) * step + shift;
}

/** Geometry of a drawn line. Times are milliseconds since 1970 (UTC). */
export interface Line {
  /**
   * horizontal and trend are drawn lines: any touch counts.
   * above and below are price alerts at p1: price must come from the other side.
   * rect and range are shapes with two corners. profile is the volume at each price from t1 up to t2.
   * Shapes have no alert.
   */
  kind: 'horizontal' | 'trend' | 'above' | 'below' | 'rect' | 'range' | 'profile';
  t1: number;
  p1: number;
  t2: number;
  p2: number;
  /** Trend lines only: does the line keep going to the right of its second point? */
  extend: boolean;
  /** Price alerts only: wait until a candle of this length closes past the price. Empty: a cross is enough. */
  timeframe?: Timeframe | null;
}

/** A rectangle, a measured price range or a volume profile. */
export const isBox = (line: Pick<Line, 'kind'>) => line.kind === 'rect' || line.kind === 'range' || line.kind === 'profile';

/** Price of the line at a moment in time. */
export function priceAt(line: Line, t: number): number {
  if (line.kind !== 'trend') return line.p1;
  return line.p1 + ((line.p2 - line.p1) * (t - line.t1)) / (line.t2 - line.t1);
}

/** The period in which the line exists and can be hit. */
export function activeSpan(line: Line): [number, number] {
  if (line.kind !== 'trend') return [-Infinity, Infinity];
  return [line.t1, line.extend ? Infinity : line.t2];
}
