const QUOTES = ['FDUSD', 'USDT', 'USDC', 'TUSD', 'BTC', 'ETH', 'BNB', 'EUR', 'TRY', 'BRL', 'JPY'];

export function pair(symbol: string): [base: string, quote: string] {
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

export const lineName = (kind: 'horizontal' | 'trend', extend = true) =>
  kind === 'horizontal' ? 'Horizontal line' : extend ? 'Trend line' : 'Fixed trend line';
