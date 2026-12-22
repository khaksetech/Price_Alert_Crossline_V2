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

/** The period in which the line exists and can be hit. */
export function activeSpan(line: Line): [number, number] {
  if (line.kind === 'horizontal') return [-Infinity, Infinity];
  return [line.t1, line.extend ? Infinity : line.t2];
}
