import type { Db } from './db.js';
import { activeSpan, type Line } from './line.js';
import { FuturesHistory, FuturesStream, isFutures } from './futures.js';
import { History, UnknownSymbol, type Market } from './market.js';
import { firstHit, hitIn, type Candle, type Hit } from './scan.js';
import { Stream } from './stream.js';
import type { Telegram } from './telegram.js';
import { alertMessage } from './message.js';

export interface ActiveAlert {
  id: string; // same as the drawing's id
  userId: string;
  symbol: string;
  line: Line;
  /** Changes every time the alert is set again, so an old check can't fire a new alert. */
  version: string;
  /** Every price before this moment has been compared with the line. */
  checkedUntil: number;
  /** Live prices were compared up to here, even if a period before them is still unread. */
  liveUntil: number;
  /** Last live price that was compared. It joins the two sides of a short break. */
  lastPrice: number | null;
  /** A live hit that waits a moment, in case the unread period holds an earlier one. */
  liveHit: Hit | null;
  busy: boolean;
  retryAt: number;
}

/** What a caller gives us. The rest is kept by the engine. */
type NewAlert = Pick<ActiveAlert, 'id' | 'userId' | 'symbol' | 'line' | 'version' | 'checkedUntil'>;

/** ok: up to date. gap: live prices are watched, a past period is not read yet. blind: no prices at all. */
export type PriceState = 'ok' | 'gap' | 'blind';

export type Side = 'spot' | 'futures';
export const sideOf = (symbol: string): Side => (isFutures(symbol) ? 'futures' : 'spot');

const SECOND = 1000;
/** Leave the newest seconds to the live feed; the exchange may still be writing them. */
const SETTLE = 3 * SECOND;
const SWEEP_EVERY = 15 * SECOND;
const QUIET = 20 * SECOND;
const SAVE_EVERY = 30 * 60 * SECOND;
/** How long a live hit waits for the unread period before it is reported anyway. */
const HIT_PATIENCE = 4 * SECOND;
const STALE = 60 * SECOND;
/** With live prices only: a break up to this long still counts as watched. */
const SHORT_BREAK = 60 * SECOND;

/**
 * Watches every active alert.
 *
 *  - Awake: one-second candles arrive live and are compared with each line.
 *  - After any gap (Render slept, restarted, lost its connection): the missed
 *    period is read from the exchange's price history and checked the same way.
 *
 *  - If the exchange refuses the history (shared addresses run into limits), live
 *    prices are still compared, so a hit happening now is never held back.
 *
 * `checkedUntil` is the only thing needed to resume. An alert that is still
 * active has not been hit before it, so checking a period twice does no harm.
 */
export class Engine {
  private readonly alerts = new Map<string, ActiveAlert>();
  private readonly bySymbol = new Map<string, Set<ActiveAlert>>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly revisions = new Map<string, number>();
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly startedAt = Date.now();
  private readonly streams: Record<Side, Stream>;
  private outboxWaiting = true;
  private sending: Promise<void> | null = null;
  private sendAgain = false;
  ready = false;
  /** Settles when the first check after waking up is finished. */
  readonly awake: Promise<void>;
  private markAwake!: () => void;

  constructor(
    private readonly db: Db,
    private readonly markets: Record<Side, Market>,
    private readonly telegram: Telegram,
    streamHosts: Record<Side, string[]>,
    /** false: live prices only. Missed periods are skipped and nothing is asked from price history. */
    private readonly oldPrices = true,
  ) {
    this.awake = new Promise((resolve) => (this.markAwake = resolve));
    const onCandle = (symbol: string) => this.onCandle(symbol);
    this.streams = {
      spot: new Stream(streamHosts.spot, onCandle),
      futures: new FuturesStream(streamHosts.futures, onCandle),
    };
  }

