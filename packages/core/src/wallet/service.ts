import { randomInt } from 'node:crypto';
import type { Db, Queryable } from '../db/db.ts';
import type { PaychiConfig, PaymentMethodConfig } from '../config.ts';
import { PaychiError } from '../errors.ts';
import { bookLedger, walletAccount } from '../gateway/ledger.ts';
import { newPaymentRef, type GatewayService, type WalletHook } from '../gateway/service.ts';
import { toPayment, type Payment } from '../gateway/types.ts';
import type { GatewayCard } from '../config.ts';
import type { Order } from '../types.ts';
import type { OrderService } from '../services/orders.ts';
import type { UserService } from '../services/users.ts';

/** Every Paychi product spends from and pays into the same wallet. */
export const PAYCHI_PRODUCTS = ['paychi', 'cashchi', 'waychi', 'subchi', 'hesabchi', 'shopchi'] as const;
export type PaychiProduct = (typeof PAYCHI_PRODUCTS)[number];

export type WalletTxnKind = 'topup' | 'spend' | 'refund' | 'payout' | 'payout_return' | 'demo_reset';

export interface WalletBalance {
  currency: string;
  /** What can be spent now (demo part included). */
  balanceMinor: number;
  /** Part of balanceMinor that came from demo top-ups: test orders only, never paid out. */
  demoMinor: number;
  /** Waiting to be paid out. Not in balanceMinor any more. */
  heldMinor: number;
  /** What a cash-out can take: real money only. */
  payoutAvailableMinor: number;
}

export interface WalletTxn {
  id: number;
  ref: string;
  userId: number;
  currency: string;
  amountMinor: number;
  demoMinor: number;
  kind: WalletTxnKind;
  product: PaychiProduct;
  orderId: number | null;
  paymentId: number | null;
  payoutId: number | null;
  note: string | null;
  createdAt: Date;
}

export type PayoutStatus = 'pending' | 'sent' | 'rejected' | 'cancelled';

export interface Payout {
  id: number;
  ref: string;
  userId: number;
  product: PaychiProduct;
  currency: string;
  amountMinor: number;
  destination: string;
  holder: string;
  status: PayoutStatus;
  source: string | null;
  bankRef: string | null;
  note: string | null;
  createdAt: Date;
  doneAt: Date | null;
}

export interface TopUp {
  payment: Payment;
  method: PaymentMethodConfig;
  /** Card-to-card: where to transfer the exact amount. */
  card: GatewayCard | null;
  /** Only a demo button can pay it (demo mode, or a way to pay that isn't live yet). */
  demoOnly: boolean;
  /** Online payment: the bank page to send the customer to. */
  payUrl: string | null;
}

type Row = Record<string, any>;

const toTxn = (r: Row): WalletTxn => ({
  id: r.id, ref: r.ref, userId: r.user_id, currency: r.currency, amountMinor: Number(r.amount_minor), demoMinor: Number(r.demo_minor),
  kind: r.kind, product: r.product, orderId: r.order_id, paymentId: r.payment_id, payoutId: r.payout_id, note: r.note, createdAt: new Date(r.created_at),
});

const toPayout = (r: Row): Payout => ({
  id: r.id, ref: r.ref, userId: r.user_id, product: r.product, currency: r.currency, amountMinor: Number(r.amount_minor),
  destination: r.destination, holder: r.holder, status: r.status, source: r.source, bankRef: r.bank_ref, note: r.note,
  createdAt: new Date(r.created_at), doneAt: r.done_at ? new Date(r.done_at) : null,
});

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const newRef = (prefix: string) => { let s = ''; for (let i = 0; i < 6; i++) s += ALPHABET[randomInt(ALPHABET.length)]; return `${prefix}-${s}`; };

/** "Pay from wallet" methods, one per wallet currency: id "wallet" for the main one, "wallet_usdt" etc. for others. */
export function walletMethods(config: PaychiConfig): PaymentMethodConfig[] {
  if (!config.wallet.enabled) return [];
  return config.wallet.currencies.map((currency, i) => ({
    id: i === 0 ? 'wallet' : `wallet_${currency.toLowerCase()}`,
    type: 'wallet' as const,
    comingSoon: false,
    currency,
    enabled: true,
    label: i === 0 ? config.wallet.label : { en: `${config.wallet.label.en} (${currency})`, fa: `${config.wallet.label.fa} (${currency})` },
    instructions: { en: 'Paid from your Paychi Wallet.', fa: 'از کیف پول پی‌چی پرداخت شد.' },
    surchargePercent: 0,
    roundTo: currency === 'IRR' ? config.wallet.roundTo : 1,
  }));
}

