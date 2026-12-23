import { LENGTH, type Candle, type Interval } from './scan.js';
import { History, type Market } from './market.js';
import { Stream, type StreamMessage } from './stream.js';

/**
 * Binance USDT perpetual futures.
 *
 * A futures coin is written with ".P" at the end (BTCUSDT.P), so spot and
 * futures lines never mix. Futures has no one-second candles, so we make them:
 * from the list of trades for the past, and from candle updates for live prices.
 */
const MARK = '.P';
export const isFutures = (symbol: string) => symbol.endsWith(MARK);
export const plainName = (symbol: string) => (isFutures(symbol) ? symbol.slice(0, -MARK.length) : symbol);

const SECOND = 1000;
const toSecond = (t: number) => Math.floor(t / SECOND) * SECOND;
const flat = (open: number, price: number): Candle => ({ open, o: price, h: price, l: price, c: price });

interface Trade {
  a: number; // id
  p: string; // price
  T: number; // time
}
const MOST_TRADES = 40; // pages of 1000

export class FuturesHistory extends History {
  private readonly made = new Map<string, Promise<Candle[]>>();

  constructor(market: Market, symbol: string) {
    super(market, plainName(symbol));
  }

  override candles(interval: Interval, start: number, end: number): Promise<Candle[]> {
    if (interval !== '1s') return super.candles(interval, start, end);
    if (end <= start) return Promise.resolve([]);
    const key = `${start}:${end}`;
    let seconds = this.made.get(key);
    if (!seconds) this.made.set(key, (seconds = this.seconds(start, end)));
    return seconds;
  }

  private async trades(start: number, end: number): Promise<Trade[]> {
    const ask = (query: Record<string, string | number>) =>
      this.market.get(
        `/fapi/v1/aggTrades?${new URLSearchParams({ symbol: this.symbol, limit: '1000', ...query } as Record<string, string>)}`,
      ) as Promise<Trade[]>;
    const all = await ask({ startTime: start, endTime: end - 1 });
    for (let page = all; page.length === 1000 && page.at(-1)!.T < end; ) {
      if (all.length >= MOST_TRADES * 1000) throw new Error('Too many trades to read at once');
      page = await ask({ fromId: page.at(-1)!.a + 1 });
      all.push(...page);
    }
    return all.filter((t) => t.T >= start && t.T < end);
  }

  private async seconds(start: number, end: number): Promise<Candle[]> {
    const trades = await this.trades(start, end);
    const out: Candle[] = [];
    let last: number | null = null;
    if (!trades.length) {
      // Nobody traded, but a sloped line can still move across the standing price.
      const minute = Math.floor(start / LENGTH['1m']) * LENGTH['1m'];
      last = (await this.market.page(this.symbol, '1m', minute, 1)).at(-1)?.c ?? null;
    }
    let i = 0;
    for (let open = start; open < end; open += SECOND) {
      let candle = last === null ? null : flat(open, last);
      for (; i < trades.length && trades[i]!.T < open + SECOND; i++) {
        const price = Number(trades[i]!.p);
        candle ??= flat(open, price);
        candle.h = Math.max(candle.h, price);
        candle.l = Math.min(candle.l, price);
        candle.c = price;
      }
      if (!candle) continue; // before the first trade of the period
      out.push(candle);
      last = candle.c;
    }
    return out;
  }
}

interface Watch {
  minute: number;
  high: number;
  low: number;
  /** Newest price. */
  price: number;
  /** Price at the end of the last finished second. */
  closed: number;
  /** First second that is not finished yet. */
  next: number;
  open: Map<number, Candle>;
}

/** Live futures prices, cut into one-second candles. */
export class FuturesStream extends Stream {
  private readonly watches = new Map<string, Watch>();

  protected override address(host: string): string {
    return `${host}/market/stream`;
  }

  protected override channel(symbol: string): string {
    return `${plainName(symbol).toLowerCase()}@kline_1m`;
  }

  /** One message every second. It proves that nothing is missing when a coin is quiet. */
  protected override extras(): string[] {
    return ['btcusdt@markPrice@1s'];
  }

  protected override forget(symbol?: string): void {
    super.forget(symbol);
    if (symbol) this.watches.delete(symbol);
    else this.watches.clear();
  }

  protected override receive({ data }: StreamMessage): void {
    if (!data?.E) return;
    const symbol = `${data.s}${MARK}`;
    if (data.e === 'kline' && data.k && this.wanted.has(symbol)) this.update(symbol, data.E, data.k);
    this.finishSeconds(data.E);
  }

  /**
   * An update carries the highest and lowest price of the whole minute so far.
   * Only what is new since the update before it happened just now.
   */
  private update(symbol: string, time: number, k: NonNullable<NonNullable<StreamMessage['data']>['k']>): void {
    const [h, l, c] = [+k.h, +k.l, +k.c];
    const w = this.watches.get(symbol);
    if (!w) {
      this.watches.set(symbol, {
        minute: k.t,
        high: h,
        low: l,
        price: c,
        closed: c,
        next: toSecond(time) + SECOND, // this second is half over, so start with the next one
        open: new Map(),
      });
      return;
    }
    if (k.t < w.minute) return;
    const fresh = k.t > w.minute;
    let high = Math.max(w.price, c);
    let low = Math.min(w.price, c);
    if (fresh || h > w.high) high = Math.max(high, h);
    if (fresh || l < w.low) low = Math.min(low, l);

    // The last update of a minute can be sent just after it ended, but its price belongs to that minute.
    const second = Math.max(Math.min(toSecond(time), k.t + 59 * SECOND), w.next);
    const candle = w.open.get(second);
    if (candle) {
      candle.h = Math.max(candle.h, high);
      candle.l = Math.min(candle.l, low);
      candle.c = c;
    } else {
      w.open.set(second, { open: second, o: w.price, h: high, l: low, c });
    }
    Object.assign(w, { minute: k.t, high: h, low: l, price: c });
  }

  private finishSeconds(clock: number): void {
    const until = toSecond(clock) - SECOND; // one second of room for messages in a mixed order
    for (const [symbol, w] of this.watches) {
      const done: Candle[] = [];
      for (; w.next < until; w.next += SECOND) {
        const candle = w.open.get(w.next) ?? flat(w.next, w.closed);
        w.open.delete(w.next);
        w.closed = candle.c;
        done.push(candle);
      }
      if (done.length) this.deliver(symbol, done);
    }
  }
}
