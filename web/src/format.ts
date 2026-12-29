import type { Line } from './line';
const QUOTES = ['FDUSD', 'USDT', 'USDC', 'TUSD', 'BTC', 'ETH', 'BNB', 'EUR', 'TRY', 'BRL', 'JPY'];

/** Futures coins are written with ".P" at the end, so BTCUSDT and BTCUSDT.P are two different charts. */
const MARK = '.P';
export type Side = 'spot' | 'futures';
export const sideOf = (symbol: string): Side => (symbol.endsWith(MARK) ? 'futures' : 'spot');
export const plainName = (symbol: string) => (sideOf(symbol) === 'futures' ? symbol.slice(0, -MARK.length) : symbol);
export const onSide = (name: string, side: Side) => (side === 'futures' ? name + MARK : name);

/** For sentences: "BTC" or "BTC Futures". */
export const coinName = (symbol: string) => pair(symbol)[0] + (sideOf(symbol) === 'futures' ? ' Futures' : '');

export function pair(symbol: string): [base: string, quote: string] {
  if (sideOf(symbol) === 'futures') {
    const [base, quote] = pair(plainName(symbol));
    return [base, `${quote} Futures`];
  }
  const quote = QUOTES.find((q) => symbol.endsWith(q) && symbol.length > q.length);
  return quote ? [symbol.slice(0, -quote.length), quote] : [symbol, ''];
}

export function price(value: number, digits?: number): string {
  const max = digits ?? (value >= 1000 ? 2 : value >= 1 ? 4 : 8);
  return value.toLocaleString('en-US', {
    minimumFractionDigits: digits ?? 2,
    maximumFractionDigits: Math.max(max, 2),
  });
}

/** $1.2M, $85.3K, $950. Coins that are not priced in dollars: 1.2 BTC. */
export function money(value: number, symbol: string, short = true): string {
  const quote = pair(plainName(symbol))[1];
  const text = value.toLocaleString('en-US', {
    maximumFractionDigits: short || value < 100 ? 2 : 0,
    ...(short && value >= 1000 && { notation: 'compact' as const, maximumFractionDigits: 1 }),
  });
  return /USD/.test(quote) ? `$${text}` : `${text} ${quote}`;
}

export function percent(value: number): string {
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
}

export function when(ms: number): string {
  const sameDay = new Date(ms).toDateString() === new Date().toDateString();
  return new Date(ms).toLocaleString(undefined, {
    ...(sameDay ? {} : { day: 'numeric', month: 'short' }),
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

/** "+1,250.00 (+2.05%)", from the first point to the second. */
export function rangeText({ p1, p2 }: Pick<Line, 'p1' | 'p2'>, digits?: number): string {
  const change = p2 - p1;
  return `${change > 0 ? '+' : ''}${price(change, digits)} (${percent((p2 / p1 - 1) * 100)})`;
}

/** What a shape covers, for lists: "61,000.00 to 62,000.00". */
export function boxText(line: Line, digits?: number): string {
  if (line.kind === 'range') return rangeText(line, digits);
  return `${price(Math.min(line.p1, line.p2), digits)} to ${price(Math.max(line.p1, line.p2), digits)}`;
}

/** Color of a line in lists. Measurements have their own colors. */
export function swatchOf(line: Line & { color: string }): string {
  if (line.kind === 'profile') return 'var(--accent)';
  if (line.kind === 'range') return line.p2 >= line.p1 ? 'var(--up)' : 'var(--down)';
  return line.color;
}

type Named = Pick<Line, 'kind' | 'timeframe'> & { extend?: boolean };

export const isPriceAlert = (line: Pick<Line, 'kind'>) => line.kind === 'above' || line.kind === 'below';

export function lineName({ kind, extend = true, timeframe }: Named): string {
  if (kind === 'above' || kind === 'below') return timeframe ? `${timeframe} closes ${kind}` : `Crosses ${kind}`;
  if (kind === 'rect') return 'Rectangle';
  if (kind === 'range') return 'Price range';
  if (kind === 'profile') return 'Volume profile';
  return kind === 'horizontal' ? 'Horizontal line' : extend ? 'Trend line' : 'Fixed trend line';
}

/** What happened, for messages: "hit your trend line". */
export function hitText(e: Named): string {
  if (!isPriceAlert(e)) return `hit your ${lineName(e).toLowerCase()}`;
  return e.timeframe ? `${e.timeframe} closed ${e.kind} your price` : `crossed ${e.kind} your price`;
}
