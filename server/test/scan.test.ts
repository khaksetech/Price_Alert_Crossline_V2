import assert from 'node:assert/strict';
import test from 'node:test';
import type { Line } from '../src/line.js';
import { firstHit, LENGTH, plan, type Candle, type CandleSource } from '../src/scan.js';

const T0 = Date.UTC(2026, 0, 5, 10, 17, 23);

/** Candles built from a price-per-second function. Counts how many were read. */
function source(price: (t: number) => number): CandleSource & { read: number } {
  return {
    read: 0,
    async candles(interval, start, end) {
      const out: Candle[] = [];
      const len = LENGTH[interval];
      for (let open = Math.ceil(start / len) * len; open < end; open += len) {
        let h = -Infinity;
        let l = Infinity;
        for (let t = open; t < open + len; t += 1000) {
          const p = price(t);
          h = Math.max(h, p);
          l = Math.min(l, p);
        }
        out.push({ open, o: price(open), h, l, c: price(open + len - 1000) });
      }
      this.read += out.length;
      return out;
    },
  };
}

const flat = (p: number): Line => ({ kind: 'horizontal', t1: 0, p1: p, t2: 0, p2: p, extend: true });

/** The slow, obvious way, used to check the fast way. */
function bruteForce(line: Line, from: number, to: number, price: (t: number) => number): number | null {
  const at = (t: number) =>
    line.kind === 'horizontal' ? line.p1 : line.p1 + ((line.p2 - line.p1) * (t - line.t1)) / (line.t2 - line.t1);
  const born = line.kind === 'horizontal' ? -Infinity : line.t1;
  const dies = line.kind === 'horizontal' || line.extend ? Infinity : line.t2;
  let before = price(from - 1000);
  for (let t = from; t < to; t += 1000) {
    const p = price(t);
    const a = Math.max(t, born);
    const b = Math.min(t + 1000, dies);
    if (a <= b) {
      const lo = Math.min(before, p);
      const hi = Math.max(before, p);
      if (hi >= Math.min(at(a), at(b)) && lo <= Math.max(at(a), at(b))) return Math.max(t, born);
    }
    before = p;
  }
  return null;
}

test('plan covers the whole period with no gap and no overlap', () => {
  for (const length of [5_000, 70_000, 3_700_000, 86_400_000, 30 * 86_400_000 + 7_000]) {
    let at = T0;
    for (const s of plan(T0, T0 + length)) {
      assert.equal(s.start, at);
      assert.equal(s.start % LENGTH[s.interval], 0);
      at = s.end;
    }
    assert.equal(at, T0 + length);
  }
});

test('finds a one-second spike a week ago, to the exact second', async () => {
  const spike = T0 + 3 * 86_400_000 + 12_345_000;
  const src = source((t) => (t === spike ? 111 : 100));
  const hit = await firstHit(flat(110), T0, T0 + 7 * 86_400_000, src);
  assert.deepEqual(hit, { time: spike, linePrice: 110 });
  assert.ok(src.read < 1000, `read ${src.read} candles`);
});

test('ignores a price from just before the alert was set', async () => {
  const src = source((t) => (t === T0 - 2000 ? 111 : 100));
  assert.equal(await firstHit(flat(110), T0, T0 + 86_400_000, src), null);
});

test('catches a jump over the line between two candles', async () => {
  const jump = Math.ceil(T0 / 60_000) * 60_000 + 600_000;
  const src = source((t) => (t < jump ? 100 : 102));
  assert.equal((await firstHit(flat(101), T0, T0 + 3_600_000, src))?.time, jump);
});

test('a rising trend line reaches a price that never moves', async () => {
  const line: Line = { kind: 'trend', t1: T0, p1: 90, t2: T0 + 1000_000, p2: 95, extend: true };
  const hit = await firstHit(line, T0 + 1000_000, T0 + 86_400_000, source(() => 100));
  assert.ok(Math.abs(hit!.time - (T0 + 2000_000)) <= 1000);
});

test('a trend line that ends does not fire after its end', async () => {
  const line: Line = { kind: 'trend', t1: T0, p1: 90, t2: T0 + 1000_000, p2: 95, extend: false };
  assert.equal(await firstHit(line, T0, T0 + 86_400_000, source(() => 100)), null);
});

test('agrees with the slow way on 300 random markets', async () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  let hits = 0;
  for (let i = 0; i < 300; i++) {
    const [a, b, c] = [random() * 6, random() * 6, random() * 6];
    const price = (t: number) => {
      const s = (t - T0) / 1000;
      return 100 + 3 * Math.sin(s / 9000 + a) + Math.sin(s / 700 + b) + 0.3 * Math.sin(s / 11 + c);
    };
    const from = T0 + Math.floor(random() * 5000) * 1000;
    const to = from + Math.floor(random() * 80_000) * 1000;
    const line: Line =
      random() < 0.4
        ? flat(94 + random() * 12)
        : {
            kind: 'trend',
            t1: T0 + Math.floor(random() * 9e6),
            p1: 94 + random() * 12,
            t2: T0 + 1e7 + Math.floor(random() * 4e7),
            p2: 94 + random() * 12,
            extend: random() < 0.5,
          };
    const expected = bruteForce(line, from, to, price);
    const actual = (await firstHit(line, from, to, source(price)))?.time ?? null;
    assert.equal(actual, expected, `market ${i}`);
    if (expected) hits++;
  }
  assert.ok(hits > 50 && hits < 290, `${hits} hits`);
});
