/** Runs the real server as its own process, kills it, and starts it again. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { openDb } from '../src/db.js';
import { FakeExchange } from './fake-exchange.js';

const PORT = 4391;
const API = `http://127.0.0.1:${PORT}`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowSecond = () => Math.floor(Date.now() / 1000);

const exchange = new FakeExchange(() => 100);
const messages: { chat_id: string; text: string; token: string }[] = [];
const OWN = `42424242:${'a'.repeat(35)}`;
let ownWorks = true;
let telegramDown = false;
let updates: object[] = [];
const telegram = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    const reply = (result: unknown) => res.end(JSON.stringify({ ok: true, result }));
    const token = req.url!.match(/^\/bot([^/]+)\//)![1]!;
    const refuse = (code: number, description: string) =>
      void res.writeHead(code).end(JSON.stringify({ ok: false, description }));
    if (telegramDown) return void res.writeHead(502).end('{"ok":false}');
    if (token !== 'x' && (token !== OWN || !ownWorks)) return refuse(401, 'Unauthorized');
    if (req.url!.endsWith('/getMe')) return reply({ username: token === OWN ? 'own_bot' : 'test_bot' });
    if (body.chat_id === '99999') return refuse(400, 'Bad Request: chat not found');
    if (req.url!.endsWith('/getUpdates')) return reply(body.offset ? [] : updates);
    messages.push({ ...body, token });
    reply({ chat: { id: Number(body.chat_id), type: 'private', first_name: 'Sok' } });
  });
});

let env: NodeJS.ProcessEnv;
let folder: string;
let server: ChildProcess | null = null;
let token = '';

async function wake(): Promise<void> {
  server = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), join(import.meta.dirname, '../src/index.ts')], {
    env,
    cwd: folder,
    stdio: process.env.SHOW ? 'inherit' : 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${API}/health`).then((r) => r.ok, () => false)) return;
    await wait(100);
  }
  throw new Error('The server did not start');
}

async function kill(signal: NodeJS.Signals): Promise<void> {
  const gone = new Promise((resolve) => server!.once('exit', resolve));
  server!.kill(signal);
  await gone;
  await rm(join(folder, 'data', 'postmaster.pid'), { force: true });
}

async function api(method: string, path: string, body?: object): Promise<any> {
  const res = await fetch(API + path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}

async function until<T>(what: string, check: () => Promise<T | false | undefined>, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await wait(150)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Timed out: ${what}`);
}

const eventFor = (id: string) => async () =>
  (await api('GET', '/api/everything')).events.find((e: any) => e.drawingId === id);

async function draw(line: object, withAlert = true): Promise<string> {
  const id = randomUUID();
  const base = { symbol: 'BTCUSDT', kind: 'horizontal', t1: 0, p1: 1, t2: 0, p2: 1, extend: true, color: '#3366cc' };
  await api('PUT', `/api/drawings/${id}`, { ...base, ...line });
  if (withAlert) await api('POST', `/api/drawings/${id}/alert`, { note: 'take profit' });
  return id;
}

before(async () => {
  const at = await exchange.listen();
  await new Promise<void>((r) => telegram.listen(0, '127.0.0.1', r));
  folder = await mkdtemp(join(tmpdir(), 'crossline-'));
  env = {
    ...process.env,
    NODE_OPTIONS: '',
    PORT: String(PORT),
    BINANCE_REST: at.rest,
    BINANCE_STREAM: at.stream,
    BINANCE_FUTURES_REST: at.rest,
    BINANCE_FUTURES_STREAM: at.stream,
    TELEGRAM_BOT_TOKEN: 'x',
    OLD_PRICES: 'on',
    TELEGRAM_API: `http://127.0.0.1:${(telegram.address() as AddressInfo).port}`,
  };
  delete env.DATABASE_URL;
  await wake();
  token = (await api('POST', '/api/signup', { username: 'Dara', password: 'long enough', timeZone: 'Asia/Phnom_Penh' })).token;
});

after(async () => {
  server?.kill('SIGKILL');
  telegram.close();
  await exchange.close();
  await rm(folder, { recursive: true, force: true });
});

test('connects Telegram through the bot link', async () => {
  const { url } = await api('POST', '/api/telegram/link');
  updates = [{ update_id: 5, message: { text: `/start ${url.split('=')[1]}`, chat: { id: 77, type: 'private' } } }];
  assert.equal((await api('POST', '/api/telegram/check')).connected, true);
  updates = [];
});

test('awake: a touch is reported within seconds', async () => {
  const id = await draw({ p1: 110, p2: 110 });
  await wait(4500);
  assert.equal(await eventFor(id)(), undefined);
  const spike = nowSecond() + 1;
  exchange.price = (s) => (s === spike ? 111 : 100);
  const event = await until('live hit', eventFor(id));
  assert.equal(event.hitAt, spike * 1000);
  assert.ok(event.foundAt - event.hitAt < 6000, `took ${event.foundAt - event.hitAt} ms`);
});

test('asleep: price touches both kinds of line and comes back, found on waking', async () => {
  exchange.price = () => 100;
  const now = Date.now();
  const flat = await draw({ p1: 120, p2: 120 });
  const far = await draw({ p1: 500, p2: 500 });
  const silent = await draw({ p1: 120, p2: 120 }, false);
  // Falling line: 90 at the start, 80 a hundred seconds later.
  const trend = await draw({ kind: 'trend', t1: now, p1: 90, t2: now + 100_000, p2: 80 });
  await wait(1500);
  await kill('SIGKILL'); // no chance to save anything
  messages.length = 0;

  const up = nowSecond() + 1;
  const dip = nowSecond() + 3;
  exchange.price = (s) => (s === up ? 121 : s === dip ? 70 : 100);
  await wait(6500); // the price is back at 100 long before the server returns

  await wake();
  const a = await until('missed horizontal hit', eventFor(flat));
  const b = await until('missed trend hit', eventFor(trend));
  assert.equal(a.hitAt, up * 1000);
  assert.equal(a.price, 120);
  assert.equal(a.note, 'take profit');
  assert.equal(b.hitAt, dip * 1000);
  assert.ok(b.price < 90 && b.price > 88, String(b.price));

  const { drawings, events } = await api('GET', '/api/everything');
  const status = (id: string) => drawings.find((d: any) => d.id === id).alert?.status;
  assert.deepEqual([flat, trend, far, silent].map(status), ['triggered', 'triggered', 'active', undefined]);
  assert.equal(events.filter((e: any) => e.drawingId === silent).length, 0);
  await until('Telegram messages', async () => messages.length === 2);
  assert.match(messages[0]!.text, /BTCUSDT hit your horizontal line\nPrice: 120\.00/);

  // Give it a moment to note that both were sent. Killed before that, it sends again:
  // a rare double message is better than a lost one.
  await wait(500);
  await kill('SIGKILL');
  await wake();
  await api('GET', '/wake');
  assert.equal((await api('GET', '/api/everything')).events.length, events.length, 'no hit is reported twice');
  assert.equal(messages.length, 2);
  await api('DELETE', `/api/drawings/${far}`);
});

test('a hit found while Telegram is down is sent after the next wake-up', async () => {
  exchange.price = () => 100;
  telegramDown = true;
  messages.length = 0;
  const id = await draw({ p1: 130, p2: 130 });
  await wait(4500);
  const spike = nowSecond() + 1;
  exchange.price = (s) => (s === spike ? 131 : 100);
  await until('hit', eventFor(id));
  await wait(500);
  await kill('SIGKILL');
  telegramDown = false;
  await wake();
  await until('late Telegram message', async () => messages.length === 1);
});

test('exchange unreachable for a while: the gap is filled afterwards', async () => {
  exchange.price = () => 100;
  const id = await draw({ p1: 140, p2: 140 });
  await wait(4500);
  exchange.down = true;
  exchange.dropConnections();
  const spike = nowSecond() + 1;
  exchange.price = (s) => (s === spike ? 141 : 100);
  await wait(4000);
  exchange.down = false;
  assert.equal((await until('hit in the gap', eventFor(id), 40_000)).hitAt, spike * 1000);
});

test('Binance refuses price history after waking: live hits still arrive, missed ones follow later', async () => {
  exchange.price = () => 100;
  const missed = await draw({ p1: 170, p2: 170 });
  const live = await draw({ p1: 60, p2: 60 });
  await wait(1500);
  await kill('SIGKILL');
  const asleep = nowSecond() + 1;
  exchange.price = (s) => (s === asleep ? 171 : 100);
  await wait(3000);
  exchange.refuse = true;
  await wake();
  await wait(5000);
  const dip = nowSecond() + 1;
  exchange.price = (s) => (s === asleep ? 171 : s === dip ? 59 : 100);
  try {
    const event = await until('live hit while history is refused', eventFor(live), 12_000);
    assert.equal(event.hitAt, dip * 1000);
    assert.equal((await api('GET', '/api/poll')).prices, 'gap');
    assert.equal(await eventFor(missed)(), undefined);
  } finally {
    exchange.refuse = false;
  }
  assert.equal((await until('missed hit', eventFor(missed), 40_000)).hitAt, asleep * 1000);
  assert.equal((await api('GET', '/api/poll')).prices, 'ok');
});

const FUT = { symbol: 'BTCUSDT.P' };

test('futures: awake, asleep, and spot stays separate', async () => {
  exchange.price = () => 100;
  exchange.futuresPrice = () => 100;
  messages.length = 0;
  const live = await draw({ ...FUT, p1: 210, p2: 210 });
  const spotTwin = await draw({ p1: 210, p2: 210 });
  await wait(6000);
  const spike = nowSecond() + 1;
  exchange.futuresPrice = (s) => (s === spike ? 211 : 100);
  const event = await until('live futures hit', eventFor(live));
  assert.ok(Math.abs(event.hitAt - spike * 1000) <= 1000, `${event.hitAt - spike * 1000}`);
  assert.ok(event.foundAt - event.hitAt < 7000, `took ${event.foundAt - event.hitAt} ms`);
  assert.equal(await eventFor(spotTwin)(), undefined, 'spot did not touch the line');
  await until('message', async () => messages.length === 1);
  assert.match(messages[0]!.text, /BTCUSDT Futures hit your horizontal line/);

  const missed = await draw({ ...FUT, p1: 220, p2: 220 });
  const now = Date.now();
  const sloped = await draw({ ...FUT, kind: 'trend', t1: now, p1: 90, t2: now + 100_000, p2: 80 });
  await wait(1500);
  await kill('SIGKILL');
  exchange.tradesPerSecond = 700; // busy: a minute no longer fits in one page of trades
  const up = nowSecond() + 1;
  const dip = nowSecond() + 3;
  exchange.futuresPrice = (s) => (s === up ? 221 : s === dip ? 70 : 100);
  await wait(6500);
  await wake();
  assert.equal((await until('missed futures hit', eventFor(missed))).hitAt, up * 1000);
  assert.equal((await until('missed futures trend hit', eventFor(sloped))).hitAt, dip * 1000);
  assert.equal(await eventFor(spotTwin)(), undefined);
  exchange.tradesPerSecond = 3;
  await api('DELETE', `/api/drawings/${spotTwin}`);
});

test('futures: a sloped line reaches a price that stands still because nobody trades', async () => {
  exchange.futuresPrice = () => 100;
  await draw({ ...FUT, p1: 999, p2: 999 }).then(async (id) => {
    await wait(5000); // live prices are flowing
    exchange.quiet = true;
    exchange.tradesPerSecond = 0;
    const now = Date.now();
    const line = await draw({ ...FUT, kind: 'trend', t1: now, p1: 90, t2: now + 10_000, p2: 100.5 });
    const event = await until('hit on a quiet market', eventFor(line), 25_000);
    assert.ok(Math.abs(event.hitAt - (now + 9_524)) <= 2000, `${event.hitAt - now}`);
    await api('DELETE', `/api/drawings/${id}`);
  });
  exchange.quiet = false;
  exchange.tradesPerSecond = 3;
});

test('close alerts wait for the candle to close', async () => {
  exchange.price = () => 100;
  exchange.futuresPrice = null; // same as spot
  messages.length = 0;
  await wait(1500);
  // Asleep or not does not matter here: a past period is read from history.
  const five = 300_000;
  const closed = Math.floor(Date.now() / five) * five - five; // a 5m close, 5 to 10 minutes ago
  const spike = closed / 1000 - 100;
  exchange.price = (s) => (s >= spike && s < spike + 20 ? 130 : s >= closed / 1000 - 1 && s < closed / 1000 + 30 ? 110 : 100);
  const at = closed - 200_000;
  const past = async (p: number, more = {}) => {
    const id = await draw({ kind: 'above', p1: p, p2: p, timeframe: '5m', at, ...more }, false);
    await api('POST', `/api/drawings/${id}/alert`, { note: '', at });
    return id;
  };
  const hit = await past(105);
  const onlySpike = await past(120);
  assert.equal((await until('5m close', eventFor(hit))).hitAt, closed);
  assert.equal((await eventFor(hit)()).timeframe, '5m');
  await until('message', async () => messages.length === 1);
  assert.match(messages[0]!.text, /BTCUSDT 5m candle closed above your price ⬆️\nPrice: 105\.00/);
  await wait(1500);
  assert.equal(await eventFor(onlySpike)(), undefined, 'a spike inside the candle does not count');
  await api('DELETE', `/api/drawings/${onlySpike}`);

  // Live
  exchange.price = () => 100;
  if (nowSecond() % 60 > 45) await wait(17_000);
  const close = (Math.floor(nowSecond() / 60) + 1) * 60;
  const set = (p: number, more = {}) => draw({ kind: 'above', p1: p, p2: p, timeframe: '1m', ...more });
  const [spot, futures, touched] = [await set(105), await set(105, { symbol: 'ETHUSDT.P' }), await set(115)];
  await wait(3500);
  const rise = nowSecond() + 1;
  exchange.price = (s) => (s < rise ? 100 : s < rise + 3 ? 120 : s < close + 2 ? 110 : 100);
  await wait(4500);
  assert.equal(await eventFor(spot)(), undefined, 'above the price, but the candle is still open');
  assert.equal((await until('1m close', eventFor(spot), 70_000)).hitAt, close * 1000);
  assert.equal((await until('1m futures close', eventFor(futures))).hitAt, close * 1000);
  await wait(1500);
  assert.equal(await eventFor(touched)(), undefined);
  await api('DELETE', `/api/drawings/${touched}`);
});

test('futures refused at this location: the app is told, and spot alerts still work', async () => {
  exchange.price = () => 100;
  exchange.futuresRefused = true;
  exchange.dropConnections();
  const fut = await draw({ ...FUT, p1: 230, p2: 230 });
  const spot = await draw({ p1: 230, p2: 230 });
  const told = await until('warning', async () => {
    const status = await api('GET', '/api/poll');
    return status.prices === 'blind' && status;
  }, 40_000);
  assert.deepEqual([told.blind, told.refused], [['futures'], true]);
  const spike = nowSecond() + 1;
  exchange.price = (s) => (s === spike ? 231 : 100);
  assert.equal((await until('spot hit', eventFor(spot))).hitAt, spike * 1000);
  exchange.futuresRefused = false;
  await api('DELETE', `/api/drawings/${fut}`);
  assert.equal((await api('GET', '/api/poll')).prices, 'ok');
  await wait(2500); // let the spike pass before the next test
});

test('price alerts: above and below, awake and asleep', async () => {
  exchange.price = () => 100;
  messages.length = 0;
  const set = (kind: string, p: number, more = {}) => draw({ kind, p1: p, p2: p, ...more });
  const above = await set('above', 105);
  const wrongWay = await set('below', 105); // price is already below, so it must first go above
  await wait(4500);
  const jump = nowSecond() + 1;
  exchange.price = (s) => (s < jump ? 100 : 110);
  assert.equal((await until('cross above', eventFor(above))).hitAt, jump * 1000);
  assert.equal((await eventFor(above)()).kind, 'above');
  await wait(2500);
  assert.equal(await eventFor(wrongWay)(), undefined, 'going up is not crossing below');
  await until('message', async () => messages.length === 1);
  assert.match(messages[0]!.text, /BTCUSDT crossed above your price ⬆️\nPrice: 105\.00/);

  const already = await set('above', 105); // already above it
  await kill('SIGKILL');
  const fall = nowSecond() + 2;
  exchange.price = (s) => (s < jump ? 100 : s < fall ? 110 : 100);
  await wait(5500);
  await wake();
  assert.equal((await until('cross below while asleep', eventFor(wrongWay))).hitAt, fall * 1000);
  assert.equal(await eventFor(already)(), undefined);
  await api('DELETE', `/api/drawings/${already}`);
  await wait(2000);
});

test('moving a line moves its alert, and old prices do not count', async () => {
  const spike = nowSecond() - 5;
  exchange.price = (s) => (s === spike ? 151 : 100);
  const id = await draw({ p1: 160, p2: 160 });
  await api('PUT', `/api/drawings/${id}`, {
    symbol: 'BTCUSDT', kind: 'horizontal', t1: 0, p1: 150, t2: 0, p2: 150, extend: true, color: '#3366cc',
  });
  await wait(5000);
  assert.equal(await eventFor(id)(), undefined);
  const next = nowSecond() + 1;
  exchange.price = (s) => (s === next ? 151 : 100);
  assert.equal((await until('hit', eventFor(id))).hitAt, next * 1000);
});

test('locking a line is saved and leaves its alert alone', async () => {
  exchange.price = () => 100;
  await wait(2500); // let the last test's price jump pass
  const line = { symbol: 'BTCUSDT', kind: 'horizontal', t1: 0, p1: 150, t2: 0, p2: 150, extend: true, color: '#3366cc' };
  const id = await draw(line);
  const find = async () => (await api('GET', '/api/everything')).drawings.find((d: any) => d.id === id);
  const before = await find();
  assert.equal(before.locked, false);
  await wait(1200);
  await api('PUT', `/api/drawings/${id}`, { ...line, locked: true });
  assert.deepEqual(await find(), { ...before, locked: true }, 'same alert, same start time');
  await api('PUT', `/api/drawings/${id}`, { ...line, color: '#112233' });
  assert.equal((await find()).locked, true, 'a change that says nothing about the lock keeps it');
  const next = nowSecond() + 1;
  exchange.price = (s) => (s === next ? 151 : 100);
  assert.equal((await until('hit', eventFor(id))).hitAt, next * 1000);
  await api('PUT', `/api/drawings/${id}`, { ...line, locked: false });
  assert.equal((await find()).locked, false);
});

test('the watchlist belongs to the account and two devices can change it together', async () => {
  const list = async () => (await api('GET', '/api/everything')).watchlist;
  const change = (body: object) => api('POST', '/api/watchlist', body);
  assert.equal(await list(), null);
  await change({ add: ['BTCUSDT', 'ETHUSDT'] });
  await Promise.all([change({ add: ['SOLUSDT'] }), change({ add: ['XRPUSDT.P'] }), change({ remove: ['ETHUSDT'] })]);
  assert.deepEqual((await list()).sort(), ['BTCUSDT', 'SOLUSDT', 'XRPUSDT.P']);
  await change({ add: ['BTCUSDT'] });
  assert.equal((await list()).length, 3, 'a coin is listed once');
  await change({ remove: ['BTCUSDT', 'SOLUSDT', 'XRPUSDT.P'] });
  assert.deepEqual(await list(), [], 'an empty list stays empty');
});

test('rectangles, price ranges and volume profiles are saved as drawn and have no alert', async () => {
  const at = Date.UTC(2026, 0, 5);
  for (const kind of ['rect', 'range', 'profile']) {
    // From right to left and down: the order says which way was measured.
    const shape = { symbol: 'BTCUSDT', kind, t1: at + 7_200_000, p1: 120, t2: at, p2: 90, extend: false, color: '#3366cc' };
    const id = randomUUID();
    await api('PUT', `/api/drawings/${id}`, shape);
    const saved = (await api('GET', '/api/everything')).drawings.find((d: any) => d.id === id);
    assert.deepEqual([saved.kind, saved.t1, saved.p1, saved.t2, saved.p2, saved.alert], [kind, shape.t1, 120, at, 90, null]);
    await assert.rejects(api('POST', `/api/drawings/${id}/alert`, { note: '' }), /have no alert/);
    await api('DELETE', `/api/drawings/${id}`);
  }
});

test('people cannot read or change each other’s lines', async () => {
  const id = await draw({ p1: 900, p2: 900 });
  const mine = token;
  token = (await api('POST', '/api/signup', { username: 'other', password: 'long enough' })).token;
  assert.equal((await api('GET', '/api/everything')).drawings.length, 0);
  await assert.rejects(api('POST', `/api/drawings/${id}/alert`, {}), { status: 404 });
  await assert.rejects(
    api('PUT', `/api/drawings/${id}`, { symbol: 'BTCUSDT', kind: 'horizontal', t1: 0, p1: 5, t2: 0, p2: 5, extend: true, color: '#3366cc' }),
    { status: 404 },
  );
  await api('DELETE', `/api/drawings/${id}`);
  token = `${mine.slice(0, -2)}xx`;
  await assert.rejects(api('GET', '/api/everything'), { status: 401 });
  token = mine;
  assert.ok((await api('GET', '/api/everything')).drawings.some((d: any) => d.id === id));
});

test('clearing history deletes only your own past hits', async () => {
  const before = await api('GET', '/api/everything');
  assert.ok(before.events.length > 2);
  const mine = token;
  token = (await api('POST', '/api/login', { username: 'other', password: 'long enough' })).token;
  await api('POST', '/api/events/clear', { upTo: before.events[0].id });
  token = mine;
  assert.equal((await api('GET', '/api/everything')).events.length, before.events.length, 'another account clears nothing');

  // A hit that is newer than the last one on screen must survive.
  await api('POST', '/api/events/clear', { upTo: before.events[1].id });
  assert.deepEqual((await api('GET', '/api/everything')).events.map((e: any) => e.id), [before.events[0].id]);
  await api('POST', '/api/events/clear', { upTo: before.events[0].id });

  await kill('SIGKILL');
  await wake();
  const later = await api('GET', '/api/everything');
  assert.equal(later.events.length, 0, 'still gone after a restart');
  assert.equal(later.drawings.length, before.drawings.length, 'lines stay');
});

test('asleep for 20 days: the exact second is still found', async () => {
  await kill('SIGKILL');
  const day = 86_400;
  const spike = nowSecond() - 13 * day - 4321;
  exchange.price = (s) => (s === spike ? 901 : 100);
  const db = await openDb(undefined, join(folder, 'data'));
  await db.query(`update alerts set checked_until = $1 where status = 'active'`, [Date.now() - 20 * day * 1000]);
  await db.close();
  messages.length = 0;
  exchange.requests = 0;
  await wake();
  const event = await until('old hit', async () =>
    (await api('GET', '/api/everything')).events.find((e: any) => e.hitAt === spike * 1000));
  assert.equal(event.price, 900);
  assert.ok(exchange.requests < 15, `${exchange.requests} downloads`);
  await until('message', async () => messages.length === 1);
  assert.match(messages[0]!.text, /Late by 13d 1h/);
});

test('your own bot sends to the ID you choose, and the token stays on the server', async () => {
  exchange.price = () => 100;
  messages.length = 0;
  const state = async () => (await api('GET', '/api/everything')).telegram;
  const save = (body: object) => api('PUT', '/api/telegram', body);
  const before = await state();
  assert.equal(before.bot, null);

  await assert.rejects(save({ chat: '555' }), /ID is a number/);
  await assert.rejects(save({ chat: '55555' }), /Type the bot token first/);
  await assert.rejects(save({ token: '../../evil', chat: '55555' }), /bot token looks like/);
  await assert.rejects(save({ token: `11111111:${'b'.repeat(35)}`, chat: '55555' }), /does not know this bot token/);
  await assert.rejects(save({ token: OWN, chat: '99999' }), /press Start first/);
  assert.deepEqual(await state(), before, 'nothing is kept until a message arrived');

  updates = [{ update_id: 9, message: { text: 'hi', chat: { id: 55555, type: 'private', first_name: 'Sok' } } }];
  const { bot, people } = await api('POST', '/api/telegram/people', { token: OWN });
  updates = [];
  assert.equal(bot, 'own_bot');
  assert.deepEqual(people, [{ id: '55555', name: 'Sok' }]);

  await save({ token: OWN, chat: '55555' });
  assert.deepEqual(messages.map((m) => [m.token, m.chat_id]), [[OWN, '55555']]);
  const now = await state();
  assert.deepEqual([now.connected, now.bot, now.chat, now.name], [true, 'own_bot', '55555', 'Sok']);
  assert.ok(!JSON.stringify(await api('GET', '/api/everything')).includes(OWN));

  await save({ chat: '-100777' }); // another receiver, same bot
  messages.length = 0;
  await kill('SIGTERM');
  const db = await openDb(undefined, join(folder, 'data'));
  assert.ok(!JSON.stringify(await db.query('select * from users')).includes(OWN), 'encrypted in the database');
  await db.close();
  await wake();
  const hitNow = async (p: number) => {
    const id = await draw({ p1: p, p2: p });
    await wait(4500);
    const spike = nowSecond() + 1;
    exchange.price = (s) => (s === spike ? p + 1 : 100);
    await until('hit', eventFor(id));
  };
  await hitNow(170);
  await until('message', async () => messages.length === 1);
  assert.deepEqual([messages[0]!.token, messages[0]!.chat_id], [OWN, '-100777']);

  ownWorks = false; // the owner made a new token at BotFather
  await hitNow(180);
  await until('problem shown', async () => (await state()).problem);
  assert.match((await state()).problem, /does not work anymore/);
  ownWorks = true;
  await api('POST', '/api/telegram/test');
  assert.equal((await state()).problem, null);

  await api('DELETE', '/api/telegram');
  const off = await state();
  assert.deepEqual([off.connected, off.bot, off.chat], [false, null, null]);
  await assert.rejects(save({ chat: '55555' }), /Type the bot token first/);
});

test('live prices only: nothing is asked from history, and live hits still arrive', async () => {
  exchange.price = () => 100;
  exchange.futuresPrice = null;
  exchange.refuse = true; // history would not work anyway
  for (const d of (await api('GET', '/api/everything')).drawings) await api('DELETE', `/api/drawings/${d.id}`);
  const missed = await draw({ p1: 150, p2: 150 });
  await kill('SIGTERM');
  env.OLD_PRICES = '';
  const spike = nowSecond() + 1;
  exchange.price = (s) => (s === spike ? 200 : 100);
  await wait(3000);
  exchange.requests = 0;
  await wake();
  await api('GET', '/wake');
  const prices = async () => (await api('GET', '/api/poll')).prices;
  await until('live', async () => (await prices()) === 'ok');

  const spot = await draw({ kind: 'above', p1: 105, p2: 105 });
  const futures = await draw({ symbol: 'ETHUSDT.P', p1: 105, p2: 105 });
  await wait(4500);
  const jump = nowSecond() + 1;
  exchange.price = (s) => (s < jump ? 100 : 110);
  assert.equal((await until('spot hit', eventFor(spot))).hitAt, jump * 1000);
  assert.equal((await until('futures hit', eventFor(futures))).hitAt, jump * 1000);
  assert.equal(await eventFor(missed)(), undefined, 'a hit while it was off is skipped');

  // Price passes the line while the live connection is broken for a moment.
  const crossed = await draw({ kind: 'above', p1: 115, p2: 115 });
  const touched = await draw({ p1: 116, p2: 116 });
  await wait(2500);
  exchange.quiet = true;
  exchange.dropConnections();
  await wait(2500);
  exchange.price = () => 120;
  await wait(1200);
  exchange.quiet = false;
  await until('cross during a short break', eventFor(crossed));
  await until('touch during a short break', eventFor(touched));

  // A coin that nobody trades is still being watched.
  exchange.quiet = true;
  await wait(4000);
  assert.equal(await prices(), 'ok');
  exchange.quiet = false;
  assert.equal(exchange.requests, 0, 'no price history was asked for');
  exchange.refuse = false;
});
