import type { ISeriesPrimitive, IPrimitivePaneView, ISeriesPrimitiveAxisView, Time } from 'lightweight-charts';
import { levelNow, priceAt, type Line } from '../line';
import type { Drawing } from '../types';

/** Turns times and prices into pixels. The chart controller provides it. */
export interface Projection {
  x(time: number): number | null;
  y(price: number): number | null;
  timeAt(x: number): number | null;
  width(): number;
  format(price: number): string;
}

export interface LineStyle {
  handle: string;
  alert: string;
  price: string;
  onAlert: string;
  /** Text on a price label that has the line's own color. */
  onLine: string;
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
  /** Locked lines have no drag handles. */
  locked = false;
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
    for (const drawing of this.drawings) this.drawLine(ctx, drawing, drawing);
    if (this.draft) this.drawLine(ctx, this.draft, null);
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
    if (strong && !(saved && this.locked)) this.drawHandles(ctx, line);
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

export function handlesOf(line: Line, at: Projection): [number, number][] {
  const points: [number | null, number | null][] =
    line.kind !== 'trend'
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
