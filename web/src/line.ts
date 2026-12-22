/** Geometry of a drawn line. Times are milliseconds since 1970 (UTC). */
export interface Line {
  kind: 'horizontal' | 'trend';
  t1: number;
  p1: number;
  t2: number;
  p2: number;
  /** Trend lines only: does the line keep going to the right of its second point? */
  extend: boolean;
}

/** Price of the line at a moment in time. */
export function priceAt(line: Line, t: number): number {
  if (line.kind === 'horizontal') return line.p1;
  return line.p1 + ((line.p2 - line.p1) * (t - line.t1)) / (line.t2 - line.t1);
}

/** Price of the line now. A line that has ended keeps the price of its last point. */
export function levelNow(line: Line): number {
  return priceAt(line, hasEnded(line) ? line.t2 : Date.now());
}

/** A fixed trend line whose second point is in the past. Price can't reach it any more. */
export function hasEnded(line: Line): boolean {
  return line.kind === 'trend' && !line.extend && line.t2 <= Date.now();
}

/** The period in which the line exists and can be hit. */
export function activeSpan(line: Line): [number, number] {
  if (line.kind === 'horizontal') return [-Infinity, Infinity];
  return [line.t1, line.extend ? Infinity : line.t2];
}
