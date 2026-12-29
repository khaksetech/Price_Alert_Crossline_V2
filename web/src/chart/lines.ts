import type { ISeriesPrimitive, IPrimitivePaneView, ISeriesPrimitiveAxisView, Time } from 'lightweight-charts';
import { duration, rangeText } from '../format';
import { isBox, levelNow, priceAt, type Line } from '../line';
import type { Drawing } from '../types';
import type { Profile } from './profile';

/** Turns times and prices into pixels. The chart controller provides it. */
export interface Projection {
  x(time: number): number | null;
  y(price: number): number | null;
  timeAt(x: number): number | null;
  width(): number;
  format(price: number): string;
  /** How many candles lie between two moments. */
  bars(a: number, b: number): number;
  digits(): number;
  /** Pixels from one candle to the next. */
  spacing(): number;
  /** The volume at each price of a volume profile. */
  profile(line: Line): Profile | null;
}

export interface LineStyle {
  handle: string;
  alert: string;
  price: string;
  onAlert: string;
  /** Text on a price label that has the line's own color. */
  onLine: string;
  up: string;
  down: string;
  /** Bars of a volume profile. Not green and red, so they don't look like candles. */
  profileBuy: string;
  profileSell: string;
  /** Quiet text and thin borders. */
  text: string;
  /** Darker versions of line colors, for a light background. */
  inks: Record<string, string>;
}

/** Height of a label on the price axis with our font size. */
const LABEL_HEIGHT = 16;

export type Draft = Line & { color: string };

export interface Shape {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** A price range that is this narrow still needs room for its arrow. */
const MIN_RANGE = 28;

/** A volume profile goes from the left side of its first candle to the right side of its last one. */
function profileBox(line: Line, at: Projection): Box | null {
  const profile = at.profile(line);
  const x1 = at.x(line.t1);
  const x2 = at.x(line.t2);
  const top = at.y(profile?.high ?? line.p2);
  const bottom = at.y(profile?.low ?? line.p1);
  if (x1 === null || x2 === null || top === null || bottom === null) return null;
  const half = at.spacing() / 2;
  return { left: x1 - half, right: x2 - half, top, bottom };
}

/** The part of a volume profile that its bars may fill. */
export function barsOf(box: Box): Box {
  const width = box.right - box.left;
  return { ...box, right: box.left + Math.max(width * 0.4, Math.min(width, 90)) };
}

/** The pixels a shape covers. */
export function boxOf(line: Line, at: Projection): Box | null {
  if (line.kind === 'profile') return profileBox(line, at);
  const x1 = at.x(line.t1);
  const x2 = at.x(line.t2);
  const y1 = at.y(line.p1);
  const y2 = at.y(line.p2);
  if (x1 === null || x2 === null || y1 === null || y2 === null) return null;
  const extra = line.kind === 'range' ? Math.max(0, MIN_RANGE - Math.abs(x2 - x1)) / 2 : 0;
  return { left: Math.min(x1, x2) - extra, right: Math.max(x1, x2) + extra, top: Math.min(y1, y2), bottom: Math.max(y1, y2) };
}

export const isInside = (b: Box, x: number, y: number) => x > b.left && x < b.right && y > b.top && y < b.bottom;

/** Distance to the nearest side of a box. */
export function distanceToBox(b: Box, x: number, y: number): number {
  const side = (x1: number, y1: number, x2: number, y2: number) => distanceTo({ x1, y1, x2, y2 }, x, y);
  return Math.min(
    side(b.left, b.top, b.right, b.top),
    side(b.left, b.bottom, b.right, b.bottom),
    side(b.left, b.top, b.left, b.bottom),
    side(b.right, b.top, b.right, b.bottom),
  );
}

/** Where a line runs across the visible chart, or null when it is out of view. */
export function shapeOf(line: Line, at: Projection): Shape | null {
  const width = at.width();
  if (line.kind !== 'trend') {
    const y = at.y(line.p1);
    return y === null ? null : { x1: 0, y1: y, x2: width, y2: y };
  }
  const left = at.timeAt(0);
  const right = at.timeAt(width);
  if (left === null || right === null) return null;
  const from = Math.max(line.t1, left);
  const to = line.extend ? Math.max(right, line.t1) : Math.min(line.t2, right);
  if (from > to || from > right) return null;
  const x1 = at.x(from);
  const x2 = at.x(to);
  const y1 = at.y(priceAt(line, from));
  const y2 = at.y(priceAt(line, to));
  if (x1 === null || x2 === null || y1 === null || y2 === null) return null;
  return { x1, y1, x2, y2 };
}

/** Draws every line on the chart, plus price labels on the axis. */
export class LineLayer implements ISeriesPrimitive<Time> {
  drawings: Drawing[] = [];
  draft: Draft | null = null;
  selected: string | null = null;
  hovered: string | null = null;
  /** Lines the server has not confirmed yet. Their bell is empty. */
  saving: string[] = [];
  /** Time left in the current candle, shown under the price label. */
  countdown: () => { price: number; text: string } | null = () => null;
  private requestUpdate: () => void = () => {};
  private labels: ISeriesPrimitiveAxisView[] = [];
  private readonly views: IPrimitivePaneView[];

