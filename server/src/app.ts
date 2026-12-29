import cors from '@fastify/cors';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { checkPassword, hashPassword, Limiter, Tokens } from './auth.js';
import { checkSources } from './check.js';
import type { Db } from './db.js';
import type { Engine, Side } from './engine.js';
import { isBox, TIMEFRAMES, type Line, type Timeframe } from './line.js';
import { UnknownSymbol, type Market } from './market.js';
import { TelegramProblem, type Telegram } from './telegram.js';

const MAX_DRAWINGS = 500;
const MAX_ALERTS = 100;
/** An alert set while the server was still waking counts from the moment of the click. */
const MAX_BACKDATE = 10 * 60_000;

const Id = z.string().uuid();
const Price = z.number().finite().positive().max(1e12);
const Time = z.number().int().min(0).max(4e12);
const SymbolName = z.string().regex(/^[\p{L}\p{N}_.-]{2,40}$/u);

const Credentials = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_.-]{3,30}$/, 'Use 3 to 30 letters, numbers, dots or dashes for the username'),
  password: z.string().min(8, 'Use at least 8 characters for the password').max(200),
  timeZone: z.string().max(60).default('UTC'),
  inviteCode: z.string().max(100).default(''),
});

const MAX_COINS = 300;
const Coins = z.array(SymbolName).max(MAX_COINS).default([]);
const WatchlistBody = z.object({ add: Coins, remove: Coins });

const BotToken = z.string().trim().regex(/^\d{5,15}:[\w-]{20,80}$/, 'A bot token looks like 123456789:AAH… Copy it from @BotFather');
/** People have a positive ID, groups a negative one. */
const ChatId = z.string().trim().regex(/^-?\d{4,20}$/, 'The ID is a number, like 123456789');
/** Left out token: keep the bot that is already saved. */
const OwnBot = z.object({ token: BotToken.optional(), chat: ChatId });

