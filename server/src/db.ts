import pg from 'pg';

type Row = Record<string, any>;
export type Query = (sql: string, params?: unknown[]) => Promise<Row[]>;

export interface Db {
  query: Query;
  tx<T>(work: (query: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA = `
create table if not exists users (
  id text primary key,
  username text not null unique,
  pass_hash text not null,
  time_zone text not null default 'UTC',
  telegram_chat text,
  telegram_code text unique,
  created_at bigint not null
);
alter table users add column if not exists watchlist text;
alter table users add column if not exists telegram_bot text;
alter table users add column if not exists telegram_bot_name text;
alter table users add column if not exists telegram_chat_name text;
alter table users add column if not exists telegram_problem text;
create table if not exists drawings (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  symbol text not null,
  kind text not null,
  t1 bigint not null, p1 double precision not null,
  t2 bigint not null, p2 double precision not null,
  extend boolean not null,
  color text not null,
  created_at bigint not null
);
alter table drawings add column if not exists locked boolean not null default false;
alter table drawings add column if not exists timeframe text;
create index if not exists drawings_user on drawings(user_id);
create table if not exists alerts (
  drawing_id text primary key references drawings(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  status text not null,
  note text not null default '',
  armed_at bigint not null,
  checked_until bigint not null,
  version text not null,
  hit_at bigint
);
create index if not exists alerts_active on alerts(status);
create table if not exists events (
  id bigserial primary key,
  user_id text not null references users(id) on delete cascade,
  drawing_id text not null,
  symbol text not null,
  kind text not null,
  note text not null,
  line_price double precision not null,
  hit_at bigint not null,
  found_at bigint not null,
  seen boolean not null default false,
  telegram text not null
);
alter table events add column if not exists timeframe text;
create index if not exists events_user on events(user_id, id desc);
`;

/**
 * With DATABASE_URL: a real hosted Postgres, which survives Render sleeping.
 * Without it: a small local database in a folder, for trying things on your computer.
 */
export async function openDb(url: string | undefined, localDir?: string): Promise<Db> {
  const db = url ? hosted(url) : await local(localDir);
  await db.tx(async (query) => {
    for (const statement of SCHEMA.split(';')) if (statement.trim()) await query(statement);
  });
  return db;
}

function hosted(url: string): Db {
  pg.types.setTypeParser(20, Number); // bigint as a normal number
  const pool = new pg.Pool({
    connectionString: url,
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
  });
  pool.on('error', (error) => console.warn('Idle database connection closed:', error.message));
  return {
    query: async (sql, params) => (await pool.query(sql, params as any[])).rows,
    async tx(work) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await work(async (sql, params) => (await client.query(sql, params as any[])).rows);
        await client.query('commit');
        client.release();
        return result;
      } catch (error) {
        await client.query('rollback').then(
          () => client.release(),
          () => client.release(true),
        );
        throw error;
      }
    },
    close: () => pool.end(),
  };
}

async function local(dir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = dir ? new PGlite(dir) : new PGlite();
  await lite.waitReady;
  return {
    query: async (sql, params) => (await lite.query<Row>(sql, params as any[])).rows,
    tx: (work) =>
      lite.transaction((t) =>
        work(async (sql, params) => (await t.query<Row>(sql, params as any[])).rows),
      ) as Promise<any>,
    close: () => lite.close(),
  };
}