  constructor(
    private readonly at: Projection,
    public style: LineStyle,
  ) {
    this.views = [
      {
        // Behind the candles.
        zOrder: () => 'bottom',
        renderer: () => ({
          draw: (target) => target.useMediaCoordinateSpace(({ context }) => this.drawVolumes(context)),
        }),
      },
      {
        zOrder: () => 'top',
        renderer: () => ({
          draw: (target) => target.useMediaCoordinateSpace(({ context }) => this.draw(context)),
        }),
      },
    ];
  }

  attached({ requestUpdate }: { requestUpdate: () => void }): void {
    this.requestUpdate = requestUpdate;
  }

  refresh(): void {
    this.requestUpdate();
  }

  updateAllViews(): void {
    const label = (line: Draft): ISeriesPrimitiveAxisView => {
      const value = levelNow(line);
      return {
        coordinate: () => this.at.y(value) ?? -100,
        text: () => this.at.format(value),
        textColor: () => this.style.onLine,
        backColor: () => this.style.inks[line.color] ?? line.color,
      };
    };
    this.labels = this.drawings
      .filter((d) => !isBox(d))
      .filter((d) => d.kind !== 'trend' || d.id === this.selected || d.alert?.status === 'active')
      .filter((d) => levelNow(d) > 0)
      .map((d) => label(d));
    if (this.draft?.kind === 'horizontal') this.labels.push(label(this.draft));
    const left = this.countdown();
    if (left) {
      this.labels.push({
        coordinate: () => (this.at.y(left.price) ?? -100) + LABEL_HEIGHT,
        text: () => left.text,
        textColor: () => this.style.onAlert,
        backColor: () => this.style.price,
      });
    }
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.labels;
  }

  private draw(ctx: CanvasRenderingContext2D): void {
    // Shapes first, so that lines stay visible on top of them.
    const shapes = this.drawings.filter(isBox);
    // The selected shape is above the others.
    shapes.sort((a, b) => Number(a.id === this.selected) - Number(b.id === this.selected));
    for (const d of shapes) this.drawBox(ctx, d, d);
    for (const d of this.drawings) if (!isBox(d)) this.drawLine(ctx, d, d);
    if (!this.draft) return;
    if (isBox(this.draft)) this.drawBox(ctx, this.draft, null);
    else this.drawLine(ctx, this.draft, null);
  }

  /** The bars of every volume profile: bought first, then sold. Outside the value area they are pale. */
  private drawVolumes(ctx: CanvasRenderingContext2D): void {
    for (const line of this.draft ? [...this.drawings, this.draft] : this.drawings) {
      if (line.kind !== 'profile') continue;
      const profile = this.at.profile(line);
      const box = boxOf(line, this.at);
      if (!profile || !box || box.right < 0 || box.left > this.at.width()) continue;
      const { rows, most, area, low, high, rough } = profile;
      const bars = barsOf(box);
      ctx.save();
      ctx.fillStyle = this.style.text;
      ctx.globalAlpha = 0.07;
      ctx.fillRect(box.left, box.top, box.right - box.left, box.bottom - box.top);
      rows.forEach(({ bought, sold }, i) => {
        const top = this.at.y(low + ((high - low) * (i + 1)) / rows.length);
        const bottom = this.at.y(low + ((high - low) * i) / rows.length);
        if (top === null || bottom === null) return;
        const height = Math.max(1, bottom - top - (bottom - top > 4 ? 1 : 0));
        const scale = (bars.right - bars.left) / most;
        ctx.globalAlpha = i >= area[0] && i <= area[1] ? 0.62 : 0.28;
        ctx.fillStyle = rough ? this.style.text : this.style.profileBuy;
        ctx.fillRect(bars.left, top, bought * scale, height);
        ctx.fillStyle = rough ? this.style.text : this.style.profileSell;
        ctx.fillRect(bars.left + bought * scale, top, sold * scale, height);
      });
      ctx.restore();
    }
  }

