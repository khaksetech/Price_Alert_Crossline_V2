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

type Kind = 'horizontal' | 'trend' | 'above' | 'below';

export const isPriceAlert = (line: { kind: Kind }) => line.kind === 'above' || line.kind === 'below';

export function lineName(kind: Kind, extend = true): string {
  if (kind === 'above') return 'Crosses above';
  if (kind === 'below') return 'Crosses below';
  return kind === 'horizontal' ? 'Horizontal line' : extend ? 'Trend line' : 'Fixed trend line';
}

/** What happened, for messages: "hit your trend line". */
export const hitText = (kind: Kind) =>
  kind === 'above' || kind === 'below' ? `crossed ${kind} your price` : `hit your ${lineName(kind).toLowerCase()}`;
