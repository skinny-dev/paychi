import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db/db.ts';
import { PaychiError } from '../errors.ts';
import { toUser } from '../mappers.ts';
import type { OrderEvent, User } from '../types.ts';
import type { OrderService } from './orders.ts';
import { normalizeEmail, normalizePhone, type CodeSender } from './codes.ts';
import type { UserService } from './users.ts';

/**
 * Logins and sessions for the client portal (my.<domain>).
 *
 * The identity is the customer's Telegram account, the same one the bot knows, so
 * every order they placed in the bot is already theirs on the portal. Three ways in:
 *  - confirm: the browser asks, the customer opens the bot and taps Approve, the browser
 *    (which alone holds the poll secret) gets the session;
 *  - link: the bot hands a signed-in customer a one-time link to the portal;
 *  - widget: Telegram's Login Widget, once the portal has a domain set in @BotFather.
 */
export interface LoginRequest { token: string; pollSecret: string; code: string; expiresAt: Date }
export type LoginPoll =
  | { status: 'pending' | 'denied' | 'expired' }
  | { status: 'approved'; session: string; user: User };

const LOGIN_MINUTES = 10;
const CODE_MINUTES = 5;
const CODE_RESEND_SECONDS = 60;
const CODE_ATTEMPTS = 5;
const SESSION_DAYS = 30;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;

const hash = (v: string) => createHash('sha256').update(v).digest('hex');
const token = () => randomBytes(24).toString('base64url');

export type CodeChannel = 'phone' | 'email';
export interface GoogleProfile { sub: string; email: string | null; emailVerified: boolean; name: string | null }

export class PortalService {
  private senders: Partial<Record<CodeChannel, CodeSender>> = {};

  constructor(private db: Db, private users: UserService) {}

  /** The services that send sign-in codes (a missing one turns that way of signing in off). */
  setCodeSender(channel: CodeChannel, sender: CodeSender | null): void {
    if (sender) this.senders[channel] = sender;
    else delete this.senders[channel];
  }

  /** Which code channels are set up. */
  get codeChannels(): CodeChannel[] {
    return (['phone', 'email'] as const).filter(c => this.senders[c]);
  }

  private normalize(channel: CodeChannel, input: string): string | null {
    return channel === 'phone' ? normalizePhone(input) : normalizeEmail(input);
  }

  // ---------- one-time code by SMS or email (no Telegram needed) ----------

  /** Sends a 5-digit code. At most one a minute, 3 per 10 minutes and 10 a day per phone/email. */
  async requestCode(channel: CodeChannel, input: string): Promise<{ address: string; resendIn: number; expiresIn: number }> {
    const sender = this.senders[channel];
    if (!sender) throw new PaychiError('unavailable', `${channel} sign-in is not set up`);
    const address = this.normalize(channel, input);
    if (!address) throw new PaychiError('invalid_input', `not a valid ${channel}`);
    const { rows: [r] } = await this.db.query<{ last: Date | null; recent: number; day: number }>(
      `SELECT max(created_at) AS last,
              count(*) FILTER (WHERE created_at > now() - interval '10 minutes')::int AS recent,
              count(*)::int AS day
       FROM portal_codes WHERE channel = $1 AND address = $2 AND created_at > now() - interval '1 day'`, [channel, address]);
    const since = r?.last ? (Date.now() - new Date(r.last).getTime()) / 1000 : Infinity;
    if (since < CODE_RESEND_SECONDS) throw new PaychiError('too_soon', String(Math.ceil(CODE_RESEND_SECONDS - since)));
    if (Number(r?.recent ?? 0) >= 3 || Number(r?.day ?? 0) >= 10) throw new PaychiError('too_many');
    const code = String(randomInt(10000, 100000));
    const { rows: [row] } = await this.db.query<{ id: number }>(
      `INSERT INTO portal_codes (channel, address, code_hash, expires_at) VALUES ($1, $2, $3, $4) RETURNING id`,
      [channel, address, hash(`${channel}:${address}:${code}`), new Date(Date.now() + CODE_MINUTES * 60_000)]);
    try {
      await sender.send(address, code);
    } catch (err) {
      console.error(`sign-in code not sent (${sender.name})`, err);
      await this.db.query('DELETE FROM portal_codes WHERE id = $1', [row!.id]);
      throw new PaychiError('send_failed');
    }
    return { address, resendIn: CODE_RESEND_SECONDS, expiresIn: CODE_MINUTES * 60 };
  }