  /** The most traded price, the value area and the two sides that can be moved. */
  private drawProfile(ctx: CanvasRenderingContext2D, line: Draft, saved: Drawing | null): void {
    const box = boxOf(line, this.at);
    if (!box || box.right < 0 || box.left > this.at.width()) return;
    const profile = this.at.profile(line);
    const strong = !saved || saved.id === this.selected || saved.id === this.hovered;
    ctx.save();
    ctx.strokeStyle = this.style.text;
    ctx.globalAlpha = strong ? 1 : 0.4;
    ctx.lineWidth = strong ? 1.5 : 1;
    ctx.beginPath();
    for (const x of [box.left, box.right]) {
      ctx.moveTo(x, box.top);
      ctx.lineTo(x, box.bottom);
    }
    ctx.stroke();
    if (profile) {
      ctx.globalAlpha = 1;
      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.textBaseline = 'middle';
      const levels = [
        { name: 'POC', price: profile.poc, main: true },
        { name: 'VAH', price: profile.vah, main: false },
        { name: 'VAL', price: profile.val, main: false },
      ];
      const used: number[] = [];
      for (const { name, price, main } of levels) {
        const y = this.at.y(price);
        if (y === null) continue;
        ctx.strokeStyle = ctx.fillStyle = main ? this.style.price : this.style.text;
        ctx.lineWidth = main ? 2 : 1.2;
        ctx.setLineDash(main ? [] : [4, 4]);
        ctx.beginPath();
        ctx.moveTo(box.left, y);
        ctx.lineTo(box.right, y);
        ctx.stroke();
        ctx.setLineDash([]);
        // No room for two texts on top of each other.
        if (used.some((u) => Math.abs(u - y) < 14)) continue;
        used.push(y);
        const text = `${name} ${this.at.format(price)}`;
        const width = ctx.measureText(text).width;
        // Beside the profile, or inside it and above the line when the chart ends there.
        const beside = box.right + 6 + width < this.at.width();
        const x = Math.max(4, beside ? box.right + 6 : Math.min(box.right, this.at.width()) - width - 10);
        const textY = beside ? y : y - 8;
        ctx.strokeStyle = this.style.handle;
        ctx.lineWidth = 4;
        ctx.lineJoin = 'round';
        ctx.strokeText(text, x, textY);
        ctx.fillText(text, x, textY);
      }
    }
    ctx.strokeStyle = this.style.price;
    if (strong && !saved?.locked) this.drawHandles(ctx, line);
    ctx.restore();
  }

  private drawBox(ctx: CanvasRenderingContext2D, line: Draft, saved: Drawing | null): void {
    if (line.kind === 'profile') return this.drawProfile(ctx, line, saved);
    const box = boxOf(line, this.at);
    if (!box || box.right < 0 || box.left > this.at.width()) return;
    const strong = !saved || saved.id === this.selected || saved.id === this.hovered;
    const measure = line.kind === 'range';
    const rises = line.p2 >= line.p1;
    const width = box.right - box.left;
    const height = box.bottom - box.top;
    ctx.save();
    ctx.fillStyle = ctx.strokeStyle = measure ? (rises ? this.style.up : this.style.down) : (this.style.inks[line.color] ?? line.color);
    ctx.globalAlpha = 0.14;
    ctx.fillRect(box.left, box.top, width, height);
    ctx.globalAlpha = 1;
    ctx.lineWidth = strong ? 2 : 1.4;
    if (measure) {
      const middle = (box.left + box.right) / 2;
      const [from, to] = rises ? [box.bottom, box.top] : [box.top, box.bottom];
      const tip = Math.min(7, height / 2) * (rises ? 1 : -1);
      ctx.beginPath();
      ctx.moveTo(box.left, box.top);
      ctx.lineTo(box.right, box.top);
      ctx.moveTo(box.left, box.bottom);
      ctx.lineTo(box.right, box.bottom);
      ctx.moveTo(middle, from);
      ctx.lineTo(middle, to);
      ctx.moveTo(middle - 5, to + tip);
      ctx.lineTo(middle, to);
      ctx.lineTo(middle + 5, to + tip);
      ctx.stroke();
      this.drawMeasure(ctx, line, box, rises);
    } else {
      ctx.strokeRect(box.left, box.top, width, height);
    }
    if (strong && !saved?.locked) this.drawHandles(ctx, line);
    ctx.restore();
  }

