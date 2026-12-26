import type { Safe } from './auth.js';
import type { Db } from './db.js';

interface Chat {
  id: number;
  type: string;
  first_name?: string;
  last_name?: string;
  title?: string;
}

interface Update {
  update_id: number;
  message?: { text?: string; chat: Chat };
  my_chat_member?: { chat: Chat };
}

const nameOf = (chat: Chat) =>
  (chat.title ?? [chat.first_name, chat.last_name].filter(Boolean).join(' ')).slice(0, 80) || String(chat.id);

/** Something the person can fix, in words they understand. */
export class TelegramProblem extends Error {}

/**
 * There are two ways to get messages: the bot of this server (pressing Start
 * connects the account), or a bot of your own with the ID of who gets the alerts.
 */
export class Telegram {
  private name: string | null = null;
  private reading: Promise<void> | null = null;

  constructor(
    private readonly db: Db,
    private readonly token: string | undefined,
    private readonly safe: Safe,
    private readonly base = 'https://api.telegram.org',
  ) {}

  /** Does this server have a bot of its own? */
  get enabled(): boolean {
    return Boolean(this.token);
  }

  private async call<T>(method: string, body: object, token = this.token): Promise<T> {
    const res = await fetch(`${this.base}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json()) as { ok: boolean; result: T; description?: string };
    if (!data.ok) {
      throw Object.assign(new Error(data.description ?? 'Telegram error'), { status: res.status });
    }
    return data.result;
  }

  /** The same, for a person's own bot. Errors come back in plain words. */
  private async ask<T>(token: string, method: string, body: object): Promise<T> {
    try {
      return await this.call<T>(method, body, token);
    } catch (error) {
      const { status, message } = error as { status?: number; message: string };
      if (status === 401 || status === 404) {
        throw new TelegramProblem('Telegram does not know this bot token. Copy it again from @BotFather');
      }
      if (status === 409) {
        throw new TelegramProblem('Another app is reading this bot’s messages, so type the ID yourself');
      }
      if (status === 400 && /chat not found/i.test(message)) {
        throw new TelegramProblem('The bot can’t find this ID. That person must open the bot and press Start first');
      }
      if (status === 403) {
        throw new TelegramProblem('The bot may not write to this ID. That person must open the bot and press Start');
      }
      if (status && status < 500) throw new TelegramProblem(`Telegram said: ${message}`);
      throw new TelegramProblem('Telegram did not answer. Try again in a moment');
    }
  }

  async botName(): Promise<string> {
    this.name ??= (await this.call<{ username: string }>('getMe', {})).username;
    return this.name;
  }

  /** The bot token kept for this account, or null. */
  async tokenOf(userId: string): Promise<string | null> {
    const [user] = await this.db.query('select telegram_bot from users where id = $1', [userId]);
    return user?.telegram_bot ? this.safe.open(user.telegram_bot) : null;
  }

  /** Try a person's own bot with a real message, and keep it only when that works. */
  async useOwn(userId: string, token: string, chat: string): Promise<void> {
    const bot = await this.ask<{ username: string }>(token, 'getMe', {});
    const sent = await this.ask<{ chat: Chat }>(token, 'sendMessage', {
      chat_id: chat,
      text: 'Connected. Crossline alerts will arrive here.',
    });
    await this.db.query(
      `update users set telegram_bot = $1, telegram_bot_name = $2, telegram_chat = $3, telegram_chat_name = $4,
              telegram_problem = null, telegram_code = null where id = $5`,
      [this.safe.lock(token), bot.username, chat, nameOf(sent.chat), userId],
    );
  }

  /** Who wrote to this bot in the last day? */
  async people(token: string): Promise<{ bot: string; people: { id: string; name: string }[] }> {
    const bot = await this.ask<{ username: string }>(token, 'getMe', {});
    const updates = await this.ask<Update[]>(token, 'getUpdates', { timeout: 0 });
    const found = new Map<string, string>();
    for (const u of updates) {
      const chat = u.message?.chat ?? u.my_chat_member?.chat;
      if (chat) found.set(String(chat.id), nameOf(chat));
    }
    return { bot: bot.username, people: [...found].slice(-10).map(([id, name]) => ({ id, name })) };
  }

  /** Send a test message the same way an alert is sent. */
  async test(userId: string): Promise<void> {
    const [user] = await this.db.query('select telegram_chat, telegram_bot from users where id = $1', [userId]);
    if (!user?.telegram_chat) throw new TelegramProblem('Telegram is not connected yet');
    const token = user.telegram_bot ? this.safe.open(user.telegram_bot) : this.token;
    if (!token) throw new TelegramProblem('Type the bot token again');
    await this.ask(token, 'sendMessage', { chat_id: user.telegram_chat, text: 'Test from Crossline. Your alerts arrive here.' });
    await this.db.query('update users set telegram_problem = null where id = $1', [userId]);
  }

  /**
   * Send an alert. 'sent', 'failed' (will not work until the person changes something)
   * or 'pending' (try again later).
   */
  async send(user: { id: string; chat: string | null; bot: string | null }, text: string): Promise<'sent' | 'failed' | 'pending' | 'none'> {
    if (!user.chat) return 'none';
    const token = user.bot ? this.safe.open(user.bot) : this.token;
    if (!token) {
      if (!user.bot) return 'none';
      await this.report(user.id, 'Type the bot token again');
      return 'failed';
    }
    try {
      await this.call('sendMessage', { chat_id: user.chat, text }, token);
      return 'sent';
    } catch (error) {
      const status = (error as { status?: number }).status;
      console.warn('Telegram message not sent:', (error as Error).message);
      if (status === 400 || status === 403) {
        await this.report(user.id, 'The last alert was refused. Open the bot in Telegram and press Start');
        return 'failed';
      }
      if (user.bot && (status === 401 || status === 404)) {
        await this.report(user.id, 'The bot token does not work anymore. Type a new one');
        return 'failed';
      }
      return 'pending';
    }
  }

  private async report(userId: string, problem: string): Promise<void> {
    await this.db.query('update users set telegram_problem = $1 where id = $2', [problem, userId]);
  }

  /** Read new "/start CODE" messages and connect the matching accounts. */
  readLinks(): Promise<void> {
    this.reading ??= this.doReadLinks().finally(() => (this.reading = null));
    return this.reading;
  }

  private async doReadLinks(): Promise<void> {
    for (let offset = 0; ; ) {
      const updates = await this.call<Update[]>('getUpdates', {
        offset,
        timeout: 0,
        allowed_updates: ['message'],
      });
      if (!updates.length) return;
      for (const { update_id, message } of updates) {
        offset = update_id + 1;
        const code = message?.text?.match(/^\/start (\w{10,64})$/)?.[1];
        if (!code || message?.chat.type !== 'private') continue;
        const chat = String(message.chat.id);
        const linked = await this.db.query(
          `update users set telegram_chat = $1, telegram_chat_name = $3, telegram_code = null,
                  telegram_bot = null, telegram_bot_name = null, telegram_problem = null
            where telegram_code = $2 returning id`,
          [chat, code, nameOf(message.chat)],
        );
        for (const { id } of linked) {
          await this.send({ id, chat, bot: null }, 'Connected. Your line alerts will arrive here.');
        }
      }
    }
  }
}