  /**
   * Checks the code and signs in. The account is the one that already has this phone or email
   * (a phone shared with the Telegram bot counts), so orders from everywhere stay together;
   * a new phone/email gets a new website account.
   */
  async verifyCode(channel: CodeChannel, input: string, code: string, userAgent?: string | null, name?: string | null): Promise<{ session: string; user: User; created: boolean }> {
    const address = this.normalize(channel, input);
    const digits = code.replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06f0)).replace(/\D/g, '');
    if (!address || !/^\d{5}$/.test(digits)) throw new PaychiError('bad_code');
    const { rows: [c] } = await this.db.query<{ id: number; code_hash: string; attempts: number }>(
      `SELECT id, code_hash, attempts FROM portal_codes
       WHERE channel = $1 AND address = $2 AND used_at IS NULL AND expires_at > now() ORDER BY id DESC LIMIT 1`, [channel, address]);
    if (!c || c.attempts >= CODE_ATTEMPTS) throw new PaychiError('code_expired');
    const ok = timingSafeEqual(Buffer.from(c.code_hash, 'hex'), Buffer.from(hash(`${channel}:${address}:${digits}`), 'hex'));
    if (!ok) {
      await this.db.query('UPDATE portal_codes SET attempts = attempts + 1 WHERE id = $1', [c.id]);
      throw new PaychiError(c.attempts + 1 >= CODE_ATTEMPTS ? 'code_expired' : 'bad_code');
    }
    const { rows: used } = await this.db.query(`UPDATE portal_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id`, [c.id]);
    if (!used.length) throw new PaychiError('code_expired');

    let user = channel === 'phone' ? await this.userByPhone(address) : await this.userByEmail(address);
    const created = !user;
    if (!user) {
      user = await this.users.upsert({ platform: 'web', platformUserId: `${channel}:${address}`, displayName: name?.trim().slice(0, 60) || null });
      if (channel === 'phone') await this.users.setPhone(user.id, `+${address}`);
      else await this.db.query('UPDATE users SET email = $2 WHERE id = $1', [user.id, address]);
    }
    return { ...(await this.createSession(user.id, userAgent)), created };
  }

  /** The account behind a phone number: Telegram accounts that shared it first, then the oldest. */
  async userByPhone(phone: string): Promise<User | null> {
    const { rows: [r] } = await this.db.query(
      `SELECT * FROM users WHERE phone IS NOT NULL AND regexp_replace(phone, '\\D', '', 'g') = $1
       ORDER BY (platform = 'telegram') DESC, id LIMIT 1`, [phone]);
    return r ? toUser(r) : null;
  }

  async userByEmail(email: string): Promise<User | null> {
    const { rows: [r] } = await this.db.query(`SELECT * FROM users WHERE lower(email) = $1 ORDER BY id LIMIT 1`, [email.toLowerCase()]);
    return r ? toUser(r) : null;
  }

  // ---------- Google ----------

  /** Signs in with a Google account: the same Google account, else the account with that verified email, else a new one. */
  async loginWithGoogle(g: GoogleProfile, userAgent?: string | null): Promise<{ session: string; user: User; created: boolean }> {
    const email = g.emailVerified && g.email ? normalizeEmail(g.email) : null;
    let user = await this.users.findByPlatform('google', g.sub) ?? (email ? await this.userByEmail(email) : null);
    const created = !user;
    if (!user) {
      user = await this.users.upsert({ platform: 'google', platformUserId: g.sub, displayName: g.name?.slice(0, 60) || null });
      if (email) await this.db.query('UPDATE users SET email = $2 WHERE id = $1', [user.id, email]);
    }
    return { ...(await this.createSession(user.id, userAgent)), created };
  }

  /** The customer's own name on the website. */
  async setName(userId: number, name: string): Promise<void> {
    const n = name.trim().slice(0, 60);
    if (!n) throw new PaychiError('invalid_input', 'empty name');
    await this.db.query('UPDATE users SET display_name = $2 WHERE id = $1', [userId, n]);
  }

  // ---------- confirm in the bot ----------

  /** A browser wants to log in. The token goes in the t.me start link, the poll secret stays in the browser. */
  async startLogin(): Promise<LoginRequest> {
    const t = token(), pollSecret = token();
    const code = String(randomInt(1000, 10000));
    const expiresAt = new Date(Date.now() + LOGIN_MINUTES * 60_000);
    await this.db.query(
      `INSERT INTO portal_logins (kind, token_hash, poll_hash, code, expires_at) VALUES ('confirm', $1, $2, $3, $4)`,
      [hash(t), hash(pollSecret), code, expiresAt],
    );
    return { token: t, pollSecret, code, expiresAt };
  }

  /** What the bot shows before the customer approves: the code to compare with the browser. */
  async loginRequest(t: string): Promise<{ code: string; status: string; expired: boolean } | null> {
    if (!TOKEN_RE.test(t)) return null;
    const { rows: [r] } = await this.db.query<{ code: string; status: string; expires_at: Date }>(
      `SELECT code, status, expires_at FROM portal_logins WHERE token_hash = $1 AND kind = 'confirm'`, [hash(t)]);
    return r ? { code: r.code, status: r.status, expired: new Date(r.expires_at).getTime() < Date.now() } : null;
  }

  /** The customer tapped Approve (or Deny) in the bot. */
  async answerLogin(t: string, userId: number, approve: boolean): Promise<boolean> {
    if (!TOKEN_RE.test(t)) return false;
    const { rows } = await this.db.query(
      `UPDATE portal_logins SET status = $3, user_id = $2
       WHERE token_hash = $1 AND kind = 'confirm' AND status = 'pending' AND expires_at > now() RETURNING id`,
      [hash(t), userId, approve ? 'approved' : 'denied']);
    return rows.length > 0;
  }

  /** The browser checks back with its poll secret. An approved login is turned into a session once. */
  async pollLogin(pollSecret: string, userAgent?: string | null): Promise<LoginPoll> {
    if (!TOKEN_RE.test(pollSecret)) return { status: 'expired' };
    const { rows: [r] } = await this.db.query<{ id: number; status: string; user_id: number | null; expires_at: Date }>(
      `SELECT id, status, user_id, expires_at FROM portal_logins WHERE poll_hash = $1 AND kind = 'confirm'`, [hash(pollSecret)]);
    if (!r || r.status === 'used') return { status: 'expired' };
    if (r.status === 'denied') return { status: 'denied' };
    if (r.status === 'pending') return new Date(r.expires_at).getTime() < Date.now() ? { status: 'expired' } : { status: 'pending' };
    const { rows: taken } = await this.db.query(`UPDATE portal_logins SET status = 'used' WHERE id = $1 AND status = 'approved' RETURNING id`, [r.id]);
    if (!taken.length) return { status: 'expired' };
    return { status: 'approved', ...(await this.createSession(r.user_id!, userAgent)) };
  }

  // ---------- one-time link from the bot ----------

  /** For a customer already talking to the bot: a link that logs them straight in. */
  async createLoginLink(userId: number): Promise<string> {
    const t = token();
    await this.db.query(
      `INSERT INTO portal_logins (kind, token_hash, user_id, status, expires_at) VALUES ('link', $1, $2, 'approved', $3)`,
      [hash(t), userId, new Date(Date.now() + LOGIN_MINUTES * 60_000)]);
    return t;
  }

  async redeemLink(t: string, userAgent?: string | null): Promise<{ session: string; user: User } | null> {
    if (!TOKEN_RE.test(t)) return null;
    const { rows: [r] } = await this.db.query<{ user_id: number }>(
      `UPDATE portal_logins SET status = 'used' WHERE token_hash = $1 AND kind = 'link' AND status = 'approved' AND expires_at > now() RETURNING user_id`,
      [hash(t)]);
    return r ? this.createSession(r.user_id, userAgent) : null;
  }

  // ---------- Telegram Login Widget ----------

  /**
   * Checks data from Telegram's Login Widget (https://core.telegram.org/widgets/login#checking-authorization)
   * and logs that Telegram account in, creating the customer if the bot hasn't met them yet.
   */
  async loginWithWidget(data: Record<string, unknown>, botToken: string, userAgent?: string | null, maxAgeSeconds = 86_400): Promise<{ session: string; user: User }> {
    const fields = Object.entries(data)
      .filter(([k, v]) => k !== 'hash' && v !== undefined && v !== null && v !== '' && /^[a-z_]{1,20}$/.test(k))
      .map(([k, v]) => [k, String(v)] as const)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    const check = fields.map(([k, v]) => `${k}=${v}`).join('\n');
    const secret = createHash('sha256').update(botToken).digest();
    const expected = createHmac('sha256', secret).update(check).digest();
    const given = Buffer.from(String(data.hash ?? ''), 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new PaychiError('forbidden', 'bad telegram login');
    const f = Object.fromEntries(fields);
    const authDate = Number(f.auth_date);
    if (!authDate || Date.now() / 1000 - authDate > maxAgeSeconds) throw new PaychiError('forbidden', 'telegram login expired');
    if (!/^\d{1,20}$/.test(f.id ?? '')) throw new PaychiError('forbidden', 'bad telegram id');
    const existing = await this.users.findByPlatform('telegram', f.id!);
    const user = existing ?? await this.users.upsert({
      platform: 'telegram', platformUserId: f.id!,
      displayName: [f.first_name, f.last_name].filter(Boolean).join(' ') || null, username: f.username ?? null,
    });
    return this.createSession(user.id, userAgent);
  }

  // ---------- sessions ----------

  private async createSession(userId: number, userAgent?: string | null): Promise<{ session: string; user: User }> {
    const user = await this.users.get(userId);
    if (user.blocked) throw new PaychiError('forbidden', 'blocked');
    const t = token();
    await this.db.query(
      `INSERT INTO portal_sessions (token_hash, user_id, user_agent, expires_at) VALUES ($1, $2, $3, $4)`,
      [hash(t), userId, userAgent?.slice(0, 200) ?? null, new Date(Date.now() + SESSION_DAYS * 86_400_000)]);
    // Old logins are useless after an hour; keep the table small.
    await this.db.query(`DELETE FROM portal_logins WHERE expires_at < now() - interval '1 hour'`);
    return { session: t, user };
  }

  /** The customer behind a session cookie, or null. Active sessions stay alive for 30 days from last use. */
  async userForSession(t: string): Promise<User | null> {
    if (!TOKEN_RE.test(t)) return null;
    const { rows: [r] } = await this.db.query(
      `UPDATE portal_sessions s SET last_seen = now(), expires_at = GREATEST(s.expires_at, now() + interval '${SESSION_DAYS} days')
       FROM users u WHERE s.token_hash = $1 AND s.expires_at > now() AND u.id = s.user_id AND NOT u.blocked RETURNING u.*`,
      [hash(t)]);
    return r ? toUser(r) : null;
  }

  async logout(t: string): Promise<void> {
    if (TOKEN_RE.test(t)) await this.db.query('DELETE FROM portal_sessions WHERE token_hash = $1', [hash(t)]);
  }

  /** Logs the customer out everywhere (from the portal or the bot). */
  async logoutAll(userId: number): Promise<number> {
    const { rows } = await this.db.query('DELETE FROM portal_sessions WHERE user_id = $1 RETURNING id', [userId]);
    return rows.length;
  }
}

