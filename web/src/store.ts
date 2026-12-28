import { useSyncExternalStore } from 'react';
import type { Tool } from './chart/controller';
import type { Side } from './format';
import { load, save } from './saved';
import type { Drawing, HitEvent, IntervalName } from './types';

export interface Toast {
  id: number;
  tone: 'alert' | 'error' | 'info';
  title: string;
  detail?: string;
  event?: HitEvent;
}

export interface Confirm {
  title: string;
  text: string;
  /** Text of the button that goes ahead. */
  yes: string;
  run: () => void;
}

export interface TelegramState {
  /** The server has a bot that everyone can use. */
  available: boolean;
  connected: boolean;
  /** Name of the person's own bot. null: the bot of the server is used. */
  bot: string | null;
  /** Who gets the alerts. */
  chat: string | null;
  name: string | null;
  /** Why the last alert could not be sent. */
  problem: string | null;
}

export type View = 'home' | 'chart' | 'watchlist' | 'price' | 'lines' | 'logs';

export interface State {
  view: View;
  /** The left menu on phones and small screens. */
  menu: boolean;
  symbol: string;
  interval: IntervalName;
  tool: Tool;
  magnet: boolean;
  /** Mark big trades on the chart. */
  bigTrades: boolean;
  /** What the marks show: single trades (live) and the strongest minutes (past 3 days). */
  circles: boolean;
  diamonds: boolean;
  /** Sizes typed by the person, for each coin. Other coins use the rule. */
  bigSizes: Record<string, number>;
  /** The open tab on the Chart Lines page. */
  linesTab: 'all' | 'alerts';
  theme: 'dark' | 'light';
  color: string;
  panel: 'watchlist' | 'alerts' | null;
  watchlist: string[];
  drawings: Drawing[];
  events: HitEvent[];
  selected: string | null;
  /** A past moment the chart should scroll to. */
  focus: { symbol: string; time: number } | null;
  user: { username: string; telegram: TelegramState } | null;
  signedIn: boolean;
  /**
   * waking: Render is starting. checking: it is connecting to live prices.
   * blind: it runs, but Binance gives it no prices.
   */
  server: 'idle' | 'waking' | 'checking' | 'blind' | 'live';
  /** Markets the server can't read now. `refused` means Binance turns away the server's location. */
  blind: { sides: Side[]; refused: boolean } | null;
  unsaved: number;
  /** Lines with a change that the server has not confirmed yet. */
  saving: string[];
  dialog: 'account' | 'symbols' | 'telegram' | null;
  /** Coin chosen in the price alert form. null: the coin on the chart. */
  priceCoin: string | null;
  /** A question that waits for yes or cancel. */
  confirm: Confirm | null;
  toasts: Toast[];
}

export const COLORS = ['#78b7ff', '#b99cff', '#ff9ac2', '#8fd0c0'];
/** Price alerts have their own colors: up and down. */
export const ALERT_COLORS = { above: '#5fd6a3', below: '#ff8a95' };
export const LIGHT_INKS: Record<string, string> = {
  '#5fd6a3': '#1b8f62',
  '#ff8a95': '#c43b4a',
  '#78b7ff': '#2673c9',
  '#b99cff': '#7a52d1',
  '#ff9ac2': '#c2417a',
  '#8fd0c0': '#23806c',
};

export const FIRST_COINS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'TONUSDT', 'ADAUSDT'];

const savedColor = load('color', COLORS[0]);

let state: State = {
  view: 'chart',
  menu: false,
  symbol: load('symbol', 'BTCUSDT'),
  interval: load<IntervalName>('interval', '1h'),
  tool: 'cursor',
  magnet: load('magnet', false),
  bigTrades: load('bigTrades', false),
  circles: load('circles', true),
  diamonds: load('diamonds', true),
  bigSizes: load<Record<string, number>>('bigSizes', {}),
  linesTab: load<'all' | 'alerts'>('linesTab', 'all'),
  theme: load<'dark' | 'light'>('theme', 'dark'),
  color: COLORS.includes(savedColor) ? savedColor : COLORS[0],
  // Screens that are too small for it hide it in the styles, so it is there after turning a tablet.
  panel: 'watchlist',
  watchlist: load('watchlist', FIRST_COINS),
  // The last known lines appear at once, even while the server is still waking.
  drawings: load<Drawing[]>('drawings', []),
  events: load<HitEvent[]>('events', []),
  selected: null,
  focus: null,
  user: load<State['user']>('user', null),
  signedIn: load<string | null>('token', null) !== null,
  server: load<string | null>('token', null) ? 'waking' : 'idle',
  blind: null,
  unsaved: 0,
  saving: [],
  dialog: null,
  priceCoin: null,
  confirm: null,
  toasts: [],
};

const REMEMBER = ['symbol', 'interval', 'magnet', 'bigTrades', 'circles', 'diamonds', 'bigSizes', 'linesTab', 'theme', 'color', 'watchlist', 'drawings', 'events', 'user'] as const;
const listeners = new Set<() => void>();

export const getState = () => state;

export function setState(change: Partial<State>): void {
  state = { ...state, ...change };
  for (const key of REMEMBER) if (key in change) save(key, state[key]);
  listeners.forEach((listener) => listener());
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useStore<T>(pick: (state: State) => T): T {
  return useSyncExternalStore(subscribe, () => pick(state));
}

let toastId = 0;
export function toast(value: Omit<Toast, 'id'>, ms = value.tone === 'alert' ? 0 : 6000): void {
  const id = ++toastId;
  setState({ toasts: [...state.toasts.slice(-3), { ...value, id }] });
  if (ms) setTimeout(() => dismiss(id), ms);
}

export function dismiss(id: number): void {
  setState({ toasts: state.toasts.filter((t) => t.id !== id) });
}
