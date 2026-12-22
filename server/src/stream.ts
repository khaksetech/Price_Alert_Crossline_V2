import WebSocket from 'ws';
import type { Candle } from './scan.js';

const KEEP = 300;

interface Feed {
  /** One-second candles received without a break on the current connection. */
  recent: Candle[];
  forming: Candle | null;
}

interface KlineMessage {
  data?: {
    e?: string;
    s: string;
    k: { t: number; o: string; h: string; l: string; c: string; x: boolean };
  };
}

/** Live one-second candles from Binance. Reconnects by itself. */
export class Stream {
  private socket: WebSocket | null = null;
  private wanted = new Set<string>();
  private subscribed = new Set<string>();
  private feeds = new Map<string, Feed>();
  private failures = 0;
  private hostIndex = 0;
  private lastSign = 0;
  private messageId = 0;
  private syncTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private readonly watchdog: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly hosts: string[],
    private readonly onCandle: (symbol: string) => void,
  ) {
    this.watchdog = setInterval(() => {
      // Binance pings every 20 seconds, so a minute of silence means a dead line.
      if (this.socket && Date.now() - this.lastSign > 60_000) this.socket.terminate();
    }, 15_000);
  }

  setSymbols(symbols: Iterable<string>): void {
    this.wanted = new Set(symbols);
    if (this.syncTimer || this.stopped) return;
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      this.sync();
    }, 250);
  }

  /** Candles received so far, oldest first, with no gaps in what was sent. */
  recent(symbol: string): readonly Candle[] {
    return this.feeds.get(symbol)?.recent ?? [];
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.watchdog);
    if (this.syncTimer) clearTimeout(this.syncTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.socket?.terminate();
  }

  private sync(): void {
    if (this.stopped) return;
    if (!this.socket) {
      if (this.wanted.size && !this.retryTimer) this.connect();
      return;
    }
    if (this.socket.readyState !== WebSocket.OPEN) return;
    if (!this.wanted.size) {
      this.socket.close();
      return;
    }
    const add = [...this.wanted].filter((s) => !this.subscribed.has(s));
    const drop = [...this.subscribed].filter((s) => !this.wanted.has(s));
    this.send('SUBSCRIBE', add);
    this.send('UNSUBSCRIBE', drop);
    for (const symbol of add) this.subscribed.add(symbol);
    for (const symbol of drop) {
      this.subscribed.delete(symbol);
      this.feeds.delete(symbol);
    }
  }

  private send(method: string, symbols: string[]): void {
    if (!symbols.length) return;
    const params = symbols.map((s) => `${s.toLowerCase()}@kline_1s`);
    this.socket?.send(JSON.stringify({ method, params, id: ++this.messageId }));
  }

  private connect(): void {
    const socket = new WebSocket(`${this.hosts[this.hostIndex % this.hosts.length]}/stream`, {
      handshakeTimeout: 10_000,
    });
    this.socket = socket;
    this.lastSign = Date.now();
    socket.on('open', () => this.sync());
    socket.on('ping', () => (this.lastSign = Date.now()));
    socket.on('message', (raw) => {
      this.lastSign = Date.now();
      this.failures = 0;
      this.receive(JSON.parse(raw.toString()) as KlineMessage);
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      this.socket = null;
      this.subscribed.clear();
      this.feeds.clear(); // Forget everything: the hole must be filled from history.
      if (this.stopped || !this.wanted.size) return;
      this.hostIndex++;
      const delay = Math.min(30_000, 1000 * 2 ** this.failures++);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.sync();
      }, delay);
    });
  }

  private receive(message: KlineMessage): void {
    const data = message.data;
    if (data?.e !== 'kline' || !this.wanted.has(data.s)) return;
    const k = data.k;
    const candle: Candle = { open: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c };
    let feed = this.feeds.get(data.s);
    if (!feed) this.feeds.set(data.s, (feed = { recent: [], forming: null }));

    const done: Candle[] = [];
    if (feed.forming && feed.forming.open < candle.open) done.push(feed.forming);
    if (k.x) {
      done.push(candle);
      feed.forming = null;
    } else {
      feed.forming = candle;
    }
    if (!done.length) return;
    feed.recent.push(...done);
    if (feed.recent.length > KEEP) feed.recent.splice(0, feed.recent.length - KEEP);
    this.onCandle(data.s);
  }
}
