/** A stand-in for Binance: same URLs and answers, but the test decides the price. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

type PriceAt = (seconds: number) => number;
const NAMES = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'TONUSDT', 'ADAUSDT'];
const UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };

export class FakeExchange {
  requests = 0;
  down = false;
  /** Price history is refused, as when a shared address used up its limit. Live prices still work. */
  refuse = false;
  /** Prices looked at per candle. 3600 is exact for one hour. */
  samples = 3600;
  /** Coins that trade so little that no live candles are sent. */
  quiet = false;
  /** Futures prices. The same as spot unless a test says otherwise. */
  futuresPrice: PriceAt | null = null;
  /** Binance turns futures requests away because of the server's location. */
  futuresRefused = false;
  /** Trades per second in the futures trade list. 0 means nobody trades. */
  tradesPerSecond = 3;
  /** Extra trades to send live: [price, amount, buyer waited (a sell)]. */
  orders: [number, number, boolean][] = [];
  private readonly http: Server;
  private readonly wss: WebSocketServer;
  private readonly timer: NodeJS.Timeout;
  private readonly subs = new Map<WebSocket, Set<string>>();
  private readonly futuresSockets = new WeakSet<WebSocket>();

  constructor(public price: PriceAt) {
    this.http = createServer((req, res) => {
      const url = new URL(req.url!, 'http://x');
      this.requests++;
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('content-type', 'application/json');
      if (this.down) return void res.writeHead(503).end('{}');
      if (this.refuse) {
        return void res.writeHead(429, { 'retry-after': '3' }).end('{"code":-1003,"msg":"Too much request weight used"}');
      }
      const q = url.searchParams;
      const futures = url.pathname.startsWith('/fapi/');
      const price = futures ? (this.futuresPrice ?? this.price) : this.price;
      if (futures && this.futuresRefused) return void res.writeHead(451).end('{"code":0,"msg":"restricted location"}');
      if (futures && q.get('interval') === '1s') return void res.writeHead(400).end('{"code":-1120}');
      if (url.pathname.endsWith('/aggTrades') && !q.has('startTime') && !q.has('fromId')) {
        const now = Date.now();
        const rows = Array.from({ length: 60 }, (_, i) => {
          const T = now - (60 - i) * 1000;
          return { a: T * 10, T, p: String(price(Math.floor(T / 1000))), q: i === 30 ? '3' : '0.01', m: i % 2 === 0 };
        });
        return void res.end(JSON.stringify(rows));
      }
      if (url.pathname === '/fapi/v1/aggTrades') {
        const per = this.tradesPerSecond;
        const end = Math.min(Date.now(), Number(q.get('endTime') ?? Infinity));
        let id = q.has('fromId') ? Number(q.get('fromId')) : Math.ceil((Number(q.get('startTime')) / 1000) * per);
        const rows = [];
        for (; per && rows.length < 1000 && (id / per) * 1000 <= end; id++) {
          rows.push({ a: id, p: String(price(Math.floor(id / per))), T: Math.floor((id / per) * 1000) });
        }
        return void res.end(JSON.stringify(rows));
      }
      if (url.pathname.endsWith('/klines')) {
        const len = this.length(q.get('interval')!);
        const limit = Number(q.get('limit') ?? 500);
        const now = Math.floor(Date.now() / 1000);
        const end = Math.min(now, Math.floor(Number(q.get('endTime') ?? Date.now()) / 1000));
        let start = q.has('startTime')
          ? Math.ceil(Number(q.get('startTime')) / 1000 / len) * len
          : (Math.floor(end / len) - limit + 1) * len;
        const rows = [];
        for (let i = 0; i < limit && start <= end; i++, start += len) rows.push(this.row(start, len, now, price));
        return void res.end(JSON.stringify(rows));
      }
      if (url.pathname.endsWith('/exchangeInfo')) {
        return void res.end(
          JSON.stringify({
            symbols: NAMES.map((symbol) => ({
              symbol,
              filters: [{ filterType: 'PRICE_FILTER', tickSize: futures ? '0.10' : '0.01000000' }],
            })),
          }),
        );
      }
      if (url.pathname.endsWith('/ticker/24hr')) {
        const now = Math.floor(Date.now() / 1000);
        const names = futures ? [...NAMES.filter((n) => n !== 'TONUSDT'), '1000PEPEUSDT', 'BTCUSDT_270326'] : [...NAMES, 'PEPEUSDT'];
        const one = q.get('symbol');
        const ticker = (symbol: string, i: number) => ({
          symbol,
          lastPrice: String(price(now)),
          openPrice: String(price(now - 86400)),
          quoteVolume: String(1e9 / (i + 1)),
          count: 1000,
        });
        return void res.end(
          JSON.stringify(
            one ? ticker(one, 0) : names.map(ticker),
          ),
        );
      }
      res.writeHead(404).end('{}');
    });
    this.wss = new WebSocketServer({
      server: this.http,
      verifyClient: ({ req }, done) => done(!(this.futuresRefused && req.url!.startsWith('/market/')), 451),
    });
    this.wss.on('connection', (socket, req) => {
      const set = new Set<string>(new URL(req.url!, 'ws://x').searchParams.get('streams')?.split('/') ?? []);
      this.subs.set(socket, set);
      if (req.url!.startsWith('/market/')) this.futuresSockets.add(socket);
      socket.on('close', () => this.subs.delete(socket));
      socket.on('message', (raw) => {
        const { method, params, id } = JSON.parse(String(raw));
        for (const p of params) method === 'SUBSCRIBE' ? set.add(p) : set.delete(p);
        socket.send(JSON.stringify({ result: null, id }));
      });
    });
    this.timer = setInterval(() => this.push(), 250);
  }

  private length(interval: string): number {
    return Number(interval.slice(0, -1)) * UNITS[interval.slice(-1)]!;
  }

  private ohlc(start: number, len: number, now: number, price = this.price): number[] {
    const last = Math.min(start + len - 1, now);
    const step = Math.max(1, Math.floor(len / this.samples));
    const o = price(start);
    const c = price(last);
    let h = Math.max(o, c);
    let l = Math.min(o, c);
    for (let t = start; t <= last; t += step) {
      const p = price(t);
      if (p > h) h = p;
      if (p < l) l = p;
    }
    return [o, h, l, c];
  }

  private row(start: number, len: number, now: number, price: PriceAt): unknown[] {
    const volume = 10 + 8 * Math.abs(Math.sin(start * 12.9898));
    const bars = this.ohlc(start, len, now, price);
    const total = volume * bars[3]!;
    // Mostly balanced, with a strong buying or selling minute now and then.
    const share = (start / 60) % 307 === 0 ? 0.97 : (start / 60) % 401 === 0 ? 0.03 : 0.5 + 0.04 * Math.sin(start * 7.7);
    return [start * 1000, ...bars.map(String), String(volume), (start + len) * 1000 - 1, String(total), 100, String(volume * share), String(total * share), '0'];
  }

  private push(): void {
    if (this.down) return;
    const now = Math.floor(Date.now() / 1000);
    const orders = this.orders.splice(0);
    for (const [socket, streams] of this.subs) {
      const futures = this.futuresSockets.has(socket);
      const price = futures ? (this.futuresPrice ?? this.price) : this.price;
      for (const stream of streams) {
        const [name, kind] = stream.split('@') as [string, string];
        const s = name.toUpperCase();
        const E = Date.now();
        if (kind === 'markPrice') {
          if (E % 1000 < 250) socket.send(JSON.stringify({ stream, data: { e: 'markPriceUpdate', E, s } }));
          continue;
        }
        if (this.quiet) continue;
        if (kind === 'aggTrade') {
          const all: [number, number, boolean][] = [[price(now), 0.01, E % 2 === 0], ...orders];
          all.forEach(([p, q, m], i) =>
            socket.send(JSON.stringify({ stream, data: { e: 'aggTrade', E, s, a: E * 10 + i, p: String(p), q: String(q), T: i ? E + 1 : E, m } })),
          );
          continue;
        }
        if (kind.startsWith('kline_')) {
          const len = this.length(kind.slice(6));
          const start = Math.floor(now / len) * len;
          const [o, h, l, c] = this.ohlc(start, len, now, price).map(String);
          const k = { t: start * 1000, o, h, l, c, v: '12', x: false };
          socket.send(JSON.stringify({ stream, data: { e: 'kline', E, s, k } }));
        } else {
          const data = { e: '24hrMiniTicker', s, c: String(price(now)), o: String(price(now - 86400)), q: String(1e9) };
          socket.send(JSON.stringify({ stream, data }));
        }
      }
    }
  }

  dropConnections(): void {
    for (const socket of this.subs.keys()) socket.terminate();
  }

  async listen(port = 0): Promise<{ rest: string; stream: string }> {
    await new Promise<void>((resolve) => this.http.listen(port, '127.0.0.1', resolve));
    const at = `127.0.0.1:${(this.http.address() as AddressInfo).port}`;
    return { rest: `http://${at}`, stream: `ws://${at}` };
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    this.dropConnections();
    this.http.closeAllConnections();
    await new Promise((resolve) => this.http.close(resolve));
  }
}
