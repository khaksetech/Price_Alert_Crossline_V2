import {
  CandlestickSeries,
  createChart,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type Logical,
  type UTCTimestamp,
} from 'lightweight-charts';
import { BarBuilder, clock, sourceOf, untilClose } from '../bars';
import { loadRows, loadTick, openStream } from '../binance';
import { plainName, sideOf } from '../format';
import { isBox, type Line } from '../line';
import { serverTime } from '../server';
import { STEP, type Bar, type Drawing, type IntervalName } from '../types';
import { BigTradeLayer, TradeFeed, type BigTrade } from './bigTrades';
import { MinuteFeed, StrongMinuteLayer, type StrongMinute } from './strongMinutes';
import { barsOf, boxOf, CORNERS, distanceTo, distanceToBox, handlesOf, isInside, LineLayer, shapeOf, type Projection } from './lines';
import { buildProfile, ProfileFeed, type Profile } from './profile';

/** trend keeps going to the right. segment stops at its second point. range measures a price move, profile the volume at each price. */
export type Tool = 'cursor' | 'trend' | 'segment' | 'horizontal' | 'rect' | 'range' | 'profile';

export interface ChartColors {
  background: string;
  grid: string;
  text: string;
  up: string;
  down: string;
  volumeUp: string;
  volumeDown: string;
  profileBuy: string;
  profileSell: string;
  /** The dashed line at the current price. */
  price: string;
  cross: string;
  label: string;
  alert: string;
  onAlert: string;
  onLine: string;
  inks: Record<string, string>;
}

/** A circle holds one big trade, a diamond holds the strong minutes of one candle. */
export type Mark = { key: string; x: number; y: number } & ({ trade: BigTrade } | { minutes: StrongMinute[]; buy: boolean });

export interface ChartEvents {
  onDrawn(line: Line): void;
  onChanged(id: string, line: Line): void;
  onSelect(id: string | null): void;
  onBar(bar: Bar | null, digits: number): void;
  /** Open time of the newest bar, 0 when nothing is loaded. */
  onLatest(time: number): void;
  onState(state: 'loading' | 'ready' | 'error'): void;
  /** The mark under the pointer, and where it is. */
  onMark(mark: Mark | null): void;
  /** The numbers of a volume profile have loaded. */
  onProfiles(profiles: Record<string, Profile>): void;
}

/** Too thin to see. A price range may start and end on the same candle. */
const isFlat = (box: Line) => box.p1 === box.p2 || (box.kind === 'rect' && box.t1 === box.t2);

/** How many digits a price step has: 0.10 has one, 0.0005 has four. */
function decimals(tick: number): number {
  for (let d = 0; d < 12; d++) {
    const whole = tick * 10 ** d;
    if (Math.abs(whole - Math.round(whole)) < 1e-6) return d;
  }
  return 12;
}

/** part: the number of the handle that is held, or the whole line. */
type Grip = { id: string; start: Line; part: number | 'all'; x: number; y: number; moved: boolean };

/** Owns the chart: price data, drawing with mouse or finger, and moving lines. */
export class ChartController {
  private readonly chart: IChartApi;
  private readonly candles: ISeriesApi<'Candlestick'>;
  private readonly volume: ISeriesApi<'Histogram'>;
  private readonly layer: LineLayer;
  private readonly trades: BigTradeLayer;
  private readonly minutes: StrongMinuteLayer;
  private readonly profiles: ProfileFeed;
  private pointed: string | null = null;
  /** The chart was removed: nothing may draw on it anymore. */
  private gone = false;
  private readonly stopListening = new AbortController();
  private stopStream: () => void = () => {};
  private readonly ticker: ReturnType<typeof setInterval>;
  private bars: Bar[] = [];
  private interval: IntervalName = '1h';
  private tick = 0.01;
  private digits = 2;
  /** Raised on every coin or timeframe change, so late answers for the old one are ignored. */
  private load = 0;
  private loadingOlder = false;
  private noOlder = false;
  private tool: Tool = 'cursor';
  private magnet = false;
  private color = '#78b7ff';
  private anchor: { time: number; price: number; x: number; y: number } | null = null;
  private grip: Grip | null = null;
  private colors: ChartColors;

