import type { Db } from './db.js';

interface Update {
  update_id: number;
  message?: { text?: string; chat: { id: number; type: string } };
}

export class Telegram {
  private name: string | null = null;
  private reading: Promise<void> | null = null;

  constructor(
    private readonly db: Db,
    private readonly token: string | undefined,
    private readonly base = 'https://api.telegram.org',
  ) {}

  get enabled(): boolean {
    return Boolean(this.token);
  }

  private async call<T>(method: string, body: object): Promise<T> {
    const res = await fetch(`${this.base}/bot${this.token}/${method}`, {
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

  async botName(): Promise<string> {
    this.name ??= (await this.call<{ username: string }>('getMe', {})).username;
    return this.name;
  }

  /** 'sent', 'failed' (will never work, e.g. bot blocked) or 'pending' (try again later). */
  async send(chat: string, text: string): Promise<'sent' | 'failed' | 'pending'> {
    try {
      await this.call('sendMessage', { chat_id: chat, text });
      return 'sent';
    } catch (error) {
      const status = (error as { status?: number }).status;
      console.warn('Telegram message not sent:', (error as Error).message);
      return status === 400 || status === 403 ? 'failed' : 'pending';
    }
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
        const linked = await this.db.query(
          'update users set telegram_chat = $1, telegram_code = null where telegram_code = $2 returning id',
          [String(message.chat.id), code],
        );
        if (linked.length) {
          await this.send(String(message.chat.id), 'Connected. Your line alerts will arrive here.');
        }
      }
    }
  }
}