  async start(): Promise<void> {
    const rows = await this.db.query(
      `select a.drawing_id, a.user_id, a.version, a.checked_until,
              d.symbol, d.kind, d.t1, d.p1, d.t2, d.p2, d.extend, d.timeframe
         from alerts a join drawings d on d.id = a.drawing_id
        where a.status = 'active'`,
    );
    for (const r of rows) {
      if (this.alerts.has(r.drawing_id)) continue; // set again while we were loading
      this.add({
        id: r.drawing_id,
        userId: r.user_id,
        symbol: r.symbol,
        line: { kind: r.kind, t1: r.t1, p1: r.p1, t2: r.t2, p2: r.p2, extend: r.extend, timeframe: r.timeframe },
        version: r.version,
        checkedUntil: r.checked_until,
      });
    }
    const oldest = Math.min(...[...this.alerts.values()].map((a) => a.checkedUntil));
    if (rows.length) {
      const minutes = Math.round((Date.now() - oldest) / 60_000);
      console.log(`Loaded ${rows.length} active alert(s). ${this.oldPrices ? `Checking the last ${minutes} minute(s).` : 'Watching live prices only.'}`);
    }
    await this.catchUpAll();
    this.ready = true;
    this.markAwake();
    void this.deliver();
    if (rows.length) await this.save().catch(() => {});
    this.timers.push(
      setInterval(() => this.sweep(), SWEEP_EVERY),
      setInterval(() => void this.save().catch(() => {}), SAVE_EVERY),
    );
  }

  async stop(): Promise<void> {
    this.timers.forEach(clearInterval);
    this.streams.spot.stop();
    this.streams.futures.stop();
    await Promise.allSettled(this.running.values());
    await this.sending;
    await this.save();
  }

  /** Start watching a line. Replaces any earlier alert on the same line. */
  arm(alert: NewAlert): void {
    this.add(alert);
    void this.catchUp(alert.symbol);
  }

  disarm(id: string): void {
    const alert = this.alerts.get(id);
    if (!alert) return;
    this.alerts.delete(id);
    const group = this.bySymbol.get(alert.symbol);
    group?.delete(alert);
    if (!group?.size) this.bySymbol.delete(alert.symbol);
    this.follow(alert.symbol);
  }

  /** Can this person's lines be checked right now? */
  prices(userId: string): { state: PriceState; blind: Side[]; refused: boolean } {
    const now = Date.now();
    const blind = new Set<Side>();
    let gap = false;
    for (const alert of this.alerts.values()) {
      if (alert.userId !== userId) continue;
      const side = sideOf(alert.symbol);
      if (!this.oldPrices) {
        const stream = this.streams[side];
        if (stream.follows(alert.symbol) || (!stream.refused && alert.checkedUntil > now - STALE)) continue;
        if (!stream.refused && now - this.startedAt < STALE) gap = true;
        else blind.add(side);
        continue;
      }
      // Refused because of the server's location: no need to wait a minute to be sure.
      const limit = now - (this.markets[side].refused ? 15 * SECOND : STALE);
      if (Math.max(alert.checkedUntil, alert.liveUntil) < limit) blind.add(side);
      else if (alert.checkedUntil < now - STALE || alert.retryAt > now) gap = true;
    }
    return {
      state: blind.size ? 'blind' : gap ? 'gap' : 'ok',
      blind: [...blind],
      refused: [...blind].some((side) => (this.oldPrices ? this.markets[side] : this.streams[side]).refused),
    };
  }

  get activeCount(): number {
    return this.alerts.size;
  }

  /** Goes up whenever something changed for this user, so the app knows to reload. */
  revision(userId: string): number {
    return this.revisions.get(userId) ?? 0;
  }

  touch(userId: string): void {
    this.revisions.set(userId, this.revision(userId) + 1);
  }

