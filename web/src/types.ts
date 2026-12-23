import type { Line } from './line';

export interface AlertInfo {
  status: 'active' | 'triggered' | 'expired';
  note: string;
  armedAt: number;
  hitAt: number | null;
}

export interface Drawing extends Line {
  id: string;
  symbol: string;
  color: string;
  /** A locked line can't be dragged. */
  locked?: boolean;
  alert: AlertInfo | null;
}

export interface HitEvent {
  id: number;
  drawingId: string;
  symbol: string;
  kind: Line['kind'];
  timeframe?: IntervalName | null;
  note: string;
  price: number;
  hitAt: number;
  foundAt: number;
  seen: boolean;
}

export interface Bar {
  time: number; // ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export const INTERVALS = ['1m', '5m', '15m', '30m', '45m', '1h', '2h', '4h', '1d', '1w'] as const;
export type IntervalName = (typeof INTERVALS)[number];

const MINUTE = 60_000;
export const STEP: Record<IntervalName, number> = {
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
