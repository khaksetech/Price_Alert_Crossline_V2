import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const LIFETIME = 60 * 24 * 3600 * 1000;

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, 32, (error, key) => (error ? reject(error) : resolve(key))),
  );

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await derive(password, salt)).toString('hex')}`;
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':').map((part) => Buffer.from(part, 'hex'));
  return timingSafeEqual(await derive(password, salt!), hash!);
}

/** Signed sign-in tokens. Checking one needs no database, so polling lets the database sleep. */
export class Tokens {
  constructor(private readonly secret: string) {}

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }

  issue(userId: string): string {
    const body = Buffer.from(JSON.stringify({ u: userId, x: Date.now() + LIFETIME })).toString('base64url');
    return `${body}.${this.sign(body)}`;
  }

  read(token: string): string | null {
    const [body, signature] = token.split('.');
    if (!body || !signature) return null;
    const expected = Buffer.from(this.sign(body));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    const { u, x } = JSON.parse(Buffer.from(body, 'base64url').toString()) as { u: string; x: number };
    return x > Date.now() ? u : null;
  }
}

/** Hides a text that must be readable again later, like a bot token, so the database alone does not reveal it. */
export class Safe {
  private readonly key: Buffer;

  constructor(secret: string) {
    this.key = createHash('sha256').update(`safe:${secret}`).digest();
  }

  lock(text: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }

  /** null when it was locked with another secret. */
  open(locked: string): string | null {
    try {
      const data = Buffer.from(locked, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', this.key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
}

/** Allows a number of tries per period, kept in memory. */
export class Limiter {
  private readonly tries = new Map<string, { count: number; until: number }>();

  constructor(
    private readonly max: number,
    private readonly period: number,
  ) {}

  allow(key: string): boolean {
    const now = Date.now();
    if (this.tries.size > 5000) {
      for (const [k, v] of this.tries) if (v.until < now) this.tries.delete(k);
    }
    const entry = this.tries.get(key);
    if (!entry || entry.until < now) {
      this.tries.set(key, { count: 1, until: now + this.period });
      return true;
    }
    return ++entry.count <= this.max;
  }
}