/** Any payment method by id, the wallet included. */
export function findPaymentMethod(config: PaychiConfig, id: string | null): PaymentMethodConfig | null {
  if (!id) return null;
  return config.paymentMethods.find(m => m.id === id) ?? walletMethods(config).find(m => m.id === id) ?? null;
}

/** A 16-digit card or an IR IBAN (sheba), normalized; null if it's neither. */
export function normalizePayoutDestination(input: string): string | null {
  const ascii = input
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\s\-_.]/g, '')
    .toUpperCase();
  if (/^\d{16}$/.test(ascii)) return ascii;
  const iban = ascii.startsWith('IR') ? ascii : /^\d{24}$/.test(ascii) ? `IR${ascii}` : null;
  if (!iban || !/^IR\d{24}$/.test(iban)) return null;
  // ISO 13616 check digits.
  const moved = iban.slice(4) + '1827' + iban.slice(2, 4); // I=18, R=27
  let rem = 0;
  for (const ch of moved) rem = (rem * 10 + Number(ch)) % 97;
  return rem === 1 ? iban : null;
}

interface MoveInput {
  userId: number;
  currency: string;
  amountMinor: number;
  kind: WalletTxnKind;
  product?: PaychiProduct;
  /** Demo part of the amount (credits only; debits work it out). */
  demoMinor?: number;
  idemKey?: string | null;
  orderId?: number | null;
  paymentId?: number | null;
  payoutId?: number | null;
  note?: string | null;
  actor?: string | null;
  /** The other side of the ledger entry for the real part (card:mellat1, customers, payouts). */
  counter: string;
}

/**
 * Paychi Wallet: one balance per customer and currency, shared by every Paychi product and client.
 *
 * Money comes in through the Payment Gateway (top-ups), refunds and payments that arrived too late;
 * it goes out to orders ("pay from wallet"), other products (spend) and the customer's own card (cash-out).
 * The wallets table is the fast, locked balance; every real rial is also in the double-entry ledger under
 * wallet:<userId>. Demo money only lives in the wallets table, so it can never be paid out.
 */
export class WalletService implements WalletHook {
  constructor(
    private db: Db,
    private config: PaychiConfig,
    private users: UserService,
    private orders: OrderService,
    private gateway: GatewayService,
  ) {
    gateway.attachWallet(this);
    orders.setWallet(
      { methods: () => walletMethods(config), balance: (userId, currency) => this.balance(userId, currency).then(b => b.balanceMinor) },
      (order, method, amount) => this.takeForOrder(order, method, amount),
    );
    orders.onEvent(async e => {
      if (e.to === 'rejected' && this.config.wallet.refundOnReject) await this.refundOrder(e.order.id, e.actor.type === 'operator' ? `operator:${e.actor.userId}` : e.actor.type);
    });
  }

  get enabled(): boolean {
    return this.config.wallet.enabled;
  }

  get currencies(): string[] {
    return this.config.wallet.currencies;
  }

  // ---------- reading ----------

  async balances(userId: number): Promise<WalletBalance[]> {
    const { rows } = await this.db.query('SELECT * FROM wallets WHERE user_id = $1', [userId]);
    return this.currencies.map(currency => {
      const r = rows.find(x => x.currency === currency);
      const balance = Number(r?.balance_minor ?? 0);
      const demo = Number(r?.demo_minor ?? 0);
      return { currency, balanceMinor: balance, demoMinor: demo, heldMinor: Number(r?.held_minor ?? 0), payoutAvailableMinor: balance - demo };
    });
  }

  async balance(userId: number, currency = this.currencies[0]!): Promise<WalletBalance> {
    return (await this.balances(userId)).find(b => b.currency === currency)
      ?? { currency, balanceMinor: 0, demoMinor: 0, heldMinor: 0, payoutAvailableMinor: 0 };
  }

  async history(userId: number, limit = 20, offset = 0): Promise<WalletTxn[]> {
    const { rows } = await this.db.query('SELECT * FROM wallet_txns WHERE user_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3', [userId, limit, offset]);
    return rows.map(toTxn);
  }