  /** How far price moved, how many candles and how long: beside the end of the arrow. */
  private drawMeasure(ctx: CanvasRenderingContext2D, line: Line, box: Box, above: boolean): void {
    const bars = this.at.bars(line.t1, line.t2);
    const rows = [rangeText(line, this.at.digits())];
    if (bars) rows.push(`${bars} ${bars === 1 ? 'candle' : 'candles'}, ${duration(Math.abs(line.t2 - line.t1))}`);
    ctx.save();
    ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    const width = Math.max(...rows.map((r) => ctx.measureText(r).width)) + 18;
    const height = rows.length * 16 + 9;
    const middle = (box.left + box.right) / 2;
    const x = Math.max(4, Math.min(this.at.width() - width - 4, middle - width / 2));
    // Outside the shape. When there is no room above the chart, inside it.
    const y = above ? (box.top - height - 9 < 2 ? Math.max(2, box.top + 9) : box.top - height - 9) : box.bottom + 9;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, 7);
    ctx.fill();
    ctx.fillStyle = this.style.onLine;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    rows.forEach((row, i) => ctx.fillText(row, x + width / 2, y + 13 + i * 16));
    ctx.restore();
  }

  private drawLine(ctx: CanvasRenderingContext2D, line: Draft, saved: Drawing | null): void {
    const shape = shapeOf(line, this.at);
    if (!shape) return;
    const selected = !saved || saved.id === this.selected;
    const strong = selected || saved.id === this.hovered;
    ctx.save();
    ctx.strokeStyle = this.style.inks[line.color] ?? line.color;
    ctx.lineWidth = strong ? 2.2 : 1.4;
    if (saved?.alert?.status === 'active') ctx.setLineDash([7, 4]); // dashed means: an alert is on
    if (saved?.alert && saved.alert.status !== 'active') ctx.globalAlpha = strong ? 1 : 0.65;
    ctx.beginPath();
    ctx.moveTo(shape.x1, shape.y1);
    ctx.lineTo(shape.x2, shape.y2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    if (saved?.alert?.status === 'triggered' && saved.alert.hitAt) this.drawHit(ctx, saved, saved.alert.hitAt);
    if (saved?.alert?.status === 'active') this.drawBell(ctx, shape, this.saving.includes(saved.id));
    if (strong && !saved?.locked) this.drawHandles(ctx, line);
    ctx.restore();
  }

  private drawHandles(ctx: CanvasRenderingContext2D, line: Draft): void {
    for (const [x, y] of handlesOf(line, this.at)) {
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = this.style.handle;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  /** The moment price met the line. */
  private drawHit(ctx: CanvasRenderingContext2D, line: Line, time: number): void {
    const x = this.at.x(time);
    const y = this.at.y(priceAt(line, time));
    if (x === null || y === null) return;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fillStyle = this.style.alert;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = this.style.onAlert;
    ctx.stroke();
    ctx.restore();
  }

  private drawBell(ctx: CanvasRenderingContext2D, s: Shape, saving: boolean): void {
    const x = Math.min(s.x2, this.at.width()) - 22;
    if (x < s.x1) return;
    const y = s.y1 + ((s.y2 - s.y1) * (x - s.x1)) / (s.x2 - s.x1 || 1);
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 10, 0, Math.PI * 2);
    ctx.fillStyle = saving ? this.style.handle : this.style.alert;
    ctx.fill();
    if (saving) {
      ctx.strokeStyle = this.style.alert;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.translate(x - 6, y - 6.5);
    ctx.scale(0.5, 0.5);
    ctx.fillStyle = saving ? this.style.alert : this.style.onAlert;
    ctx.fill(new Path2D(BELL));
    ctx.restore();
  }
}

const BELL = 
  'M12 1.5a2 2 0 0 0-2 2v.6A7 7 0 0 0 5 11v5l-2.5 3v1.5h19V19L19 16v-5a7 7 0 0 0-5-6.9v-.6a2 2 0 0 0-2-2ZM9 22a3 3 0 0 0 6 0Z';

/** Which time and which price of a line a handle moves. The same order as handlesOf(). */
export const CORNERS = [
  ['t1', 'p1'],
  ['t2', 'p2'],
  ['t1', 'p2'],
  ['t2', 'p1'],
] as const;

export function handlesOf(line: Line, at: Projection): [number, number][] {
  if (line.kind === 'profile') {
    const box = boxOf(line, at);
    if (!box) return [];
    const middle = (box.top + box.bottom) / 2;
    return [
      [box.left, middle],
      [box.right, middle],
    ];
  }
  const points: [number | null, number | null][] = isBox(line)
    ? CORNERS.map(([t, p]) => [at.x(line[t]), at.y(line[p])])
    : line.kind !== 'trend'
      ? [[at.width() / 2, at.y(line.p1)]]
      : [
          [at.x(line.t1), at.y(line.p1)],
          [at.x(line.t2), at.y(line.p2)],
        ];
  return points.filter((p): p is [number, number] => p[0] !== null && p[1] !== null);
}

export function distanceTo(s: Shape, x: number, y: number): number {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const k = Math.max(0, Math.min(1, ((x - s.x1) * dx + (y - s.y1) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - s.x1 - k * dx, y - s.y1 - k * dy);
}
