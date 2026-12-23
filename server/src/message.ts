interface HitEvent {
  symbol: string;
  kind: string;
  timeframe?: string | null;
  note: string;
  line_price: number;
  hit_at: number;
  found_at: number;
  time_zone: string;
}

const WHAT: Record<string, string> = {
  horizontal: 'hit your horizontal line',
  trend: 'hit your trend line',
  above: 'crossed above your price ⬆️',
  below: 'crossed below your price ⬇️',
};

const what = (e: HitEvent) =>
  e.timeframe
    ? `${e.timeframe} candle closed ${e.kind} your price ${e.kind === 'above' ? '⬆️' : '⬇️'}`
    : (WHAT[e.kind] ?? 'hit your line');

export const LATE_AFTER = 60_000;

export function formatPrice(value: number): string {
  const digits = value >= 1000 ? 2 : value >= 1 ? 4 : 8;
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits });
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

export function alertMessage(e: HitEvent): string {
  const when = new Date(e.hit_at).toLocaleString('en-GB', {
    timeZone: e.time_zone,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const lines = [
    `🔔 ${e.symbol.replace(/\.P$/, ' Futures')} ${what(e)}`,
    `Price: ${formatPrice(e.line_price)}`,
    `Time: ${when}`,
  ];
  if (e.note) lines.push(`Note: ${e.note}`);
  const late = e.found_at - e.hit_at;
  if (late > LATE_AFTER) lines.push(`Late by ${duration(late)}: the server was asleep or could not read prices.`);
  return lines.join('\n');
}
