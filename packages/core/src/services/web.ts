import { randomBytes } from 'node:crypto';
import type { Db } from '../db/db.ts';
import { PaychiError } from '../errors.ts';
import { toOrder } from '../mappers.ts';
import { normalizeCurrency } from '../money.ts';
import type { Order } from '../types.ts';
import type { OrderService } from './orders.ts';

/** What a website visitor filled in before moving to the bot. No login details, ever. */
export interface WebRequestInput {
  /** What they pasted or typed: a link, invoice text or a service name. */
  text: string;
  link?: string | null;
  /** Plan picked from the engine's plan list, e.g. "Max 5x · monthly". */
  planName?: string | null;
  itemAmountMinor?: number | null;
  itemCurrency?: string | null;
  /** Extra details: account email, months, what it's for. */
  note?: string | null;
  lang?: 'fa' | 'en';
}

export interface WebRequestStatus {
  token: string;
  claimed: boolean;
  order: Pick<Order, 'ref' | 'status' | 'title' | 'itemAmountMinor' | 'itemCurrency' | 'feeMinor' | 'totalMinor' | 'payAmountMinor' | 'payCurrency'> | null;
}

const TOKEN_RE = /^[A-Za-z0-9_-]{16,40}$/;
const DRAFT_DAYS = 7;

export class WebRequestService {
  constructor(private db: Db, private orders: OrderService) {}

  /** Saves the visitor's request and returns the token for the bot's start link. */
  async create(input: WebRequestInput): Promise<string> {
    const text = input.text?.trim().slice(0, 2000) ?? '';
    const link = input.link?.trim().slice(0, 1000) || null;
    if (!text && !link) throw new PaychiError('invalid_input', 'text or link required');
    const amount = input.itemAmountMinor ?? null;
    if (amount !== null && (!Number.isInteger(amount) || amount <= 0 || amount > 1e9)) throw new PaychiError('invalid_input', 'bad amount');
    const payload: WebRequestInput = {
      text, link,
      planName: input.planName?.trim().slice(0, 60) || null,
      itemAmountMinor: amount,
      itemCurrency: amount && input.itemCurrency ? normalizeCurrency(input.itemCurrency) : null,
      note: input.note?.trim().slice(0, 1000) || null,
      lang: input.lang === 'en' ? 'en' : 'fa',
    };
    const token = randomBytes(16).toString('base64url');
    await this.db.query('INSERT INTO web_requests (token, payload) VALUES ($1, $2)', [token, JSON.stringify(payload)]);
    return token;
  }

  /**
   * The customer opened the bot with the start link: turn the draft into their order.
   * Opening the link again returns the same order; someone else's link is refused.
   */
  async claim(token: string, userId: number): Promise<Order> {
    if (!TOKEN_RE.test(token)) throw new PaychiError('not_found', 'web request');
    const { rows: [row] } = await this.db.query<{ payload: WebRequestInput | string; order_id: number | null; created_at: Date; user_id: number | null }>(
      `SELECT w.payload, w.order_id, w.created_at, o.user_id FROM web_requests w LEFT JOIN orders o ON o.id = w.order_id WHERE w.token = $1`, [token]);
    if (!row) throw new PaychiError('not_found', 'web request');
    if (row.order_id) {
      if (row.user_id !== userId) throw new PaychiError('forbidden', 'web request claimed by another user');
      const { rows: [o] } = await this.db.query('SELECT * FROM orders WHERE id = $1', [row.order_id]);
      return toOrder(o!);
    }
    if (Date.now() - new Date(row.created_at).getTime() > DRAFT_DAYS * 86_400_000) throw new PaychiError('not_found', 'web request expired');
    // Take the draft first, so two quick taps on the link can't create two orders.
    const { rows: [taken] } = await this.db.query<{ payload: WebRequestInput | string }>(
      'UPDATE web_requests SET claimed_at = now() WHERE token = $1 AND claimed_at IS NULL RETURNING payload', [token]);
    if (!taken) throw new PaychiError('invalid_transition', 'web request is being opened');
    const p: WebRequestInput = typeof taken.payload === 'string' ? JSON.parse(taken.payload) : taken.payload;
    const details = [p.text, p.note ? `Notes: ${p.note}` : '', 'From the website'].filter(Boolean).join('\n');
    try {
      const order = await this.orders.createCustom(userId, {
        details, link: p.link ?? null, planName: p.planName ?? null,
        itemAmountMinor: p.itemAmountMinor ?? null, itemCurrency: p.itemCurrency ?? null,
      });
      await this.db.query('UPDATE web_requests SET order_id = $2 WHERE token = $1', [token, order.id]);
      return order;
    } catch (err) {
      await this.db.query('UPDATE web_requests SET claimed_at = NULL WHERE token = $1 AND order_id IS NULL', [token]);
      throw err;
    }
  }

  /** What the website shows while the customer continues in the bot. */
  async status(token: string): Promise<WebRequestStatus> {
    if (!TOKEN_RE.test(token)) throw new PaychiError('not_found', 'web request');
    const { rows: [row] } = await this.db.query('SELECT w.token, o.* FROM web_requests w LEFT JOIN orders o ON o.id = w.order_id WHERE w.token = $1', [token]);
    if (!row) throw new PaychiError('not_found', 'web request');
    if (!row.ref) return { token, claimed: false, order: null };
    const o = toOrder(row);
    return {
      token, claimed: true,
      order: {
        ref: o.ref, status: o.status, title: o.title, itemAmountMinor: o.itemAmountMinor, itemCurrency: o.itemCurrency,
        feeMinor: o.feeMinor, totalMinor: o.totalMinor, payAmountMinor: o.payAmountMinor, payCurrency: o.payCurrency,
      },
    };
  }
}