  constructor(
    private readonly box: HTMLElement,
    colors: ChartColors,
    private readonly events: ChartEvents,
  ) {
    this.colors = colors;
    this.chart = createChart(box, { autoSize: true, ...this.look() });
    this.candles = this.chart.addSeries(CandlestickSeries, {});
    this.volume = this.chart.addSeries(HistogramSeries, {
      priceScaleId: '',
      priceFormat: { type: 'volume' },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    this.volume.priceScale().applyOptions({ scaleMargins: { top: 0.86, bottom: 0 } });
    this.trades = new BigTradeLayer({
      // In the middle of the candle that was open at that moment.
      x: (time) => {
        const scale = this.scale();
        const index = this.indexOf(time);
        return scale && index !== null && index >= 0 ? scale[0] + Math.floor(index) * scale[1] : null;
      },
      y: (price) => this.candles.priceToCoordinate(price),
    });
    this.minutes = new StrongMinuteLayer({
      candle: (time) => {
        const scale = this.scale();
        const index = Math.floor(this.indexOf(time) ?? -1);
        const bar = this.bars[index];
        if (!scale || !bar) return null;
        const top = this.candles.priceToCoordinate(bar.high);
        const bottom = this.candles.priceToCoordinate(bar.low);
        return top === null || bottom === null ? null : { index, x: scale[0] + index * scale[1], top, bottom };
      },
    });
    this.candles.attachPrimitive(this.minutes);
    this.candles.attachPrimitive(this.trades);
    this.layer = new LineLayer(this.projection, { handle: '', alert: '', price: '', onAlert: '', onLine: '', up: '', down: '', profileBuy: '', profileSell: '', text: '', inks: {} });
    this.candles.attachPrimitive(this.layer);
    this.layer.countdown = () => {
      const last = this.bars.at(-1);
      return last ? { price: last.close, text: clock(untilClose(last.time, this.interval, serverTime())) } : null;
    };
    this.ticker = setInterval(() => this.layer.refresh(), 1000);
    this.profiles = new ProfileFeed(serverTime, () => {
      this.tellProfiles();
      this.layer.refresh();
    });
    this.setColors(colors);

    this.chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      this.point(null);
      if (range && range.from < 60) void this.loadOlder();
    });
    this.chart.subscribeCrosshairMove((param) => {
      const index = param.logical;
      const bar = param.point && index !== undefined ? this.bars[index] : undefined;
      this.events.onBar(bar ?? this.bars.at(-1) ?? null, this.digits);
    });
    this.listen();
  }

  destroy(): void {
    this.gone = true;
    this.load++;
    this.stopStream();
    this.trades.feed?.stop();
    this.minutes.feed?.stop();
    this.profiles.stop();
    clearInterval(this.ticker);
    this.stopListening.abort();
    this.chart.remove();
  }

  // ------------------------------------------------------------- appearance

