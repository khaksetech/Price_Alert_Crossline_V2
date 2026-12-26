import type { IPrimitivePaneView, ISeriesPrimitive, Time } from 'lightweight-charts';
import { loadTrades, openStream, type Trade } from '../binance';
import { plainName, sideOf } from '../format';

/** One market order. It can be filled in many small pieces; they are added up here. */
export interface BigTrade {
  time: number;
  /** Average price of all pieces. */
  price: number;
  /** In coins. */
  amount: number;
  /** In USDT, or whatever the coin is priced in. */
  value: number;
  /** True when the order that did not want to wait was a buy. */
  buy: boolean;
}

/** The default size of a big trade: 24-hour volume divided by this. */
export const VOLUME_PART = 10_000;
const KEEP = 400;

export const LEVELS = [
  { from: 20, name: 'Huge', radius: 15 },
  { from: 5, name: 'Very big', radius: 10 },
  { from: 1, name: 'Big', radius: 6 },
];
export const levelOf = (value: number, size: number) => LEVELS.find((l) => value >= l.from * size) ?? LEVELS[2];

interface Memory {
  found: BigTrade[];
  lastId: number;
  /** The order that is being added up now. */
  open: BigTrade | null;
}
/** What was seen stays until the page is reloaded, also when you look at another coin. */
const memories = new Map<string, Memory>();

/** Adds one piece. Returns true when there is something new to draw. */
export function addTrade(memory: Memory, trade: Trade, size: number): boolean {
  if (trade.id <= memory.lastId) return false;
  memory.lastId = trade.id;
  const value = trade.price * trade.amount;
  const { open } = memory;
  // Pieces of one order have the same moment and the same side.
  const same = open !== null && open.time === trade.time && open.buy === trade.buy;
  const order = same ? open : { time: trade.time, price: trade.price, amount: 0, value: 0, buy: trade.buy };
  order.amount += trade.amount;
  order.value += value;
  order.price = order.value / order.amount;
  memory.open = order;
  if (!(size > 0) || order.value < size) return false;
  if (memory.found.at(-1) !== order) memory.found.push(order);
  if (memory.found.length > KEEP) memory.found.splice(0, memory.found.length - KEEP);
  return true;
}

export const newMemory = (): Memory => ({ found: [], lastId: 0, open: null });

/** Watches the live trades of one coin and keeps the big ones. */
export class TradeFeed {
  size = 0;
  private readonly memory: Memory;
  private waiting: Trade[] | null = null;
  private stopped = false;
  private readonly close: () => void;

  constructor(
    private readonly symbol: string,
    private readonly onFound: () => void,
  ) {
    const memory = memories.get(symbol) ?? newMemory();
    memories.set(symbol, memory);
    this.memory = memory;
    this.close = openStream(sideOf(symbol), [`${plainName(symbol).toLowerCase()}@aggTrade`], {
      onOpen: () => void this.fill(),
      onMessage: (data) => {
        if (data.e !== 'aggTrade') return;
        const trade: Trade = { id: data.a, time: data.T, price: +data.p, amount: +data.q, buy: !data.m };
        if (this.waiting) this.waiting.push(trade);
        else this.take([trade]);
      },
    });
  }

  get found(): readonly BigTrade[] {
    return this.memory.found.filter((t) => t.value >= this.size);
  }

  stop(): void {
    this.stopped = true;
    this.close();
  }

  private take(trades: Trade[]): void {
    let news = false;
    for (const trade of trades) news = addTrade(this.memory, trade, this.size) || news;
    if (news) this.onFound();
  }

  /** The newest trades from before the live connection. Live ones wait, so nothing is counted twice. */
  private async fill(): Promise<void> {
    this.waiting ??= [];
    const past = await loadTrades(this.symbol).catch(() => []);
    for (let i = 0; i < 50 && !this.size && !this.stopped; i++) await new Promise((r) => setTimeout(r, 100));
    if (this.stopped) return;
    const live = this.waiting ?? [];
    this.waiting = null;
    this.take([...past, ...live]);
  }
}

export interface Place {
  x(time: number): number | null;
  y(price: number): number | null;
}

/** Draws a circle for every big trade. */
export class BigTradeLayer implements ISeriesPrimitive<Time> {
  feed: TradeFeed | null = null;
  colors = { buy: '', sell: '' };
  private requestUpdate: () => void = () => {};
  private readonly views: IPrimitivePaneView[] = [
    {
      zOrder: () => 'top',
      renderer: () => ({ draw: (target) => target.useMediaCoordinateSpace(({ context }) => this.draw(context)) }),
    },
  ];

  constructor(private readonly at: Place) {}

  attached({ requestUpdate }: { requestUpdate: () => void }): void {
    this.requestUpdate = requestUpdate;
  }

  refresh(): void {
    this.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private *circles(): Generator<{ trade: BigTrade; x: number; y: number; radius: number }> {
    if (!this.feed?.size) return;
    for (const trade of this.feed.found) {
      const x = this.at.x(trade.time);
      const y = this.at.y(trade.price);
      if (x !== null && y !== null) yield { trade, x, y, radius: levelOf(trade.value, this.feed.size).radius };
    }
  }

  /** The circle under the pointer. The smallest one wins, because it lies inside the bigger ones. */
  find(x: number, y: number, extra: number): { trade: BigTrade; x: number; y: number } | null {
    let best: { trade: BigTrade; x: number; y: number; radius: number } | null = null;
    for (const c of this.circles()) {
      if (Math.hypot(c.x - x, c.y - y) <= c.radius + extra && (!best || c.radius <= best.radius)) best = c;
    }
    return best;
  }

  private draw(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    for (const { trade, x, y, radius } of this.circles()) {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = ctx.strokeStyle = trade.buy ? this.colors.buy : this.colors.sell;
      ctx.globalAlpha = 0.3;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();
  }
}