/** Website-to-bot hand-off: things the bot has to say on Telegram because a customer acted on the portal. */
export type OutboxItem =
  | { id: number; kind: 'order_event'; payload: { orderId: number; from: string | null; to: string; actorType: 'user' | 'operator' | 'system'; userId?: number; note?: string | null } }
  | { id: number; kind: 'customer_message'; payload: { orderId: number; userId: number; text: string } }
  /** A cash-out asked for or cancelled on the website: operators hear about it on Telegram. */
  | { id: number; kind: 'wallet_payout'; payload: { payoutId: number; userId: number; event: 'requested' | 'cancelled' } };

export class OutboxService {
  constructor(private db: Db) {}

  async add(kind: OutboxItem['kind'], payload: OutboxItem['payload']): Promise<void> {
    await this.db.query('INSERT INTO outbox (kind, payload) VALUES ($1, $2)', [kind, JSON.stringify(payload)]);
  }

  /** Takes the next unsent items and marks them sent (at most once: a failed alert is logged, not repeated). */
  async take(limit = 50): Promise<OutboxItem[]> {
    const { rows } = await this.db.query<{ id: number; kind: OutboxItem['kind']; payload: unknown }>(
      `UPDATE outbox SET sent_at = now() WHERE id IN (SELECT id FROM outbox WHERE sent_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
       RETURNING id, kind, payload`, [limit]);
    // Old sent items aren't needed.
    if (rows.length) await this.db.query(`DELETE FROM outbox WHERE sent_at < now() - interval '7 days'`);
    return rows
      .map(r => ({ id: r.id, kind: r.kind, payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload }) as OutboxItem)
      .sort((a, b) => a.id - b.id);
  }
}

/**
 * In the website process: hand every order change to the bot, which tells the customer
 * and operators on Telegram exactly as if it had happened in the bot.
 */
export function forwardOrderEventsToBot(orders: OrderService, outbox: OutboxService): () => void {
  return orders.onEvent(async (e: OrderEvent) => {
    await outbox.add('order_event', {
      orderId: e.order.id, from: e.from, to: e.to, actorType: e.actor.type,
      ...(e.actor.userId !== undefined ? { userId: e.actor.userId } : {}), note: e.note ?? null,
    });
  });
}