const DrawingBody = z.object({
  symbol: SymbolName,
  kind: z.enum(['horizontal', 'trend', 'above', 'below', 'rect', 'range']),
  t1: Time,
  p1: Price,
  t2: Time,
  p2: Price,
  extend: z.boolean(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  /** Locked lines can't be dragged. Left out: keep what is saved. */
  locked: z.boolean().optional(),
  /** Price alerts: wait for a candle of this length to close. Left out: keep what is saved. */
  timeframe: z.enum(Object.keys(TIMEFRAMES) as [Timeframe, ...Timeframe[]]).nullish(),
  at: Time.optional(),
});

const AlertBody = z.object({ note: z.string().trim().max(200).default(''), at: Time.optional() });

class Refusal extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export interface AppOptions {
  db: Db;
  engine: Engine;
  markets: Record<Side, Market>;
  telegram: Telegram;
  secret: string;
  origins: string[] | true;
  inviteCode?: string;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { db, engine, markets, telegram } = options;
  const app = Fastify({ trustProxy: true, bodyLimit: 20_000 });
  const tokens = new Tokens(options.secret);
  const perVisitor = new Limiter(20, 15 * 60_000);
  const perName = new Limiter(30, 15 * 60_000);
  const boot = randomUUID();

  await app.register(cors, {
    origin: options.origins,
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    maxAge: 86_400,
  });

  app.setErrorHandler((error: any, _request, reply) => {
    if (error instanceof z.ZodError) {
      return reply.code(400).send({ error: error.issues[0]?.message ?? 'Check the values and try again' });
    }
    if (error instanceof TelegramProblem) return reply.code(400).send({ error: error.message });
    const status = error.statusCode ?? 500;
    if (status >= 500 && !(error instanceof Refusal)) console.error(error);
    return reply
      .code(status)
      .send({ error: status === 500 ? 'Something went wrong on the server' : error.message });
  });

  const who = (request: FastifyRequest): string => {
    const header = request.headers.authorization ?? '';
    const userId = tokens.read(header.replace(/^Bearer /, ''));
    if (!userId) throw new Refusal(401, 'Sign in again');
    return userId;
  };

  const moment = (at: number | undefined): number => {
    const now = Date.now();
    return Math.min(now, Math.max(now - MAX_BACKDATE, at ?? now));
  };

  // ------------------------------------------------------------- waking up

  app.get('/', async () => ({ name: 'Crossline alert server', ok: true }));
  app.get('/health', async () => ({ ok: true }));

  /** Called by the Vercel schedule or any pinger. Answers once missed prices are checked. */
  app.get('/wake', async () => {
    await engine.awake;
    await engine.catchUpAll();
    return { ok: true, watching: engine.activeCount };
  });

  /** Open it in a browser to see which exchanges this server can read. */
  app.get('/check', async (_request, reply) => {
    reply.type('text/plain; charset=utf-8').header('cache-control', 'no-store');
    return checkSources();
  });

  // --------------------------------------------------------------- accounts

  const guard = (request: FastifyRequest, username: string) => {
    if (!perVisitor.allow(request.ip) || !perName.allow(username)) {
      throw new Refusal(429, 'Too many tries. Wait 15 minutes and try again');
    }
  };

  app.post('/api/signup', async (request) => {
    const body = Credentials.parse(request.body);
    guard(request, body.username);
    if (options.inviteCode && body.inviteCode !== options.inviteCode) {
      throw new Refusal(403, 'This invite code is not right');
    }
    const id = randomUUID();
    const rows = await db.query(
      `insert into users (id, username, pass_hash, time_zone, created_at) values ($1, $2, $3, $4, $5)
       on conflict (username) do nothing returning id`,
      [id, body.username, await hashPassword(body.password), validZone(body.timeZone), Date.now()],
    );
    if (!rows.length) throw new Refusal(409, 'That username is taken. Pick another one');
    return { token: tokens.issue(id) };
  });

  app.post('/api/login', async (request) => {
    const body = Credentials.parse(request.body);
    guard(request, body.username);
    const [user] = await db.query('select id, pass_hash from users where username = $1', [body.username]);
    // Do the same work for unknown names, so timing does not reveal who has an account.
    const right = await checkPassword(body.password, user?.pass_hash ?? `${'00'.repeat(16)}:${'00'.repeat(32)}`);
    if (!user || !right) throw new Refusal(401, 'Wrong username or password');
    await db.query('update users set time_zone = $1 where id = $2', [validZone(body.timeZone), user.id]);
    return { token: tokens.issue(user.id) };
  });

  app.get('/api/options', async () => ({ inviteNeeded: Boolean(options.inviteCode) }));

  // ------------------------------------------------------------------- data

  /** Cheap: answered from memory, called every few seconds while the app is open. */
  app.get('/api/poll', async (request) => {
    const userId = who(request);
    const { state, blind, refused } = engine.prices(userId);
    return {
      rev: `${boot}:${engine.revision(userId)}`,
      ready: engine.ready,
      prices: state,
      blind,
      refused,
      now: Date.now(),
    };
  });

  app.get('/api/everything', async (request) => {
    const userId = who(request);
    const rev = `${boot}:${engine.revision(userId)}`;
    const [users, drawings, events] = await Promise.all([
      db.query('select * from users where id = $1', [userId]),
      db.query(
        `select d.id, d.symbol, d.kind, d.t1, d.p1, d.t2, d.p2, d.extend, d.color, d.locked, d.timeframe,
                a.status, a.note, a.armed_at, a.hit_at
           from drawings d left join alerts a on a.drawing_id = d.id
          where d.user_id = $1 order by d.created_at`,
        [userId],
      ),
      db.query('select * from events where user_id = $1 order by id desc limit 100', [userId]),
    ]);
    if (!users[0]) throw new Refusal(401, 'Sign in again');
    return {
      rev,
      ready: engine.ready,
      now: Date.now(),
      username: users[0].username,
      /** null: this account has no list yet, the app sends the one it has. */
      watchlist: users[0].watchlist ? JSON.parse(users[0].watchlist) : null,
      telegram: {
        available: telegram.enabled,
        connected: Boolean(users[0].telegram_chat),
        /** Set when alerts go through the person's own bot. The token itself never leaves the server. */
        bot: users[0].telegram_bot ? users[0].telegram_bot_name : null,
        chat: users[0].telegram_chat,
        name: users[0].telegram_chat_name,
        problem: users[0].telegram_problem,
      },
      drawings: drawings.map(({ status, note, armed_at, hit_at, ...line }) => ({
        ...line,
        alert: status ? { status, note, armedAt: armed_at, hitAt: hit_at } : null,
      })),
      events: events.map((e) => ({
        id: e.id,
        drawingId: e.drawing_id,
        symbol: e.symbol,
        kind: e.kind,
        timeframe: e.timeframe,
        note: e.note,
        price: e.line_price,
        hitAt: e.hit_at,
        foundAt: e.found_at,
        seen: e.seen,
      })),
    };
  });

  /** Coins are added and removed one by one, so two devices never overwrite each other's list. */
  app.post('/api/watchlist', async (request) => {
    const userId = who(request);
    const { add, remove } = WatchlistBody.parse(request.body);
    await db.tx(async (query) => {
      const [user] = await query('select watchlist from users where id = $1 for update', [userId]);
      if (!user) throw new Refusal(401, 'Sign in again');
      const old: string[] = user.watchlist ? JSON.parse(user.watchlist) : [];
      const list = [...new Set([...old, ...add])].filter((s) => !remove.includes(s));
      if (list.length > MAX_COINS) throw new Refusal(400, `You can keep up to ${MAX_COINS} coins in your watchlist`);
      await query('update users set watchlist = $1 where id = $2', [JSON.stringify(list), userId]);
    });
    engine.touch(userId);
    return { ok: true };
  });

  app.put<{ Params: { id: string } }>('/api/drawings/:id', async (request) => {
    const userId = who(request);
    const id = Id.parse(request.params.id);
    const { at, ...body } = DrawingBody.parse(request.body);
    if (body.kind === 'trend' && body.t1 === body.t2) {
      throw new Refusal(400, 'A trend line needs two points at different times');
    }
    // A shape keeps its order: a price range is measured from its first point to its second.
    if (body.t1 > body.t2 && !isBox(body)) [body.t1, body.p1, body.t2, body.p2] = [body.t2, body.p2, body.t1, body.p1];

    const from = moment(at);
    const version = randomUUID();
    const rearmed = await db.tx(async (query) => {
      const [old] = await query('select * from drawings where id = $1', [id]);
      if (old && old.user_id !== userId) throw new Refusal(404, 'This line no longer exists');
      if (body.timeframe === undefined) body.timeframe = old?.timeframe ?? null;
      if (body.kind !== 'above' && body.kind !== 'below') body.timeframe = null;
      if (!old) {
        const [count] = await query('select count(*)::int as n from drawings where user_id = $1', [userId]);
        if (count!.n >= MAX_DRAWINGS) throw new Refusal(400, `You can keep up to ${MAX_DRAWINGS} lines`);
      }
      await query(
        `insert into drawings (id, user_id, symbol, kind, t1, p1, t2, p2, extend, color, created_at, locked, timeframe)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, coalesce($12::boolean, false), $13)
         on conflict (id) do update set t1 = excluded.t1, p1 = excluded.p1, t2 = excluded.t2,
           p2 = excluded.p2, extend = excluded.extend, color = excluded.color,
           locked = coalesce($12::boolean, drawings.locked), timeframe = excluded.timeframe`,
        [id, userId, body.symbol, body.kind, body.t1, body.p1, body.t2, body.p2, body.extend, body.color, Date.now(), body.locked ?? null, body.timeframe],
      );
      const moved =
        old && (['t1', 'p1', 't2', 'p2', 'extend', 'timeframe'] as const).some((key) => old[key] !== body[key]);
      if (!moved) return false;
      // A moved line is a new line for its alert: watch the new position from now on.
      const rows = await query(
        `update alerts set version = $1, armed_at = $2, checked_until = $2
          where drawing_id = $3 and status = 'active' returning drawing_id`,
        [version, from, id],
      );
      return rows.length > 0;
    });
    if (rearmed) {
      engine.arm({ id, userId, symbol: body.symbol, line: body, version, checkedUntil: from });
    }
    engine.touch(userId);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/drawings/:id', async (request) => {
    const userId = who(request);
    const id = Id.parse(request.params.id);
    const gone = await db.query('delete from drawings where id = $1 and user_id = $2 returning id', [id, userId]);
    if (gone.length) engine.disarm(id);
    engine.touch(userId);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/drawings/:id/alert', async (request) => {
    const userId = who(request);
    const id = Id.parse(request.params.id);
    const { note, at } = AlertBody.parse(request.body ?? {});
    const from = moment(at);
    const version = randomUUID();
    const drawing = await db.tx(async (query) => {
      const [d] = await query('select * from drawings where id = $1 and user_id = $2', [id, userId]);
      if (!d) throw new Refusal(404, 'This line no longer exists');
      if (isBox(d as Line)) throw new Refusal(400, 'Rectangles and price ranges have no alert');
      if (d.kind === 'trend' && !d.extend && d.t2 <= from) {
        throw new Refusal(400, 'This trend line has already ended. Turn on “Extend right” first');
      }
      const [count] = await query(
        `select count(*)::int as n from alerts where user_id = $1 and status = 'active' and drawing_id <> $2`,
        [userId, id],
      );
      if (count!.n >= MAX_ALERTS) throw new Refusal(400, `You can have up to ${MAX_ALERTS} active alerts`);
      await query(
        `insert into alerts (drawing_id, user_id, status, note, armed_at, checked_until, version)
         values ($1, $2, 'active', $3, $4, $4, $5)
         on conflict (drawing_id) do update set status = 'active', note = excluded.note,
           armed_at = excluded.armed_at, checked_until = excluded.checked_until,
           version = excluded.version, hit_at = null`,
        [id, userId, note, from, version],
      );
      return d;
    });
    const line: Line = {
      kind: drawing.kind,
      t1: drawing.t1,
      p1: drawing.p1,
      t2: drawing.t2,
      p2: drawing.p2,
      extend: drawing.extend,
      timeframe: drawing.timeframe,
    };
    engine.arm({ id, userId, symbol: drawing.symbol, line, version, checkedUntil: from });
    engine.touch(userId);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/drawings/:id/alert', async (request) => {
    const userId = who(request);
    const id = Id.parse(request.params.id);
    const gone = await db.query(
      'delete from alerts where drawing_id = $1 and user_id = $2 returning drawing_id',
      [id, userId],
    );
    if (gone.length) engine.disarm(id);
    engine.touch(userId);
    return { ok: true };
  });

  app.post('/api/events/seen', async (request) => {
    const userId = who(request);
    const { upTo } = z.object({ upTo: z.number().int().positive() }).parse(request.body);
    await db.query('update events set seen = true where user_id = $1 and id <= $2 and not seen', [userId, upTo]);
    return { ok: true };
  });

  /** Deletes past hits for good. `upTo` protects a hit that arrived after the person last looked. */
  app.post('/api/events/clear', async (request) => {
    const userId = who(request);
    const { upTo } = z.object({ upTo: z.number().int().positive() }).parse(request.body);
    await db.query('delete from events where user_id = $1 and id <= $2', [userId, upTo]);
    engine.touch(userId);
    return { ok: true };
  });

  // --------------------------------------------------------------- telegram

  app.post('/api/telegram/link', async (request) => {
    const userId = who(request);
    if (!telegram.enabled) throw new Refusal(400, 'Telegram is not set up on this server yet');
    const code = randomBytes(16).toString('hex');
    await db.query('update users set telegram_code = $1 where id = $2', [code, userId]);
    return { url: `https://t.me/${await telegram.botName()}?start=${code}` };
  });

  app.post('/api/telegram/check', async (request) => {
    const userId = who(request);
    if (telegram.enabled) await telegram.readLinks();
    const [user] = await db.query('select telegram_chat from users where id = $1', [userId]);
    if (user?.telegram_chat) engine.touch(userId);
    return { connected: Boolean(user?.telegram_chat) };
  });

  const perPerson = new Limiter(30, 10 * 60_000);
  const mayAsk = (userId: string) => {
    if (!perPerson.allow(userId)) throw new Refusal(429, 'Too many tries. Wait 10 minutes and try again');
  };
  const savedToken = async (userId: string): Promise<string> => {
    const token = await telegram.tokenOf(userId);
    if (!token) throw new Refusal(400, 'Type the bot token first');
    return token;
  };

  /** Use your own bot, and choose who gets the alerts. */
  app.put('/api/telegram', async (request) => {
    const userId = who(request);
    const { token, chat } = OwnBot.parse(request.body);
    mayAsk(userId);
    await telegram.useOwn(userId, token ?? (await savedToken(userId)), chat);
    engine.touch(userId);
    return { ok: true };
  });

  app.post('/api/telegram/people', async (request) => {
    const userId = who(request);
    const { token } = OwnBot.pick({ token: true }).parse(request.body);
    mayAsk(userId);
    return telegram.people(token ?? (await savedToken(userId)));
  });

  app.post('/api/telegram/test', async (request) => {
    const userId = who(request);
    mayAsk(userId);
    await telegram.test(userId);
    engine.touch(userId);
    return { ok: true };
  });

  app.delete('/api/telegram', async (request) => {
    const userId = who(request);
    await db.query(
      `update users set telegram_chat = null, telegram_chat_name = null, telegram_code = null,
              telegram_bot = null, telegram_bot_name = null, telegram_problem = null where id = $1`,
      [userId],
    );
    engine.touch(userId);
    return { ok: true };
  });

  // ------------------------------------------------------- price data backup

  /** The chart talks to Binance directly. This is used only when the visitor's network blocks it. */
  app.get<{ Params: { name: string }; Querystring: Record<string, string> }>(
    '/api/market/:name',
    async (request, reply) => {
      const allowed: Record<string, string[]> = {
        klines: ['symbol', 'interval', 'limit', 'endTime', 'startTime'],
        exchangeInfo: ['symbol'],
        'ticker/24hr': ['type', 'symbols', 'symbol'],
      };
      const market = request.query.market === 'futures' ? markets.futures : markets.spot;
      const name = decodeURIComponent(request.params.name);
      const keys = allowed[name];
      if (!keys) throw new Refusal(404, 'Not found');
      const query = new URLSearchParams();
      for (const key of keys) {
        const value = request.query[key];
        if (typeof value === 'string') query.set(key, value.slice(0, 1000));
      }
      reply.header('cache-control', 'public, max-age=2');
      return market.get(`${market.path}/${name}?${query}`).catch((error: Error) => {
        reply.header('cache-control', 'no-store');
        if (error instanceof UnknownSymbol) throw new Refusal(404, error.message);
        throw new Refusal(503, 'Prices are not available right now');
      });
    },
  );

  return app;
}

function validZone(zone: string): string {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch {
    return 'UTC';
  }
}
