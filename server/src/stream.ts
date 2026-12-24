import WebSocket from 'ws';
import type { Candle } from './scan.js';

const KEEP = 300;

interface Feed {
  /** One-second candles received without a break on the current connection. */
  recent: Candle[];
  forming: Candle | null;
}

export interface StreamMessage {
  data?: {
    e?: string;
    /** When the exchange sent it. */
    E?: number;
    s: string;
    k?: { t: number; o: string; h: string; l: string; c: string; x: boolean };
  };
}

/** Live one-second candles from Binance. Reconnects by itself. */
export class Stream {
  private socket: WebSocket | null = null;
  protected wanted = new Set<string>();
  private subscribed = new Set<string>();
  private feeds = new Map<string, Feed>();
  private failures = 0;
  /** The exchange turned us away because of where this server is. */
  refused = false;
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

  /** Is this coin being followed on a working connection? Quiet coins send nothing, but the line stays alive. */
  follows(symbol: string): boolean {
    return this.socket?.readyState === WebSocket.OPEN && this.subscribed.has(symbol) && Date.now() - this.lastSign < 60_000;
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
    if (!this.subscribed.size) this.send('SUBSCRIBE', this.extras());
    const add = [...this.wanted].filter((s) => !this.subscribed.has(s));
    const drop = [...this.subscribed].filter((s) => !this.wanted.has(s));
    this.send('SUBSCRIBE', add.map((symbol) => this.channel(symbol)));
    this.send('UNSUBSCRIBE', drop.map((symbol) => this.channel(symbol)));
    for (const symbol of add) this.subscribed.add(symbol);
    for (const symbol of drop) {
      this.subscribed.delete(symbol);
      this.forget(symbol);
    }
  }

  protected address(host: string): string {
    return `${host}/stream`;
  }

  protected channel(symbol: string): string {
    return `${symbol.toLowerCase()}@kline_1s`;
  }

  /** Channels that are always on. */
  protected extras(): string[] {
    return [];
  }

  /** Drop what was received for one coin, or for all when the connection is gone. */
  protected forget(symbol?: string): void {
    if (symbol) this.feeds.delete(symbol);
    else this.feeds.clear();
  }

  private send(method: string, params: string[]): void {
    if (!params.length) return;
    this.socket?.send(JSON.stringify({ method, params, id: ++this.messageId }));
  }

  private connect(): void {
    const socket = new WebSocket(this.address(this.hosts[this.hostIndex % this.hosts.length]!), {
      handshakeTimeout: 10_000,
    });
    this.socket = socket;
    this.lastSign = Date.now();
    socket.on('open', () => this.sync());
    socket.on('ping', () => (this.lastSign = Date.now()));
    socket.on('message', (raw) => {
      this.lastSign = Date.now();
      this.failures = 0;
      this.refused = false;
      this.receive(JSON.parse(raw.toString()) as StreamMessage);
    });
    socket.on('error', (error) => {
      if (/response: (403|451)/.test(error.message)) this.refused = true;
    });
    socket.on('close', () => {
      this.socket = null;
      this.subscribed.clear();
      this.forget(); // The hole must be filled from history.
      if (this.stopped || !this.wanted.size) return;
      this.hostIndex++;
      // A refused location will not change in seconds, so don't keep knocking.
      const delay = this.refused ? 5 * 60_000 : Math.min(30_000, 1000 * 2 ** this.failures++);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.sync();
      }, delay);
    });
  }

  protected receive({ data }: StreamMessage): void {
    if (data?.e !== 'kline' || !data.k || !this.wanted.has(data.s)) return;
    const k = data.k;
    const candle: Candle = { open: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c };
    const feed = this.feed(data.s);

    const done: Candle[] = [];
    if (feed.forming && feed.forming.open < candle.open) done.push(feed.forming);
    if (k.x) {
      done.push(candle);
      feed.forming = null;
    } else {
      feed.forming = candle;
    }
    if (done.length) this.deliver(data.s, done);
  }

  private feed(symbol: string): Feed {
    let feed = this.feeds.get(symbol);
    if (!feed) this.feeds.set(symbol, (feed = { recent: [], forming: null }));
    return feed;
  }

  protected deliver(symbol: string, done: Candle[]): void {
    const { recent } = this.feed(symbol);
    recent.push(...done);
    if (recent.length > KEEP) recent.splice(0, recent.length - KEEP);
    this.onCandle(symbol);
  }
}
