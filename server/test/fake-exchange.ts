/** A stand-in for Binance: same URLs and answers, but the test decides the price. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

type PriceAt = (seconds: number) => number;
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
  private readonly http: Server;
  private readonly wss: WebSocketServer;
  private readonly timer: NodeJS.Timeout;
  private readonly subs = new Map<WebSocket, Set<string>>();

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
      if (url.pathname.endsWith('/klines')) {
        const len = this.length(q.get('interval')!);
        const limit = Number(q.get('limit') ?? 500);
        const now = Math.floor(Date.now() / 1000);
        const end = Math.min(now, Math.floor(Number(q.get('endTime') ?? Date.now()) / 1000));
        let start = q.has('startTime')
          ? Math.ceil(Number(q.get('startTime')) / 1000 / len) * len
          : (Math.floor(end / len) - limit + 1) * len;
        const rows = [];
        for (let i = 0; i < limit && start <= end; i++, start += len) rows.push(this.row(start, len, now));
        return void res.end(JSON.stringify(rows));
      }
      if (url.pathname.endsWith('/exchangeInfo')) {
        return void res.end(
          JSON.stringify({ symbols: [{ filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.01000000' }] }] }),
        );
      }
      if (url.pathname.endsWith('/ticker/24hr')) {
        const now = Math.floor(Date.now() / 1000);
        const names = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'TONUSDT', 'ADAUSDT'];
        return void res.end(
          JSON.stringify(
            names.map((symbol, i) => ({
              symbol,
              lastPrice: String(this.price(now)),
              openPrice: String(this.price(now - 86400)),
              quoteVolume: String(1e9 / (i + 1)),
              count: 1000,
            })),
          ),
        );
      }
      res.writeHead(404).end('{}');
    });
    this.wss = new WebSocketServer({ server: this.http });
    this.wss.on('connection', (socket, req) => {
      const set = new Set<string>(new URL(req.url!, 'ws://x').searchParams.get('streams')?.split('/') ?? []);
      this.subs.set(socket, set);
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

  private ohlc(start: number, len: number, now: number): number[] {
    const last = Math.min(start + len - 1, now);
    const step = Math.max(1, Math.floor(len / this.samples));
    const o = this.price(start);
    const c = this.price(last);
    let h = Math.max(o, c);
    let l = Math.min(o, c);
    for (let t = start; t <= last; t += step) {
      const p = this.price(t);
      if (p > h) h = p;
      if (p < l) l = p;
    }
    return [o, h, l, c];
  }

  private row(start: number, len: number, now: number): unknown[] {
    const volume = 10 + 8 * Math.abs(Math.sin(start * 12.9898));
    return [start * 1000, ...this.ohlc(start, len, now).map(String), String(volume), (start + len) * 1000 - 1];
  }

  private push(): void {
    if (this.down || this.quiet) return;
    const now = Math.floor(Date.now() / 1000);
    for (const [socket, streams] of this.subs) {
      for (const stream of streams) {
        const [name, kind] = stream.split('@') as [string, string];
        const s = name.toUpperCase();
        if (kind.startsWith('kline_')) {
          const len = this.length(kind.slice(6));
          const start = Math.floor(now / len) * len;
          const [o, h, l, c] = this.ohlc(start, len, now).map(String);
          const k = { t: start * 1000, o, h, l, c, v: '12', x: false };
          socket.send(JSON.stringify({ stream, data: { e: 'kline', s, k } }));
        } else {
          const data = { e: '24hrMiniTicker', s, c: String(this.price(now)), o: String(this.price(now - 86400)) };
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
