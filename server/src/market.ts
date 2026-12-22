import { LENGTH, type Candle, type CandleSource, type Interval } from './scan.js';

const PAGE = 1000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class UnknownSymbol extends Error {}

/** Public Binance spot prices over HTTP. No API key is needed. */
export class Market {
  private preferred = 0;
  /** Hosts that told us to wait, and until when. */
  private readonly blocked = new Map<string, number>();

  /** True when every host turned us away because of where this server is. */
  refused = false;

  constructor(
    private readonly hosts: string[],
    readonly path = '/api/v3',
  ) {}

  async get(path: string): Promise<unknown> {
    let lastError: unknown;
    let refusals = 0;
    for (let attempt = 0; attempt < this.hosts.length * 2; attempt++) {
      const index = (this.preferred + attempt) % this.hosts.length;
      const host = this.hosts[index]!;
      const pause = (this.blocked.get(host) ?? 0) - Date.now();
      if (pause > 0) {
        lastError ??= new Error(`Binance asked us to wait ${Math.ceil(pause / 1000)}s`);
        continue;
      }
      try {
        const res = await fetch(host + path, { signal: AbortSignal.timeout(10_000) });
        if (res.ok) {
          const data = await res.json();
          this.preferred = index;
          this.refused = false;
          return data;
        }
        if (res.status === 429 || res.status === 418) {
          const seconds = Number(res.headers.get('retry-after')) || 60;
          this.blocked.set(host, Date.now() + seconds * 1000);
          lastError = new Error(`Binance rate limit reached, waiting ${seconds}s`);
          continue;
        }
        const text = await res.text();
        if (res.status === 400 && text.includes('-1121')) throw new UnknownSymbol('Unknown coin pair');
        if (res.status === 451 || res.status === 403) refusals++;
        lastError = new Error(`Binance answered ${res.status}`);
      } catch (error) {
        if (error instanceof UnknownSymbol) throw error;
        lastError = error;
      }
      await wait(250 * (attempt + 1));
    }
    if (refusals >= this.hosts.length) this.refused = true;
    throw lastError;
  }

  async page(symbol: string, interval: Interval, start: number, limit = PAGE): Promise<Candle[]> {
    const query = new URLSearchParams({
      symbol,
      interval,
      startTime: String(start),
      endTime: String(start + limit * LENGTH[interval] - 1),
      limit: String(limit),
    });
    const rows = (await this.get(`${this.path}/klines?${query}`)) as [number, ...string[]][];
    return rows.map((r) => ({
      open: r[0],
      o: Number(r[1]),
      h: Number(r[2]),
      l: Number(r[3]),
      c: Number(r[4]),
    }));
  }
}

/**
 * Price history for one coin during one catch-up run. Downloads come in fixed
 * blocks of 1000 candles, so many alerts on the same coin share them.
 */
export class History implements CandleSource {
  private readonly pages = new Map<string, Promise<Candle[]>>();

  constructor(
    protected readonly market: Market,
    protected readonly symbol: string,
  ) {}

  async candles(interval: Interval, start: number, end: number): Promise<Candle[]> {
    const block = PAGE * LENGTH[interval];
    const out: Candle[] = [];
    for (let at = Math.floor(start / block) * block; at < end; at += block) {
      for (const candle of await this.load(interval, at)) {
        if (candle.open >= start && candle.open < end) out.push(candle);
      }
    }
    return out;
  }

  private load(interval: Interval, at: number): Promise<Candle[]> {
    const key = `${interval}:${at}`;
    let page = this.pages.get(key);
    if (!page) {
      page = this.market.page(this.symbol, interval, at);
      this.pages.set(key, page);
      if (this.pages.size > 40) this.pages.delete(this.pages.keys().next().value!);
    }
    return page;
  }
}