  private look() {
    const c = this.colors;
    return {
      layout: {
        background: { color: c.background },
        textColor: c.text,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 11,
      },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: c.cross, labelBackgroundColor: c.label },
        horzLine: { color: c.cross, labelBackgroundColor: c.label },
      },
      rightPriceScale: { borderColor: c.grid, scaleMargins: { top: 0.1, bottom: 0.18 } },
      timeScale: { borderColor: c.grid, timeVisible: true, secondsVisible: false, rightOffset: 12 },
    };
  }

  setColors(colors: ChartColors): void {
    this.colors = colors;
    this.chart.applyOptions(this.look());
    this.candles.applyOptions({
      upColor: colors.up,
      downColor: colors.down,
      borderVisible: false,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
      priceLineColor: colors.price,
      priceLineStyle: LineStyle.Dashed,
    });
    this.layer.style = {
      handle: colors.background,
      alert: colors.alert,
      price: colors.price,
      onAlert: colors.onAlert,
      onLine: colors.onLine,
      up: colors.up,
      down: colors.down,
      profileBuy: colors.profileBuy,
      profileSell: colors.profileSell,
      text: colors.text,
      inks: colors.inks,
    };
    this.minutes.colors = this.trades.colors = { buy: colors.up, sell: colors.down };
    if (this.bars.length) this.volume.setData(this.bars.map((b) => this.volumePoint(b)));
    this.layer.refresh();
  }

  // ------------------------------------------------------------------- data

  async show(symbol: string, interval: IntervalName): Promise<void> {
    const load = ++this.load;
    this.stopStream();
    this.interval = interval;
    this.bars = [];
    this.noOlder = false;
    this.loadingOlder = false;
    this.cancelDraft();
    this.candles.setData([]);
    this.volume.setData([]);
    this.events.onBar(null, this.digits);
    this.events.onLatest(0);
    this.events.onState('loading');
    const builder = new BarBuilder(interval);
    try {
      const [bars, tick] = await Promise.all([this.newest(symbol, interval, builder), loadTick(symbol)]);
      if (load !== this.load) return;
      this.tick = tick;
      this.digits = decimals(tick);
      this.candles.applyOptions({ priceFormat: { type: 'price', precision: this.digits, minMove: tick } });
      this.replaceBars(bars);
      this.chart.priceScale('right').applyOptions({ autoScale: true });
      const visible = Math.max(40, Math.round(this.chart.timeScale().width() / 8));
      this.chart.timeScale().setVisibleLogicalRange({
        from: bars.length - visible,
        to: bars.length + 12,
      });
      this.events.onState('ready');
    } catch {
      if (load === this.load) this.events.onState('error');
      return;
    }

    let first = true;
    let heard = Date.now();
    const take = (row: Bar) => this.addBar(builder.add(row));
    const close = openStream(sideOf(symbol), [`${plainName(symbol).toLowerCase()}@kline_${sourceOf(interval)}`], {
      onOpen: async () => {
        if (first) return void (first = false);
        // Reconnected: fill in whatever was missed.
        const bars = await this.newest(symbol, interval, builder).catch(() => []);
        if (load !== this.load || !bars.length) return;
        this.replaceBars([...this.bars.filter((b) => b.time < bars[0].time), ...bars]);
      },
      onMessage: ({ e, k }) => {
        if (load !== this.load || e !== 'kline') return;
        heard = Date.now();
        take({ time: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
      },
    });
    // No live prices for a while: a quiet coin, or a network that blocks them. Ask for the newest bars.
    const backup = setInterval(async () => {
      if (document.hidden || Date.now() - heard < 12_000) return;
      const rows = await loadRows(symbol, sourceOf(interval), undefined, 3).catch(() => []);
      if (load === this.load) rows.forEach(take);
    }, 10_000);
    this.stopStream = () => {
      clearInterval(backup);
      close();
    };
  }

  private async newest(symbol: string, interval: IntervalName, builder: BarBuilder): Promise<Bar[]> {
    const source = sourceOf(interval);
    if (source === interval) return loadRows(symbol, interval);
    const rows = await loadRows(symbol, source, undefined, 1000);
    const older = rows.length ? await loadRows(symbol, source, rows[0].time) : [];
    return builder.build([...older, ...rows]);
  }

  private async loadOlder(): Promise<void> {
    if (this.loadingOlder || this.noOlder || !this.bars.length) return;
    this.loadingOlder = true;
    const load = this.load;
    const symbol = this.symbol;
    try {
      const { interval } = this;
      const rows = await loadRows(symbol, sourceOf(interval), this.bars[0].time);
      const older = new BarBuilder(interval).build(rows);
      if (load !== this.load) return;
      if (older.length) this.replaceBars([...older, ...this.bars]);
      else this.noOlder = true;
    } catch {
      // Scrolling again will try again.
    } finally {
      if (load === this.load) this.loadingOlder = false;
    }
  }

  private symbol = '';
  setSymbol(symbol: string, interval: IntervalName): void {
    this.symbol = symbol;
    void this.show(symbol, interval);
  }

  /** Days and weeks keep UTC dates, like the exchange. Shorter bars use the visitor's clock. */
  private stamp(time: number): UTCTimestamp {
    const shift = STEP[this.interval] >= STEP['1d'] ? 0 : new Date().getTimezoneOffset() * 60;
    return (time / 1000 - shift) as UTCTimestamp;
  }

  private volumePoint(bar: Bar) {
    const color = bar.close >= bar.open ? this.colors.volumeUp : this.colors.volumeDown;
    return { time: this.stamp(bar.time), value: bar.volume, color };
  }

  private replaceBars(bars: Bar[]): void {
    this.bars = bars;
    this.candles.setData(bars.map((b) => ({ ...b, time: this.stamp(b.time) })));
    this.volume.setData(bars.map((b) => this.volumePoint(b)));
    this.events.onBar(bars.at(-1) ?? null, this.digits);
    this.events.onLatest(bars.at(-1)?.time ?? 0);
  }

  private addBar(bar: Bar): void {
    const last = this.bars.at(-1);
    if (last && bar.time < last.time) return;
    if (last?.time === bar.time) this.bars[this.bars.length - 1] = bar;
    else this.bars.push(bar);
    this.candles.update({ ...bar, time: this.stamp(bar.time) });
    this.volume.update(this.volumePoint(bar));
    this.events.onLatest(bar.time);
    this.events.onBar(bar, this.digits);
  }

  // ----------------------------------------------------- pixels <-> time, price

  /** Bar position of a time. Works between bars, before the first and after the last. */
  private indexOf(time: number): number | null {
    const bars = this.bars;
    if (!bars.length) return null;
    const step = STEP[this.interval];
    const end = bars.length - 1;
    if (time <= bars[0].time) return (time - bars[0].time) / step;
    if (time >= bars[end].time) return end + (time - bars[end].time) / step;
    let low = 0;
    let high = end;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (bars[middle].time <= time) low = middle;
      else high = middle;
    }
    return low + (time - bars[low].time) / (bars[high].time - bars[low].time);
  }

  private timeOf(index: number): number | null {
    const bars = this.bars;
    if (!bars.length) return null;
    const step = STEP[this.interval];
    const end = bars.length - 1;
    if (index <= 0) return bars[0].time + index * step;
    if (index >= end) return bars[end].time + (index - end) * step;
    const low = Math.floor(index);
    return bars[low].time + (index - low) * (bars[low + 1].time - bars[low].time);
  }

  private scale(): [origin: number, spacing: number] | null {
    const time = this.chart.timeScale();
    const a = time.logicalToCoordinate(0 as Logical);
    const b = time.logicalToCoordinate(1 as Logical);
    return a === null || b === null || a === b ? null : [a, b - a];
  }

  private readonly projection: Projection = {
    x: (time) => {
      const scale = this.scale();
      const index = this.indexOf(time);
      return scale && index !== null ? scale[0] + index * scale[1] : null;
    },
    y: (price) => this.candles.priceToCoordinate(price),
    timeAt: (x) => {
      const scale = this.scale();
      return scale ? this.timeOf((x - scale[0]) / scale[1]) : null;
    },
    width: () => this.chart.timeScale().width(),
    format: (price) => price.toFixed(this.digits),
    bars: (a, b) => Math.round(Math.abs((this.indexOf(b) ?? 0) - (this.indexOf(a) ?? 0))),
    digits: () => this.digits,
    spacing: () => this.scale()?.[1] ?? 0,
    profile: (line) => this.profiles.get({ ...line, symbol: this.symbol }) ?? this.roughProfile(line.t1, line.t2),
  };

  /** From the candles on the chart: ready at once, for drawing and moving. */
  private roughProfile(t1: number, t2: number): Profile | null {
    const step = STEP[this.interval];
    const first = Math.max(0, Math.floor(this.indexOf(t1) ?? 0));
    const candles = this.bars.slice(first, Math.max(first, Math.ceil(this.indexOf(t2) ?? 0) + 1));
    // The chart does not know who bought. Half and half is never shown: a rough profile has one color.
    return buildProfile(candles.map((b) => ({ ...b, bought: b.volume / 2, total: b.volume * b.close })), step, t1, t2, true);
  }

  private tellProfiles(): void {
    const found: Record<string, Profile> = {};
    for (const d of this.layer.drawings) {
      const profile = d.kind === 'profile' && this.profiles.get(d);
      if (profile) found[d.id] = profile;
    }
    this.events.onProfiles(found);
  }

  /** Where one candle ends and the next one starts, nearest to a pixel. */
  private edgeAt(x: number): number | null {
    const scale = this.scale();
    return scale && this.timeOf(Math.round((x - scale[0]) / scale[1] + 0.5));
  }

  /** A profile with its prices. It must start before the newest candle ends, or there is nothing to count. */
  private withPrices(line: Line): Line | null {
    const profile = line.t1 < line.t2 ? this.roughProfile(line.t1, line.t2) : null;
    return profile && { ...line, p1: this.roundPrice(profile.low), p2: this.roundPrice(profile.high) };
  }

  private roundPrice(price: number): number {
    return Number((Math.max(1, Math.round(price / this.tick)) * this.tick).toFixed(this.digits));
  }

  /** The time and price under the pointer. Times stick to bars, like on other trading charts. */
  private pointAt(x: number, y: number): { time: number; price: number } | null {
    const scale = this.scale();
    const raw = this.candles.coordinateToPrice(y);
    if (!scale || raw === null) return null;
    const index = Math.round((x - scale[0]) / scale[1]);
    const time = this.timeOf(index);
    if (time === null) return null;
    let price: number = raw;
    const bar = this.bars[index];
    if (this.magnet && bar) {
      const levels = [bar.open, bar.high, bar.low, bar.close];
      const gap = (p: number) => Math.abs((this.candles.priceToCoordinate(p) ?? 1e9) - y);
      const nearest = levels.reduce((a, b) => (gap(b) < gap(a) ? b : a));
      if (gap(nearest) < 30) price = nearest;
    }
    return { time, price: this.roundPrice(price) };
  }

  // ---------------------------------------------------------------- drawing

  setTool(tool: Tool): void {
    this.tool = tool;
    this.cancelDraft();
    this.setCursor(tool === 'cursor' ? '' : 'crosshair');
  }

  setMagnet(on: boolean): void {
    this.magnet = on;
  }

  /** Follow the trades of a coin and mark the big ones. null: stop. */
  followTrades(symbol: string | null): void {
    if (this.gone) return;
    this.trades.feed?.stop();
    this.trades.feed = symbol ? new TradeFeed(symbol, () => this.trades.refresh()) : null;
    this.point(null);
    this.trades.refresh();
  }

  setTradeSize(size: number): void {
    if (!this.trades.feed) return;
    this.trades.feed.size = size;
    this.trades.refresh();
  }

  /** Mark the strongest minutes of the past 3 days. null: stop. */
  followMinutes(symbol: string | null): void {
    if (this.gone) return;
    this.minutes.feed?.stop();
    this.minutes.feed = symbol ? new MinuteFeed(symbol, serverTime, () => this.minutes.refresh()) : null;
    this.point(null);
    this.minutes.refresh();
  }

  private markAt(x: number, y: number, extra: number): Mark | null {
    const circle = this.trades.find(x, y, extra);
    if (circle) return { key: `${circle.trade.time}${circle.trade.buy}`, trade: circle.trade, x: circle.x, y: circle.y };
    return this.minutes.find(x, y, extra);
  }

  private point(mark: Mark | null): void {
    if ((mark?.key ?? null) === this.pointed) return;
    this.pointed = mark?.key ?? null;
    this.events.onMark(mark);
  }

  setColor(color: string): void {
    this.color = color;
  }

  setDrawings(drawings: Drawing[], selected: string | null, saving: string[]): void {
    this.layer.saving = saving;
    const held = this.grip?.moved ? this.layer.drawings.find((d) => d.id === this.grip!.id) : undefined;
    this.layer.drawings = held ? drawings.map((d) => (d.id === held.id ? held : d)) : drawings;
    this.layer.selected = selected;
    if (!this.gone) this.profiles.follow(drawings.filter((d) => d.kind === 'profile'));
    this.tellProfiles();
    this.layer.refresh();
  }

  private cancelDraft(): void {
    this.anchor = null;
    this.layer.draft = null;
    this.layer.refresh();
  }

  private setCursor(cursor: string): void {
    // The chart sets its own cursor on inner elements, so a class on the box is used to win.
    this.box.dataset.cursor = cursor;
  }

  private listen(): void {
    const { signal } = this.stopListening;
    const on = (type: string, handler: (event: any) => void, options = {}) =>
      this.box.addEventListener(type, handler, { signal, capture: true, ...options });

    on('pointerdown', (e: PointerEvent) => this.down(e));
    on('pointermove', (e: PointerEvent) => this.move(e));
    on('pointerleave', (e: PointerEvent) => {
      if (e.pointerType !== 'touch') this.point(null);
      if (this.grip || !this.layer.hovered) return;
      this.layer.hovered = null;
      this.layer.refresh();
    });
    // While we handle a press, keep the chart from scrolling under it.
    const block = (e: Event) => {
      if (!this.grip && this.tool === 'cursor') return;
      if (!this.inside(e)) return;
      e.stopPropagation();
      if (e.cancelable) e.preventDefault();
    };
    on('mousedown', block);
    on('touchstart', block, { passive: false });
    on('touchmove', block, { passive: false });
    window.addEventListener('pointerup', (e) => this.up(e), { signal });
    window.addEventListener('pointercancel', () => this.release(), { signal });
  }

  private position(e: PointerEvent): [number, number] {
    const rect = this.box.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  /** Is the event over the candles, and not over the price or time axis? */
  private inside(e: Event): boolean {
    const point = 'touches' in e ? (e as TouchEvent).touches[0] : (e as MouseEvent);
    if (!point) return true;
    const rect = this.box.getBoundingClientRect();
    const x = point.clientX - rect.left;
    const y = point.clientY - rect.top;
    return x < this.projection.width() && y < rect.height - this.chart.timeScale().height();
  }

  private find(x: number, y: number, reach: number): { drawing: Drawing; part: Grip['part'] } | null {
    const ordered = [...this.layer.drawings].sort(
      (a, b) => Number(b.id === this.layer.selected) - Number(a.id === this.layer.selected),
    );
    for (const drawing of ordered) {
      if (drawing.kind === 'trend' || isBox(drawing)) {
        const near = handlesOf(drawing, this.projection).findIndex(([hx, hy]) => Math.hypot(hx - x, hy - y) < reach + 4);
        if (near >= 0) return { drawing, part: near };
      }
      if (isBox(drawing)) {
        const box = boxOf(drawing, this.projection);
        if (box && distanceToBox(box, x, y) < reach) return { drawing, part: 'all' };
        continue;
      }
      const shape = shapeOf(drawing, this.projection);
      if (shape && distanceTo(shape, x, y) < reach) return { drawing, part: 'all' };
    }
    return null;
  }

  /** The smallest shape around a point. Its inside gives way to lines and marks. */
  private around(x: number, y: number): Drawing | null {
    let best: { drawing: Drawing; size: number } | null = null;
    for (const drawing of this.layer.drawings) {
      const whole = isBox(drawing) ? boxOf(drawing, this.projection) : null;
      // A profile can fill the whole chart, so only its bars count.
      const box = whole && drawing.kind === 'profile' ? barsOf(whole) : whole;
      if (!box || !isInside(box, x, y)) continue;
      const size = (box.right - box.left) * (box.bottom - box.top);
      if (!best || size < best.size) best = { drawing, size };
    }
    return best?.drawing ?? null;
  }

  private down(e: PointerEvent): void {
    if (e.button !== 0 || !e.isPrimary || !this.inside(e)) return;
    const [x, y] = this.position(e);
    if (this.tool !== 'cursor') {
      const point = this.pointAt(x, y);
      if (!point) return;
      if (this.tool === 'horizontal') {
        this.finish({ kind: 'horizontal', t1: 0, p1: point.price, t2: 0, p2: point.price, extend: true });
      } else if (this.anchor) {
        this.finishLine(point);
      } else {
        this.anchor = { ...point, x, y };
        this.preview(point);
      }
      return;
    }
    const found = this.find(x, y, e.pointerType === 'touch' ? 16 : 7);
    // A locked line can be selected, but dragging it scrolls the chart.
    if (found && !found.drawing.locked) {
      const { drawing, part } = found;
      this.grip = { id: drawing.id, start: { ...drawing }, part, x, y, moved: false };
    }
    const mark = found ? null : this.markAt(x, y, e.pointerType === 'touch' ? 10 : 2);
    const shape = found || mark ? null : this.around(x, y);
    // The first press inside a shape selects it and still scrolls the chart. After that, it moves the shape.
    if (shape && shape.id === this.layer.selected && !shape.locked) {
      this.grip = { id: shape.id, start: { ...shape }, part: 'all', x, y, moved: false };
    }
    this.point(mark);
    this.events.onSelect((found?.drawing ?? shape)?.id ?? null);
  }

  private move(e: PointerEvent): void {
    const [x, y] = this.position(e);
    if (this.grip) return this.drag(x, y);
    if (this.tool !== 'cursor') {
      const point = this.pointAt(x, y);
      if (point) this.preview(point);
      return;
    }
    if (e.pointerType === 'touch' || e.buttons) return;
    const found = this.inside(e) ? this.find(x, y, 7) : null;
    const mark = !found && this.inside(e) ? this.markAt(x, y, 2) : null;
    this.point(mark);
    const shape = !found && !mark && this.inside(e) ? this.around(x, y) : null;
    const holds = shape !== null && shape.id === this.layer.selected && !shape.locked;
    this.setCursor(!found ? (mark ? 'pointer' : holds ? 'move' : '') : found.drawing.locked ? 'pointer' : found.part === 'all' ? 'move' : 'grab');
    if ((found?.drawing.id ?? null) !== this.layer.hovered) {
      this.layer.hovered = found?.drawing.id ?? null;
      this.layer.refresh();
    }
  }

  private up(e: PointerEvent): void {
    if (this.anchor && this.tool !== 'horizontal') {
      // Press, drag and let go also draws a line, which is easier with a finger.
      const [x, y] = this.position(e);
      const point = this.pointAt(x, y);
      if (point && Math.hypot(x - this.anchor.x, y - this.anchor.y) > 12) this.finishLine(point);
    }
    this.release();
  }

  private release(): void {
    const grip = this.grip;
    this.grip = null;
    if (!grip?.moved) return;
    const line = this.layer.drawings.find((d) => d.id === grip.id);
    if (line) this.events.onChanged(grip.id, line);
  }

  private drag(x: number, y: number): void {
    const grip = this.grip!;
    if (!grip.moved && Math.hypot(x - grip.x, y - grip.y) < 4) return;
    const point = this.pointAt(x, y);
    const origin = this.pointAt(grip.x, grip.y);
    if (!point || !origin) return;
    grip.moved = true;
    let line: Line = { ...grip.start };
    if (line.kind === 'profile') {
      const edge = this.edgeAt(x);
      if (edge === null) return;
      const by = point.time - origin.time;
      if (grip.part !== 1) line.t1 = grip.part === 'all' ? line.t1 + by : edge;
      if (grip.part !== 0) line.t2 = grip.part === 'all' ? line.t2 + by : edge;
      const priced = this.withPrices(line);
      if (!priced) return;
      line = priced;
    } else if (line.kind !== 'trend' && !isBox(line)) {
      line.p1 = line.p2 = point.price;
    } else if (grip.part === 'all') {
      const dt = point.time - origin.time;
      const dp = (this.candles.coordinateToPrice(y) ?? 0) - (this.candles.coordinateToPrice(grip.y) ?? 0);
      line.t1 += dt;
      line.t2 += dt;
      line.p1 = this.roundPrice(line.p1 + dp);
      line.p2 = this.roundPrice(line.p2 + dp);
    } else {
      const [t, p] = CORNERS[grip.part];
      line[t] = point.time;
      line[p] = point.price;
      // Keep the first point of a trend line on the left, and never fold a shape flat.
      if (isBox(line) ? isFlat(line) : line.t1 >= line.t2) return;
    }
    if (line.t1 < 0 || line.t2 < 0) return;
    this.layer.drawings = this.layer.drawings.map((d) => (d.id === grip.id ? { ...d, ...line, id: d.id } : d));
    this.layer.refresh();
  }

  /** The line or shape from the first click to this point. */
  private lineTo(point: { time: number; price: number }): Line | null {
    const a = this.anchor!;
    if (this.tool === 'profile') {
      // Both candles are inside, also when it is the same one.
      const t1 = Math.min(a.time, point.time);
      const t2 = Math.max(a.time, point.time) + STEP[this.interval];
      return this.withPrices({ kind: 'profile', t1, p1: 0, t2, p2: 0, extend: false });
    }
    if (this.tool === 'rect' || this.tool === 'range') {
      const box: Line = { kind: this.tool, t1: a.time, p1: a.price, t2: point.time, p2: point.price, extend: false };
      return isFlat(box) ? null : box;
    }
    if (point.time === a.time) return null;
    const [l, r] = a.time < point.time ? [a, point] : [point, a];
    return { kind: 'trend', t1: l.time, p1: l.price, t2: r.time, p2: r.price, extend: this.tool !== 'segment' };
  }

  private preview(point: { time: number; price: number }): void {
    if (this.tool === 'horizontal') {
      const flat = { kind: 'horizontal' as const, t1: 0, p1: point.price, t2: 0, p2: point.price, extend: true };
      this.layer.draft = { ...flat, color: this.color };
    } else if (this.anchor) {
      const line = this.lineTo(point);
      this.layer.draft = line && { ...line, color: this.color };
    }
    this.layer.refresh();
  }

  private finishLine(point: { time: number; price: number }): void {
    const line = this.lineTo(point);
    if (line && line.t1 >= 0 && line.t2 >= 0) this.finish(line);
  }

  private finish(line: Line): void {
    this.cancelDraft();
    this.events.onDrawn(line);
  }

  // ------------------------------------------------------------- navigation

  /** Scroll so that a past moment, such as an alert hit, is in view. */
  goTo(time: number): void {
    const index = this.indexOf(time);
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (index === null || !range) return;
    if (index < 0 || (index > range.from && index < range.to)) return;
    const half = (range.to - range.from) / 2;
    this.chart.timeScale().setVisibleLogicalRange({ from: index - half, to: index + half });
  }
}