  async catchUpAll(): Promise<void> {
    const queue = [...this.bySymbol.keys()];
    const worker = async () => {
      for (let symbol = queue.shift(); symbol; symbol = queue.shift()) await this.catchUp(symbol);
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  /** Tell the live feed of this coin's market which coins are needed now. */
  private follow(symbol: string): void {
    const side = sideOf(symbol);
    this.streams[side].setSymbols([...this.bySymbol.keys()].filter((s) => sideOf(s) === side));
  }

  private add(alert: NewAlert): void {
    this.disarm(alert.id);
    const full: ActiveAlert = { ...alert, liveUntil: 0, lastPrice: null, liveHit: null, busy: false, retryAt: 0 };
    this.alerts.set(full.id, full);
    let group = this.bySymbol.get(full.symbol);
    if (!group) this.bySymbol.set(full.symbol, (group = new Set()));
    group.add(full);
    this.follow(full.symbol);
  }

  // ---------------------------------------------------------------- live feed

  private onCandle(symbol: string): void {
    const recent = this.streams[sideOf(symbol)].recent(symbol);
    const coveredFrom = recent[0]?.open ?? Infinity;
    let gap = false;
    for (const alert of [...(this.bySymbol.get(symbol) ?? [])]) {
      if (alert.checkedUntil < coveredFrom && !this.oldPrices) {
        // Skip what was missed. Across a short break, the last price still tells if the line was passed.
        if (alert.checkedUntil < coveredFrom - SHORT_BREAK) alert.checkedUntil = coveredFrom;
        this.checkLive(alert, recent);
      } else if (alert.checkedUntil < coveredFrom) {
        gap = true;
        this.checkAhead(alert, recent, coveredFrom);
      } else if (!alert.busy) {
        this.checkLive(alert, recent);
      }
    }
    if (gap) void this.catchUp(symbol);
  }

  /**
   * There is an unread period before the live candles. Watch the live ones anyway.
   * A hit waits a few seconds, because reading the period may turn up an earlier one.
   */
  private checkAhead(alert: ActiveAlert, recent: readonly Candle[], coveredFrom: number): void {
    if (!alert.liveHit) {
      for (let i = 0; i < recent.length; i++) {
        const candle = recent[i]!;
        const end = candle.open + SECOND;
        const from = Math.max(alert.liveUntil, coveredFrom);
        if (end <= from) continue;
        alert.liveHit = hitIn(alert.line, candle, from, recent[i - 1]?.c ?? null);
        if (alert.liveHit) break;
        alert.liveUntil = end;
      }
    }
    if (alert.liveHit && Date.now() - alert.liveHit.time > HIT_PATIENCE + SECOND) {
      void this.fire(alert, alert.liveHit);
    }
  }

  private checkLive(alert: ActiveAlert, recent: readonly Candle[]): void {
    let first = recent.length;
    while (first > 0 && recent[first - 1]!.open + SECOND > alert.checkedUntil) first--;
    for (let i = first; i < recent.length; i++) {
      const candle = recent[i]!;
      const end = candle.open + SECOND;
      const hit = hitIn(alert.line, candle, alert.checkedUntil, recent[i - 1]?.c ?? alert.lastPrice);
      if (hit) {
        void this.fire(alert, hit);
        return;
      }
      alert.checkedUntil = alert.liveUntil = end;
      alert.lastPrice = candle.c;
    }
    alert.liveHit = null;
    this.expireIfOver(alert);
  }

  // ---------------------------------------------------------- filling the gaps

  /** Bring every alert on one coin up to date from price history. */
  private catchUp(symbol: string): Promise<void> {
    if (!this.oldPrices) return Promise.resolve();
    let run = this.running.get(symbol);
    if (!run) {
      run = this.doCatchUp(symbol).finally(() => this.running.delete(symbol));
      this.running.set(symbol, run);
    }
    return run;
  }

  private async doCatchUp(symbol: string): Promise<void> {
    // Alerts set while a round is running are picked up by the next one.
    for (;;) {
      const to = Math.floor((Date.now() - SETTLE) / SECOND) * SECOND;
      const behind = [...(this.bySymbol.get(symbol) ?? [])].filter(
        (a) => !a.busy && a.checkedUntil < to && a.retryAt <= Date.now(),
      );
      if (!behind.length) return;
      // One shared history per round. It ends at `to`, so its newest block can't go stale.
      const history = isFutures(symbol)
        ? new FuturesHistory(this.markets.futures, symbol)
        : new History(this.markets.spot, symbol);
      for (const alert of behind) {
        if (this.alerts.get(alert.id) === alert) await this.checkHistory(alert, to, history);
      }
    }
  }

  private async checkHistory(alert: ActiveAlert, to: number, history: History): Promise<void> {
    alert.busy = true;
    try {
      const hit = await firstHit(alert.line, alert.checkedUntil, to, history);
      if (this.alerts.get(alert.id) !== alert) return; // moved or removed meanwhile
      if (hit) {
        await this.fire(alert, hit);
      } else {
        alert.checkedUntil = Math.max(alert.checkedUntil, to);
        this.expireIfOver(alert);
      }
    } catch (error) {
      // Nothing is lost: checkedUntil has not moved, so this period is tried again.
      alert.retryAt = Date.now() + (error instanceof UnknownSymbol ? 3600 : this.markets[sideOf(alert.symbol)].refused ? 300 : 10) * SECOND;
      console.warn(`Could not check ${alert.symbol} yet:`, (error as Error).message);
    } finally {
      alert.busy = false;
    }
  }

  /** Quiet coins send no live candles, and a dead connection sends none at all. */
  private sweep(): void {
    const now = Date.now();
    for (const [symbol, group] of this.bySymbol) {
      if ([...group].some((a) => !a.busy && a.checkedUntil < now - QUIET && a.retryAt <= now)) {
        void this.catchUp(symbol);
      }
    }
    if (this.outboxWaiting) void this.deliver();
  }

  // ------------------------------------------------------------------ results

  private async fire(alert: ActiveAlert, hit: Hit): Promise<void> {
    if (this.alerts.get(alert.id) !== alert) return; // already reported, moved or removed
    this.disarm(alert.id);
    try {
      const saved = await this.db.tx(async (query) => {
        const updated = await query(
          `update alerts set status = 'triggered', hit_at = $1, checked_until = $1
            where drawing_id = $2 and version = $3 and status = 'active' returning note`,
          [hit.time, alert.id, alert.version],
        );
        if (!updated.length) return false; // the user changed it a moment ago
        await query(
          `insert into events (user_id, drawing_id, symbol, kind, note, line_price, hit_at, found_at, timeframe, telegram)
           select id, $2, $3, $4, $5, $6, $7, $8, $9,
                  case when telegram_chat is null then 'none' else 'pending' end
             from users where id = $1`,
          [
            alert.userId,
            alert.id,
            alert.symbol,
            alert.line.kind,
            updated[0]!.note,
            hit.linePrice,
            hit.time,
            Date.now(),
            alert.line.timeframe ?? null,
          ],
        );
        return true;
      });
      if (!saved) return;
      console.log(`${alert.symbol} hit a line (${alert.line.kind}) at ${new Date(hit.time).toISOString()}`);
      this.touch(alert.userId);
      this.outboxWaiting = true;
      void this.deliver();
    } catch (error) {
      console.error('Could not save a hit, trying again:', (error as Error).message);
      if (this.alerts.has(alert.id)) return; // set again by the user meanwhile
      this.add({ ...alert, checkedUntil: Math.min(alert.checkedUntil, hit.time) });
      this.alerts.get(alert.id)!.retryAt = Date.now() + 10 * SECOND;
    }
  }

  private expireIfOver(alert: ActiveAlert): void {
    if (activeSpan(alert.line)[1] >= alert.checkedUntil) return;
    this.disarm(alert.id);
    this.db
      .query(
        `update alerts set status = 'expired', checked_until = $1
          where drawing_id = $2 and version = $3 and status = 'active'`,
        [alert.checkedUntil, alert.id, alert.version],
      )
      .then(() => this.touch(alert.userId))
      .catch((error) => console.warn('Could not mark an ended line:', error.message));
  }

  /** Send waiting Telegram messages. They stay in the database until Telegram accepts them. */
  private deliver(): Promise<void> {
    if (this.sending) {
      this.sendAgain = true; // a new hit came in while older ones are being sent
      return this.sending;
    }
    this.sending = this.doDeliver()
      .catch((error) => console.warn('Telegram delivery will be tried again:', error.message))
      .finally(() => {
        this.sending = null;
        if (!this.sendAgain) return;
        this.sendAgain = false;
        void this.deliver();
      });
    return this.sending;
  }

  private async doDeliver(): Promise<void> {
    this.outboxWaiting = false;
    const rows = await this.db
      .query(
        `select e.*, u.telegram_chat, u.telegram_bot, u.time_zone from events e join users u on u.id = e.user_id
          where e.telegram = 'pending' order by e.id limit 50`,
      )
      .catch((error) => {
        this.outboxWaiting = true;
        throw error;
      });
    if (rows.length === 50) this.outboxWaiting = true;
    const waiting = new Set<string>();
    for (const event of rows) {
      if (waiting.has(event.user_id)) continue; // keep each person's messages in order
      const user = { id: event.user_id, chat: event.telegram_chat, bot: event.telegram_bot };
      const result = await this.telegram.send(user, alertMessage(event as any));
      if (result === 'pending') {
        waiting.add(event.user_id);
        this.outboxWaiting = true;
        continue;
      }
      if (result === 'failed') this.touch(event.user_id);
      await this.db.query('update events set telegram = $1 where id = $2', [result, event.id]);
    }
  }

  /**
   * Remember progress so the next wake-up has less to re-read. Rare on purpose:
   * a free database also sleeps, and constant small writes would use up its hours.
   */
  private async save(): Promise<void> {
    const list = [...this.alerts.values()];
    if (!list.length) return;
    await this.db.query(
      `update alerts a set checked_until = v.checked_until
         from (select unnest($1::text[]) as id, unnest($2::text[]) as version,
                      unnest($3::bigint[]) as checked_until) v
        where a.drawing_id = v.id and a.version = v.version and a.status = 'active'`,
      [list.map((a) => a.id), list.map((a) => a.version), list.map((a) => a.checkedUntil)],
    );
  }
}
