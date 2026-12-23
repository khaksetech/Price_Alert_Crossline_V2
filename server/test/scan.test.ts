import assert from 'node:assert/strict';
import test from 'node:test';
import { nextClose, TIMEFRAMES, type Line, type Timeframe } from '../src/line.js';
import { firstHit, hitIn, LENGTH, plan, type Candle, type CandleSource } from '../src/scan.js';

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

const alertAt = (kind: 'above' | 'below', p: number): Line => ({ ...flat(p), kind });

test('above and below need the right direction', async () => {
  const at = (n: number) => T0 + n * 1000;
  // 100, up to 110 at second 5000, back to 100 at 9000, down to 90 at 12000, up to 100 at 15000
  const price = (t: number) => (t < at(5000) ? 100 : t < at(9000) ? 110 : t < at(12_000) ? 100 : t < at(15_000) ? 90 : 100);
  const find = async (line: Line, from: number) => {
    const hit = await firstHit(line, at(from), at(30_000), source(price));
    return hit && (hit.time - T0) / 1000;
  };
  assert.equal(await find(alertAt('above', 105), 0), 5000);
  assert.equal(await find(alertAt('below', 105), 0), 9000, 'passing upwards does not count');
  assert.equal(await find(alertAt('below', 95), 0), 12_000);
  assert.equal(await find(alertAt('above', 95), 0), 15_000, 'already above: waits until it comes back from under');
  assert.equal(await find(alertAt('above', 105), 6000), null, 'already above and never back');
  assert.equal(await find(alertAt('above', 110), 0), 5000, 'reaching the price exactly counts');
});

test('above and below agree with the slow way on 300 random markets', async () => {
  let seed = 11;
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
    const line = alertAt(random() < 0.5 ? 'above' : 'below', 94 + random() * 12);
    let expected: number | null = null;
    for (let t = from, before = price(from - 1000); t < to; t += 1000) {
      const p = price(t);
      if (line.kind === 'above' ? before < line.p1 && p >= line.p1 : before > line.p1 && p <= line.p1) {
        expected = t;
        break;
      }
      before = p;
    }
    assert.equal((await firstHit(line, from, to, source(price)))?.time ?? null, expected, `market ${i}`);
    if (expected) hits++;
  }
  assert.ok(hits > 50 && hits < 290, `${hits} hits`);
});

test('candle closes fall at the same times as on Binance', () => {
  const at = Date.UTC(2026, 11, 23, 4, 50, 10); // a Wednesday
  const next = (tf: Timeframe) => new Date(nextClose(tf, at)).toISOString();
  assert.equal(next('15m'), '2026-12-23T05:00:00.000Z');
  assert.equal(next('4h'), '2026-12-23T08:00:00.000Z');
  assert.equal(next('1d'), '2026-12-24T00:00:00.000Z');
  assert.equal(next('1w'), '2026-12-28T00:00:00.000Z', 'weeks close on Sunday night');
  assert.equal(nextClose('1m', Date.UTC(2026, 0, 1)), Date.UTC(2026, 0, 1, 0, 1), 'a close at this very moment is over');
});

test('close alerts agree with the slow way on 300 random markets', async () => {
  let seed = 5;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const names = Object.keys(TIMEFRAMES) as Timeframe[];
  let hits = 0;
  for (let i = 0; i < 300; i++) {
    const [a, b, c] = [random() * 6, random() * 6, random() * 6];
    const price = (t: number) => {
      const s = (t - T0) / 1000;
      return 100 + 3 * Math.sin(s / 9000 + a) + Math.sin(s / 700 + b) + 0.5 * Math.sin(s / 11 + c);
    };
    const timeframe = names[i % names.length]!;
    const from = T0 + Math.floor(random() * 5_000_000);
    const to = from + Math.floor(random() * 90_000_000);
    const line: Line = { ...alertAt(random() < 0.5 ? 'above' : 'below', 97 + random() * 6), timeframe };
    let expected: number | null = null;
    for (let t = nextClose(timeframe, from); t <= to; t = nextClose(timeframe, t)) {
      const close = price(t - 1000);
      if (line.kind === 'above' ? close > line.p1 : close < line.p1) {
        expected = t;
        break;
      }
    }
    assert.equal((await firstHit(line, from, to, source(price)))?.time ?? null, expected, `market ${i}, ${timeframe}`);

    // Live seconds, with some missing as on a quiet coin, find the same close.
    if (expected && expected - from < 4_000_000) {
      let live: number | null = null;
      let before: number | null = null;
      for (let open = Math.floor(from / 1000) * 1000, cursor = from; !live && open < expected + 5000; open += 1000) {
        const p = price(open);
        live = hitIn(line, { open, o: p, h: p, l: p, c: p }, cursor, before)?.time ?? null;
        cursor = open + 1000;
        before = p;
      }
      assert.equal(live, expected, `live ${i}`);
    }
    if (expected) hits++;
  }
  assert.ok(hits > 100 && hits < 290, `${hits} hits`);
});

test('a close in a quiet moment uses the last price', () => {
  const line: Line = { ...alertAt('above', 105), timeframe: '1m' };
  const minute = Date.UTC(2026, 0, 5, 10, 18);
  const candle = (open: number, p: number) => ({ open, o: p, h: p, l: p, c: p });
  assert.equal(hitIn(line, candle(minute + 4000, 100), minute - 3000, 106)?.time, minute);
  assert.equal(hitIn(line, candle(minute + 4000, 110), minute - 3000, 100), null, 'rose after the close');
});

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