  // ---------- moving money (inside a transaction) ----------

  /** Adds money to a wallet. Returns the entry's ref, or null when idemKey was already used. */
  async creditInTx(q: Queryable, input: Omit<MoveInput, 'counter' | 'kind'> & { kind: 'topup' | 'refund' | 'payout_return'; from: string }): Promise<string | null> {
    const t = await this.move(q, { ...input, counter: input.from });
    return t?.ref ?? null;
  }

  private async move(q: Queryable, input: MoveInput): Promise<WalletTxn | null> {
    const { userId, currency, amountMinor } = input;
    if (!Number.isSafeInteger(amountMinor) || amountMinor === 0) throw new PaychiError('invalid_input', 'amount must be a whole, non-zero number');
    if (!this.currencies.includes(currency)) throw new PaychiError('invalid_input', `the wallet doesn't hold ${currency}`);
    if (input.idemKey) {
      const { rows } = await q.query('SELECT 1 FROM wallet_txns WHERE idem_key = $1', [input.idemKey]);
      if (rows.length) return null;
    }
    await q.query('INSERT INTO wallets (user_id, currency) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, currency]);
    const { rows: [w] } = await q.query<{ balance_minor: number; demo_minor: number }>(
      'SELECT balance_minor, demo_minor FROM wallets WHERE user_id = $1 AND currency = $2 FOR UPDATE', [userId, currency]);
    const balance = Number(w!.balance_minor);
    const demo = Number(w!.demo_minor);
    let demoPart: number;
    if (amountMinor > 0) {
      demoPart = Math.min(Math.max(input.demoMinor ?? 0, 0), amountMinor);
    } else {
      const out = -amountMinor;
      if (balance < out) throw new PaychiError('insufficient_balance', `${balance} < ${out}`);
      // Cash-out takes real money only; spending uses demo money first so test orders stay tests.
      if (input.kind === 'payout') {
        if (balance - demo < out) throw new PaychiError('insufficient_balance', 'demo money cannot be paid out');
        demoPart = 0;
      } else demoPart = -Math.min(demo, out);
    }
    await q.query(
      `UPDATE wallets SET balance_minor = balance_minor + $3, demo_minor = demo_minor + $4,
         held_minor = held_minor + $5, updated_at = now() WHERE user_id = $1 AND currency = $2`,
      [userId, currency, amountMinor, demoPart, input.kind === 'payout' ? -amountMinor : input.kind === 'payout_return' ? -amountMinor : 0],
    );
    const ref = newRef('WL');
    const { rows: [row] } = await q.query(
      `INSERT INTO wallet_txns (ref, user_id, currency, amount_minor, demo_minor, kind, product, order_id, payment_id, payout_id, idem_key, note, actor)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
      [ref, userId, currency, amountMinor, demoPart, input.kind, input.product ?? 'paychi', input.orderId ?? null, input.paymentId ?? null,
        input.payoutId ?? null, input.idemKey ?? null, input.note?.slice(0, 300) ?? null, input.actor ?? null],
    );
    // Only real money is booked: the wallet account is a liability (negative = owed to the customer).
    const real = amountMinor - demoPart;
    if (real) {
      await bookLedger(q, `wallet:${ref}`, [
        { account: walletAccount(userId), amountMinor: -real, currency },
        { account: input.counter, amountMinor: real, currency },
      ], { paymentId: input.paymentId ?? null, actor: input.actor ?? null, note: `${input.kind} ${ref}` });
    }
    return toTxn(row!);
  }

  // ---------- spending ----------

  /**
   * Any Paychi product takes money from the wallet (Subchi renewals, Shopchi baskets, ...).
   * Throws insufficient_balance. With an idemKey, a retry never charges twice.
   */
  async spend(userId: number, input: { amountMinor: number; currency?: string; product: PaychiProduct; idemKey?: string | null; note?: string | null }): Promise<WalletTxn> {
    if (!(input.amountMinor > 0)) throw new PaychiError('invalid_input', 'amount must be positive');
    const t = await this.db.transaction(tx => this.move(tx, {
      userId, currency: input.currency ?? this.currencies[0]!, amountMinor: -input.amountMinor, kind: 'spend', product: input.product,
      idemKey: input.idemKey ?? null, note: input.note ?? null, actor: `user:${userId}`, counter: `product:${input.product}`,
    }));
    if (!t) throw new PaychiError('invalid_transition', 'already charged');
    return t;
  }

  /** Gives money back to a wallet for something a product couldn't deliver. */
  async refund(userId: number, input: { amountMinor: number; demoMinor?: number; currency?: string; product: PaychiProduct; idemKey: string; note?: string | null; actor: string }): Promise<WalletTxn | null> {
    if (!(input.amountMinor > 0)) throw new PaychiError('invalid_input', 'amount must be positive');
    return this.db.transaction(tx => this.move(tx, {
      userId, currency: input.currency ?? this.currencies[0]!, amountMinor: input.amountMinor, demoMinor: input.demoMinor ?? 0, kind: 'refund',
      product: input.product, idemKey: input.idemKey, note: input.note ?? null, actor: input.actor, counter: `product:${input.product}`,
    }));
  }

  /** Paychi orders: the wallet pays like any other method and the order is paid at once. */
  private async takeForOrder(order: Order, method: PaymentMethodConfig, amountMinor: number): Promise<{ note: string; release: () => Promise<void> }> {
    const { txn, payment } = await this.db.transaction(async tx => {
      const { rows: [p] } = await tx.query(
        `INSERT INTO payments (ref, purpose, order_id, user_id, provider, method_id, status, base_amount_minor, amount_minor, currency, expires_at, verified_at, verified_by)
         VALUES ($1, 'order', $2, $3, 'wallet', $4, 'verified', $5, $5, $6, now(), now(), 'wallet') RETURNING *`,
        [newPaymentRef(), order.id, order.userId, method.id, amountMinor, method.currency],
      );
      const payment = toPayment(p!);
      const txn = (await this.move(tx, {
        userId: order.userId, currency: method.currency, amountMinor: -amountMinor, kind: 'spend', product: 'paychi',
        orderId: order.id, paymentId: payment.id, note: order.ref, actor: `user:${order.userId}`, counter: 'customers',
      }))!;
      // Paid partly with demo money: the order is a test, exactly like a demo payment.
      if (txn.demoMinor) await tx.query(`UPDATE payments SET verified_by = 'demo' WHERE id = $1`, [payment.id]);
      return { txn, payment };
    });
    return {
      note: `${payment.ref} from wallet ${txn.ref}${txn.demoMinor ? ' (DEMO money)' : ''}`,
      release: async () => {
        await this.db.transaction(async tx => {
          await tx.query(`UPDATE payments SET status = 'cancelled' WHERE id = $1`, [payment.id]);
          await this.move(tx, {
            userId: order.userId, currency: method.currency, amountMinor, demoMinor: -txn.demoMinor, kind: 'refund', product: 'paychi',
            orderId: order.id, paymentId: payment.id, idemKey: `undo:${txn.id}`, note: `${order.ref} could not be paid`, actor: 'system', counter: 'customers',
          });
        });
      },
    };
  }

  /**
   * Puts what a rejected order was paid back in the customer's wallet: real money as real money,
   * demo payments as demo money. Runs once per order.
   */
  async refundOrder(orderId: number, actor: string): Promise<WalletTxn | null> {
    if (!this.enabled) return null;
    const order = await this.orders.getById(orderId);
    const { rows } = await this.db.query(`SELECT * FROM payments WHERE order_id = $1 AND status = 'verified'`, [orderId]);
    const byCurrency = new Map<string, { real: number; demo: number }>();
    for (const p of rows.map(toPayment)) {
      if (!this.currencies.includes(p.currency)) continue;
      const sum = byCurrency.get(p.currency) ?? { real: 0, demo: 0 };
      if (p.provider === 'wallet') {
        const { rows: [t] } = await this.db.query<{ amount_minor: number; demo_minor: number }>(
          `SELECT amount_minor, demo_minor FROM wallet_txns WHERE payment_id = $1 AND kind = 'spend'`, [p.id]);
        sum.real += -Number(t?.amount_minor ?? 0) + Number(t?.demo_minor ?? 0);
        sum.demo += -Number(t?.demo_minor ?? 0);
      } else if (p.verifiedBy === 'demo') sum.demo += p.amountMinor;
      else sum.real += p.amountMinor;
      byCurrency.set(p.currency, sum);
    }
    let last: WalletTxn | null = null;
    for (const [currency, { real, demo }] of byCurrency) {
      if (real + demo <= 0) continue;
      last = await this.db.transaction(tx => this.move(tx, {
        userId: order.userId, currency, amountMinor: real + demo, demoMinor: demo, kind: 'refund', product: 'paychi', orderId,
        idemKey: `refund:order:${orderId}:${currency}`, note: `${order.ref} rejected`, actor, counter: 'customers',
      })) ?? last;
    }
    return last;
  }

  // ---------- top-ups (through the Payment Gateway) ----------

  /** Ways to top up: the gateway's rial methods; in demo mode the ones coming soon work too. */
  async topUpMethods(userId: number): Promise<{ method: PaymentMethodConfig; available: boolean; demoOnly: boolean }[]> {
    const demo = this.gateway.demoFor(await this.users.isStaff(userId));
    const hasCard = this.gateway.cards.some(c => c.enabled);
    return this.config.paymentMethods
      .filter(m => m.currency === 'IRR' && m.type !== 'wallet' && m.type !== 'app' && m.type !== 'manual' && (m.enabled || m.comingSoon))
      .map(method => {
        const live = method.enabled && ((method.type === 'card_to_card' && hasCard) || (method.type === 'online' && this.gateway.onlineReady));
        return { method, available: live || demo, demoOnly: !live };
      });
  }

  async startTopUp(userId: number, input: { amountMinor: number; methodId: string }): Promise<TopUp> {
    if (!this.enabled) throw new PaychiError('method_unavailable', 'wallet is off');
    const { minTopUp, maxTopUp } = this.config.wallet;
    const amount = Math.round(input.amountMinor);
    if (!Number.isSafeInteger(amount) || amount < minTopUp || amount > maxTopUp) throw new PaychiError('invalid_input', `top-up must be between ${minTopUp} and ${maxTopUp} rials`);
    const option = (await this.topUpMethods(userId)).find(o => o.method.id === input.methodId);
    if (!option?.available) throw new PaychiError('method_unavailable', input.methodId);
    const deadline = new Date(Date.now() + this.config.paymentWindowMinutes * 60_000);
    // One open top-up at a time keeps card amount slots free.
    await this.db.query(`UPDATE payments SET status = 'cancelled' WHERE user_id = $1 AND purpose = 'wallet_topup' AND status = 'pending'`, [userId]);
    let payment: Payment;
    if (!option.demoOnly && option.method.type === 'online') {
      payment = (await this.gateway.startOnline({ purpose: 'wallet_topup', orderId: null, userId, methodId: option.method.id, amountMinor: amount })).payment;
    } else if (!option.demoOnly) {
      payment = await this.gateway.reserveOnCard({ purpose: 'wallet_topup', orderId: null, userId, methodId: option.method.id, baseAmountMinor: amount, deadline });
    } else {
      const { rows: [row] } = await this.db.query(
        `INSERT INTO payments (ref, purpose, order_id, user_id, provider, method_id, status, base_amount_minor, amount_minor, currency, card_id, expires_at)
         VALUES ($1, 'wallet_topup', NULL, $2, $3, $4, 'pending', $5, $5, 'IRR', $6, $7) RETURNING *`,
        [newPaymentRef(), userId, option.method.type, option.method.id, amount, option.method.type === 'card_to_card' ? 'demo' : null, deadline],
      );
      payment = toPayment(row!);
    }
    return this.topUpView(payment);
  }

  private topUpView(payment: Payment): TopUp {
    const method = this.config.paymentMethods.find(m => m.id === payment.methodId)!;
    const payUrl = this.gateway.payUrl(payment);
    const live = (payment.provider === 'card_to_card' && payment.cardId !== 'demo' && payment.cardId !== null) || !!payUrl;
    return { payment, method, card: payment.cardId ? this.gateway.card(payment.cardId) : null, demoOnly: !live, payUrl };
  }

  /** The customer's open top-up (waiting for the transfer), if any. */
  async openTopUp(userId: number): Promise<TopUp | null> {
    await this.gateway.expireStale();
    const { rows } = await this.db.query(
      `SELECT * FROM payments WHERE user_id = $1 AND purpose = 'wallet_topup' AND status = 'pending' ORDER BY id DESC LIMIT 1`, [userId]);
    return rows[0] ? this.topUpView(toPayment(rows[0])) : null;
  }

  async topUp(userId: number, ref: string): Promise<TopUp> {
    const { rows } = await this.db.query(`SELECT * FROM payments WHERE ref = $1 AND user_id = $2 AND purpose = 'wallet_topup'`, [ref.trim().toUpperCase(), userId]);
    if (!rows[0]) throw new PaychiError('not_found', ref);
    return this.topUpView(toPayment(rows[0]));
  }

  async cancelTopUp(userId: number, ref: string): Promise<void> {
    const t = await this.topUp(userId, ref);
    await this.db.query(`UPDATE payments SET status = 'cancelled' WHERE id = $1 AND status = 'pending'`, [t.payment.id]);
  }

  /** Demo mode: fills the wallet with demo money. Nothing is booked and it can never be paid out. */
  async demoPayTopUp(userId: number, ref: string): Promise<WalletBalance> {
    if (!this.gateway.demoFor(await this.users.isStaff(userId))) throw new PaychiError('forbidden', 'demo payments are off for this user');
    const t = await this.topUp(userId, ref);
    if (t.payment.status !== 'pending') throw new PaychiError('invalid_transition', `top-up is ${t.payment.status}`);
    await this.db.transaction(async tx => {
      const { rows } = await tx.query(`UPDATE payments SET status = 'verified', verified_at = now(), verified_by = 'demo' WHERE id = $1 AND status = 'pending' RETURNING id`, [t.payment.id]);
      if (!rows[0]) throw new PaychiError('invalid_transition', 'top-up changed concurrently');
      await this.move(tx, {
        userId, currency: t.payment.currency, amountMinor: t.payment.amountMinor, demoMinor: t.payment.amountMinor, kind: 'topup',
        paymentId: t.payment.id, idemKey: `topup:${t.payment.id}`, note: 'DEMO top-up: no money received', actor: 'demo', counter: 'demo',
      });
    });
    return this.balance(userId, t.payment.currency);
  }

  // ---------- cash-out ----------

  async requestPayout(userId: number, input: { amountMinor: number; destination: string; holder: string; currency?: string; product?: PaychiProduct }): Promise<Payout> {
    if (!this.enabled) throw new PaychiError('method_unavailable', 'wallet is off');
    const currency = input.currency ?? this.currencies[0]!;
    const destination = normalizePayoutDestination(input.destination);
    if (!destination) throw new PaychiError('invalid_input', 'destination must be a 16-digit card number or an IR IBAN (sheba)');
    const holder = input.holder.trim().replace(/\s+/g, ' ').slice(0, 80);
    if (holder.length < 2) throw new PaychiError('invalid_input', 'holder name is required');
    const amount = Math.round(input.amountMinor);
    if (!Number.isSafeInteger(amount) || amount < (currency === 'IRR' ? this.config.wallet.minPayout : 1)) throw new PaychiError('invalid_input', 'amount is below the minimum cash-out');
    return this.db.transaction(async tx => {
      const { rows: [row] } = await tx.query(
        `INSERT INTO payouts (ref, user_id, product, currency, amount_minor, destination, holder) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [newRef('CO'), userId, input.product ?? 'cashchi', currency, amount, destination, holder],
      );
      const payout = toPayout(row!);
      await this.move(tx, {
        userId, currency, amountMinor: -amount, kind: 'payout', product: payout.product, payoutId: payout.id,
        idemKey: `payout:${payout.id}`, note: payout.ref, actor: `user:${userId}`, counter: 'payouts',
      });
      return payout;
    });
  }

  async payouts(userId: number, limit = 10): Promise<Payout[]> {
    const { rows } = await this.db.query('SELECT * FROM payouts WHERE user_id = $1 ORDER BY id DESC LIMIT $2', [userId, limit]);
    return rows.map(toPayout);
  }

  async pendingPayouts(limit = 20): Promise<Payout[]> {
    const { rows } = await this.db.query(`SELECT * FROM payouts WHERE status = 'pending' ORDER BY id LIMIT $1`, [limit]);
    return rows.map(toPayout);
  }

  async payout(ref: string): Promise<Payout> {
    const { rows } = await this.db.query('SELECT * FROM payouts WHERE ref = $1', [ref.trim().toUpperCase()]);
    if (!rows[0]) throw new PaychiError('not_found', ref);
    return toPayout(rows[0]);
  }

  /** Operator sent the money from one of Paychi's accounts (card:mellat1, exchange, ...). */
  async markPayoutSent(ref: string, operatorId: number, input: { source: string; bankRef?: string | null }): Promise<Payout> {
    await this.users.assertStaff(operatorId);
    if (!/^[a-z0-9_:]+$/.test(input.source)) throw new PaychiError('invalid_input', 'bad source account');
    const p = await this.payout(ref);
    return this.db.transaction(async tx => {
      const { rows } = await tx.query(
        `UPDATE payouts SET status = 'sent', source = $2, bank_ref = $3, operator_id = $4, done_at = now() WHERE id = $1 AND status = 'pending' RETURNING *`,
        [p.id, input.source, input.bankRef?.slice(0, 100) ?? null, operatorId]);
      if (!rows[0]) throw new PaychiError('invalid_transition', `payout is ${p.status}`);
      await tx.query('UPDATE wallets SET held_minor = held_minor - $3, updated_at = now() WHERE user_id = $1 AND currency = $2', [p.userId, p.currency, p.amountMinor]);
      // The money left Paychi: payouts (where it waited) is cleared from the account it was sent from.
      await bookLedger(tx, `payout:${p.ref}`, [
        { account: 'payouts', amountMinor: p.amountMinor, currency: p.currency },
        { account: input.source, amountMinor: -p.amountMinor, currency: p.currency },
      ], { actor: `operator:${operatorId}`, note: input.bankRef ?? null });
      return toPayout(rows[0]);
    });
  }

  /** Operator couldn't send it (wrong card, name mismatch): the money goes back to the wallet. */
  async rejectPayout(ref: string, operatorId: number, reason: string): Promise<Payout> {
    await this.users.assertStaff(operatorId);
    return this.returnPayout(ref, 'rejected', reason.trim().slice(0, 300) || 'rejected', `operator:${operatorId}`);
  }

  /** The customer changed their mind before it was sent. */
  async cancelPayout(userId: number, ref: string): Promise<Payout> {
    const p = await this.payout(ref);
    if (p.userId !== userId) throw new PaychiError('not_found', ref);
    return this.returnPayout(ref, 'cancelled', 'cancelled by customer', `user:${userId}`);
  }

  private async returnPayout(ref: string, status: 'rejected' | 'cancelled', note: string, actor: string): Promise<Payout> {
    const p = await this.payout(ref);
    return this.db.transaction(async tx => {
      const { rows } = await tx.query(
        `UPDATE payouts SET status = $2, note = $3, done_at = now() WHERE id = $1 AND status = 'pending' RETURNING *`, [p.id, status, note]);
      if (!rows[0]) throw new PaychiError('invalid_transition', `payout is ${p.status}`);
      await this.move(tx, {
        userId: p.userId, currency: p.currency, amountMinor: p.amountMinor, kind: 'payout_return', product: p.product, payoutId: p.id,
        idemKey: `payout_return:${p.id}`, note: `${p.ref} ${status}`, actor, counter: 'payouts',
      });
      return toPayout(rows[0]);
    });
  }

  // ---------- demo clean-up ----------

  /** Before real customers: removes every demo balance. Real money stays. */
  async resetDemo(adminId: number): Promise<number> {
    await this.users.assertStaff(adminId);
    return this.db.transaction(async tx => {
      const { rows } = await tx.query<{ user_id: number; currency: string; demo_minor: number }>(
        'SELECT user_id, currency, demo_minor FROM wallets WHERE demo_minor > 0 FOR UPDATE');
      for (const r of rows) {
        await tx.query('UPDATE wallets SET balance_minor = balance_minor - demo_minor, demo_minor = 0, updated_at = now() WHERE user_id = $1 AND currency = $2', [r.user_id, r.currency]);
        await tx.query(
          `INSERT INTO wallet_txns (ref, user_id, currency, amount_minor, demo_minor, kind, note, actor) VALUES ($1, $2, $3, $4, $4, 'demo_reset', 'demo money removed', $5)`,
          [newRef('WL'), r.user_id, r.currency, -Number(r.demo_minor), `operator:${adminId}`]);
      }
      return rows.length;
    });
  }
}
