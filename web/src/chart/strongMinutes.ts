import type { IPrimitivePaneView, ISeriesPrimitive, Time } from 'lightweight-charts';
import { loadMinutes, type Minute } from '../binance';

const MINUTE = 60_000;
const PERIOD = 3 * 1440 * MINUTE;
/** At most this many are marked, and only when they are really unusual for the coin. */
const MOST = 30;
const UNUSUAL = 4;
const RADIUS = 7;
const GAP = 13;

export interface StrongMinute {
  time: number;
  /** Bought and sold by people who did not want to wait, in USDT. */
  bought: number;
  sold: number;
}

/** The minutes where one side was much stronger than normal for this coin. */
export function strongest(minutes: Minute[]): StrongMinute[] {
  const gap = (m: StrongMinute) => Math.abs(m.bought - m.sold);
  const all = minutes.map((m) => ({ time: m.time, bought: m.bought, sold: m.total - m.bought }));
  const sorted = all.map(gap).sort((a, b) => a - b);
  const normal = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const limit = Math.max(normal * UNUSUAL, sorted.at(-MOST) ?? 0);
  return all.filter((m) => gap(m) > 0 && gap(m) >= limit);
}

/** Closed minutes of the coins seen since the page was opened. */
const memories = new Map<string, Minute[]>();

/** Keeps the last 3 days of one coin up to date. About 5 requests at first, then one each minute. */
export class MinuteFeed {
  found: StrongMinute[] = [];
  private stopped = false;
  private busy = false;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly symbol: string,
    private readonly now: () => number,
    private readonly onFound: () => void,
  ) {
    void this.update();
    this.timer = setInterval(() => !document.hidden && void this.update(), MINUTE);
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
  }

  private async update(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = this.now();
      const known = memories.get(this.symbol) ?? [];
      const oldest = Math.floor((now - PERIOD) / MINUTE) * MINUTE;
      const from = Math.max(oldest, known.length ? known.at(-1)!.time + MINUTE : 0);
      const fresh = await loadMinutes(this.symbol, from, now);
      const minutes = [...known.filter((m) => m.time >= oldest), ...fresh.filter((m) => m.time + MINUTE <= now)];
      memories.set(this.symbol, minutes);
      if (this.stopped) return;
      this.found = strongest(minutes);
      this.onFound();
    } catch {
      // Tried again in a minute.
    } finally {
      this.busy = false;
    }
  }
}

export interface CandlePlace {
  /** Middle of the candle that contains a moment, and its top and bottom, in pixels. */
  candle(time: number): { index: number; x: number; top: number; bottom: number } | null;
}

interface Diamond {
  key: string;
  buy: boolean;
  minutes: StrongMinute[];
  x: number;
  y: number;
}

/** Green diamonds under candles with strong buying, red ones above candles with strong selling. */
export class StrongMinuteLayer implements ISeriesPrimitive<Time> {
  feed: MinuteFeed | null = null;
  colors = { buy: '', sell: '' };
  private requestUpdate: () => void = () => {};
  private readonly views: IPrimitivePaneView[] = [
    {
      zOrder: () => 'top',
      renderer: () => ({ draw: (target) => target.useMediaCoordinateSpace(({ context }) => this.draw(context)) }),
    },
  ];

  constructor(private readonly at: CandlePlace) {}

  attached({ requestUpdate }: { requestUpdate: () => void }): void {
    this.requestUpdate = requestUpdate;
  }

  refresh(): void {
    this.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /** One diamond for each candle and side, also when the candle holds several strong minutes. */
  private diamonds(): Diamond[] {
    const out = new Map<string, Diamond>();
    for (const minute of this.feed?.found ?? []) {
      const candle = this.at.candle(minute.time);
      if (!candle) continue;
      const buy = minute.bought > minute.sold;
      const key = `${buy ? 'b' : 's'}${candle.index}`;
      const known = out.get(key);
      if (known) known.minutes.push(minute);
      else out.set(key, { key, buy, minutes: [minute], x: candle.x, y: buy ? candle.bottom + GAP : candle.top - GAP });
    }
    return [...out.values()];
  }

  find(x: number, y: number, extra: number): Diamond | null {
    return this.diamonds().find((d) => Math.abs(d.x - x) + Math.abs(d.y - y) <= RADIUS + 2 + extra) ?? null;
  }

  private draw(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    for (const { x, y, buy } of this.diamonds()) {
      ctx.beginPath();
      ctx.moveTo(x, y - RADIUS);
      ctx.lineTo(x + RADIUS, y);
      ctx.lineTo(x, y + RADIUS);
      ctx.lineTo(x - RADIUS, y);
      ctx.closePath();
      ctx.fillStyle = ctx.strokeStyle = buy ? this.colors.buy : this.colors.sell;
      ctx.globalAlpha = 0.4;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();
  }
}
