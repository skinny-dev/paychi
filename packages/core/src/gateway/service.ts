import { createHash, randomInt } from 'node:crypto';
import type { Db, Queryable } from '../db/db.ts';
import type { GatewayCard, PaychiConfig, PaymentMethodConfig } from '../config.ts';
import { PaychiError } from '../errors.ts';
import { newOrderRef } from '../ref.ts';
import type { Order } from '../types.ts';
import type { OrderService } from '../services/orders.ts';
import type { UserService } from '../services/users.ts';
import { parseBankSms } from './sms.ts';
import { toBankTxn, toPayment, type BankTransaction, type Payment } from './types.ts';
import { bookLedger, type LedgerLine, type LedgerMeta } from './ledger.ts';

export interface DepositInput {
  source: BankTransaction['source'];
  /** Raw SMS or statement line; parsed when amountMinor is not given. */
  text?: string | null;
  amountMinor?: number | null;
  cardId?: string | null;
  occurredAt?: Date;
}

export type DepositOutcome =
  | { kind: 'matched'; txn: BankTransaction; payment: Payment; order: Order | null }
  /**
   * Money arrived for a payment whose order can't take it any more (cancelled, rejected, already paid).
   * With wallet.orphansToWallet it was put in the customer's wallet (walletRef); otherwise refund or reuse it.
   */
  | { kind: 'orphaned'; txn: BankTransaction; payment: Payment; order: Order | null; walletRef?: string | null }
  | { kind: 'unmatched'; txn: BankTransaction; reason: 'no_payment' | 'ambiguous' | 'unreadable' };

export interface Balance { account: string; currency: string; amountMinor: number }

/** What the gateway needs from the Paychi Wallet (wired by createPaychi). */
export interface WalletHook {
  /** Adds money to a wallet inside the caller's transaction. Returns the wallet entry ref, or null if already done. */
  creditInTx(q: Queryable, input: {
    userId: number; currency: string; amountMinor: number; demoMinor?: number; kind: 'topup' | 'refund';
    idemKey: string; paymentId?: number | null; orderId?: number | null; note?: string | null; actor?: string | null;
    /** Ledger account the real money sits in now (card:mellat1, customers, ...). */
    from: string;
  }): Promise<string | null>;
}

export const newPaymentRef = () => newOrderRef().replace(/^PC-/, 'PY-');

/** Used only in demo mode when no real card is configured. */
export const DEMO_CARD: GatewayCard = {
  id: 'demo', bank: { en: 'Demo bank', fa: 'بانک آزمایشی' }, number: '0000000000000000',
  holder: 'Paychi (demo)', enabled: true, smsHints: [],
};

/**
 * Payment Gateway: the shared money-in layer for every Paychi product.
 *
 * Card-to-card: each payment gets a unique amount on one of Paychi's cards,
 * deposits seen in bank SMS or statements are matched to it, and the order is
 * marked paid without an operator. Anything that doesn't match exactly goes to
 * an operator. Every rial in and every USDT moved to the broker is recorded in
 * a double-entry ledger.
 */
export class GatewayService {
  private wallet: WalletHook | null = null;

  constructor(
    private db: Db,
    private config: PaychiConfig,
    private orders: OrderService,
    private users: UserService,
  ) {
    orders.setPaymentAllocator((order, method, amount, deadline) => this.allocateForOrder(order, method, amount, deadline));
    orders.onEvent(async e => {
      if (e.to === 'paid' && e.actor.type === 'operator') await this.settleByOperator(e.order.id, e.actor.userId!);
      // Paid some other way (wallet, another card payment): a card amount still reserved for it is free again.
      if (e.to === 'paid') await this.cancelOpen(e.order.id);
      else if (['cancelled', 'rejected', 'quoted'].includes(e.to)) await this.cancelOpen(e.order.id);
      else if (e.to === 'awaiting_payment' && e.from === 'payment_submitted' && e.order.payDeadline) {
        await this.db.query(`UPDATE payments SET expires_at = $2 WHERE order_id = $1 AND status = 'pending'`, [e.order.id, e.order.payDeadline]);
      }
    });
  }

  attachWallet(wallet: WalletHook): void {
    this.wallet = wallet;
  }

  get cards(): GatewayCard[] {
    const real = this.config.gateway.cards;
    return this.demo && !real.some(c => c.enabled) ? [...real, DEMO_CARD] : real;
  }

  /** Demo payments are on for someone: nothing they do moves real money. */
  get demo(): boolean {
    return this.config.gateway.demo;
  }

  /** Demo payments for everyone (a pure demo site), not just staff. */
  get demoForEveryone(): boolean {
    return this.config.gateway.demo && this.config.gateway.demoFor === 'everyone';
  }

  /** Whether this caller may use demo payments. */
  demoFor(isStaff: boolean): boolean {
    return this.demoForEveryone || (this.config.gateway.demo && isStaff);
  }

  card(id: string | null): GatewayCard | null {
    return this.cards.find(c => c.id === id) ?? null;
  }

  // ---------- card-to-card allocation ----------

  /**
   * Reserves a unique amount on a card for an order. Returns null when the method
   * isn't card-to-card or no cards are configured (the old receipt-only flow).
   */
  async allocateForOrder(order: Order, method: PaymentMethodConfig, baseAmountMinor: number, deadline: Date): Promise<{ amountMinor: number; release: () => Promise<void> } | null> {
    if (method.type !== 'card_to_card' || method.currency !== 'IRR') return null;
    if (!this.cards.some(c => c.enabled)) return null;
    await this.cancelOpen(order.id);
    const payment = await this.reserveOnCard({ purpose: 'order', orderId: order.id, userId: order.userId, methodId: method.id, baseAmountMinor, deadline });
    return {
      amountMinor: payment.amountMinor,
      release: async () => { await this.db.query(`UPDATE payments SET status = 'cancelled' WHERE id = $1 AND status = 'pending'`, [payment.id]); },
    };
  }

  /**
   * Opens a card-to-card payment with a unique amount on one of Paychi's cards, for an order
   * or a wallet top-up. Throws method_unavailable when no card has room.
   */
  async reserveOnCard(input: { purpose: Payment['purpose']; orderId: number | null; userId: number; methodId: string; baseAmountMinor: number; deadline: Date }): Promise<Payment> {
    const { baseAmountMinor } = input;
    const cards = this.cards.filter(c => c.enabled);
    if (!cards.length) throw new PaychiError('method_unavailable', 'no card configured');
    await this.expireStale();

    const today = await this.receivedToday();
    const usable = cards
      .filter(c => c.dailyLimit === undefined || (today.get(c.id) ?? 0) + baseAmountMinor <= c.dailyLimit)
      .sort((a, b) => (today.get(a.id) ?? 0) - (today.get(b.id) ?? 0));
    const { uniqueStep, uniqueSlots } = this.config.gateway;

    for (const card of usable) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { rows } = await this.db.query<{ amount_minor: number }>(
          `SELECT amount_minor FROM payments WHERE status = 'pending' AND card_id = $1 AND amount_minor > $2 AND amount_minor <= $3`,
          [card.id, baseAmountMinor, baseAmountMinor + uniqueSlots * uniqueStep],
        );
        const taken = new Set(rows.map(r => Number(r.amount_minor)));
        const free: number[] = [];
        for (let slot = 1; slot <= uniqueSlots; slot++) if (!taken.has(baseAmountMinor + slot * uniqueStep)) free.push(slot);
        if (!free.length) break;
        const amountMinor = baseAmountMinor + free[randomInt(free.length)]! * uniqueStep;
        try {
          const { rows: [row] } = await this.db.query(
            `INSERT INTO payments (ref, purpose, order_id, user_id, provider, method_id, status, base_amount_minor, amount_minor, currency, card_id, expires_at)
             VALUES ($1, $2, $3, $4, 'card_to_card', $5, 'pending', $6, $7, 'IRR', $8, $9) RETURNING *`,
            [newPaymentRef(), input.purpose, input.orderId, input.userId, input.methodId, baseAmountMinor, amountMinor, card.id, input.deadline],
          );
          return toPayment(row!);
        } catch (err: any) {
          if (err?.code !== '23505') throw err; // someone took the slot at the same moment: try another
        }
      }
    }
    throw new PaychiError('method_unavailable', 'no card has a free amount slot or room under its daily limit');
  }

  /** The payment currently open for an order, with the card the customer should pay to. */
  async openForOrder(orderId: number): Promise<{ payment: Payment; card: GatewayCard | null } | null> {
    const { rows } = await this.db.query(`SELECT * FROM payments WHERE order_id = $1 AND status = 'pending' ORDER BY id DESC LIMIT 1`, [orderId]);
    if (!rows[0]) return null;
    const payment = toPayment(rows[0]);
    return { payment, card: this.card(payment.cardId) };
  }

  async payment(ref: string): Promise<Payment> {
    const { rows } = await this.db.query('SELECT * FROM payments WHERE ref = $1', [ref.trim().toUpperCase()]);
    if (!rows[0]) throw new PaychiError('not_found', ref);
    return toPayment(rows[0]);
  }

  /** The order was paid with a demo (test) payment: no money was received. */
  async isDemoPaid(orderId: number): Promise<boolean> {
    const { rows } = await this.db.query(`SELECT 1 FROM payments WHERE order_id = $1 AND status = 'verified' AND verified_by = 'demo' LIMIT 1`, [orderId]);
    return rows.length > 0;
  }

  async paymentsForOrder(orderId: number): Promise<Payment[]> {
    const { rows } = await this.db.query('SELECT * FROM payments WHERE order_id = $1 ORDER BY id DESC', [orderId]);
    return rows.map(toPayment);
  }

  /** Frees amount slots whose window and grace period have passed. */
  async expireStale(now = new Date()): Promise<number> {
    const { rows } = await this.db.query(
      `UPDATE payments SET status = 'expired' WHERE status = 'pending' AND expires_at + make_interval(mins => $2) < $1 RETURNING id`,
      [now, this.config.gateway.graceMinutes],
    );
    return rows.length;
  }

  private async cancelOpen(orderId: number): Promise<void> {
    await this.db.query(`UPDATE payments SET status = 'cancelled' WHERE order_id = $1 AND status = 'pending'`, [orderId]);
  }

  private async receivedToday(): Promise<Map<string, number>> {
    const { rows } = await this.db.query<{ account: string; total: number }>(
      `SELECT account, sum(amount_minor)::bigint AS total FROM ledger_entries
       WHERE account LIKE 'card:%' AND currency = 'IRR' AND amount_minor > 0 AND created_at >= date_trunc('day', now())
       GROUP BY account`,
    );
    return new Map(rows.map(r => [r.account.slice(5), Number(r.total)]));
  }

  // ---------- deposits ----------

  /** Card a message belongs to, from the digits in it. */
  private cardFromHints(hints: string[]): string | null {
    const hit = this.cards.filter(c => c.smsHints.some(h => hints.includes(h.slice(-4))) || hints.includes(c.number.slice(-4)));
    return hit.length === 1 ? hit[0]!.id : null;
  }

  /**
   * Stores a deposit (bank SMS, statement line or operator entry). Safe to call
   * twice with the same message: duplicates are ignored. Matching happens in
   * processNew so that the process that notifies customers does it.
   */
  async recordDeposit(input: DepositInput): Promise<{ txn: BankTransaction; duplicate: boolean }> {
    const occurredAt = input.occurredAt ?? new Date();
    const text = input.text?.trim().slice(0, 2000) || null;
    let amount = input.amountMinor ?? null;
    let cardId = input.cardId && this.card(input.cardId) ? input.cardId : null;
    let note: string | null = null;
    if (amount === null && text) {
      const parsed = parseBankSms(text);
      if (parsed) {
        amount = parsed.amountMinor;
        cardId ??= this.cardFromHints(parsed.hints);
      } else note = 'could not read a deposit amount';
    }
    if (amount !== null && (!Number.isSafeInteger(amount) || amount <= 0)) throw new PaychiError('invalid_input', 'amount must be a positive number of rials');
    // Same SMS forwarded twice → same fingerprint. Operator entries are unique per minute.
    const fingerprint = createHash('sha256')
      .update(text ? `${input.source}|${text}` : `${input.source}|${cardId}|${amount}|${occurredAt.toISOString().slice(0, 16)}`)
      .digest('hex');
    const { rows } = await this.db.query(
      `INSERT INTO bank_transactions (source, card_id, amount_minor, occurred_at, raw, fingerprint, status, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (fingerprint) DO NOTHING RETURNING *`,
      [input.source, cardId, amount ?? 0, occurredAt, text, fingerprint, 'new', note],
    );
    if (rows[0]) return { txn: toBankTxn(rows[0]), duplicate: false };
    const { rows: existing } = await this.db.query('SELECT * FROM bank_transactions WHERE fingerprint = $1', [fingerprint]);
    return { txn: toBankTxn(existing[0]!), duplicate: true };
  }

  /** Matches every deposit not looked at yet. Call often (the bot does every few seconds). */
  async processNew(): Promise<DepositOutcome[]> {
    await this.expireStale();
    const { rows } = await this.db.query(`SELECT * FROM bank_transactions WHERE status = 'new' ORDER BY id LIMIT 100`);
    const out: DepositOutcome[] = [];
    for (const r of rows) out.push(await this.match(toBankTxn(r)));
    return out;
  }

  private async match(txn: BankTransaction): Promise<DepositOutcome> {
    if (!txn.amountMinor) return { kind: 'unmatched', txn: await this.setTxn(txn.id, 'unmatched', null, txn.note ?? 'could not read a deposit amount'), reason: 'unreadable' };
    const { rows } = await this.db.query(
      `SELECT * FROM payments
       WHERE status = 'pending' AND provider = 'card_to_card' AND currency = $1 AND amount_minor = $2
         AND ($3::text IS NULL OR card_id = $3)
         AND created_at <= $4::timestamptz + interval '10 minutes'
         AND expires_at + make_interval(mins => $5) >= $4::timestamptz`,
      [txn.currency, txn.amountMinor, txn.cardId, txn.occurredAt, this.config.gateway.graceMinutes],
    );
    if (rows.length !== 1) {
      const reason = rows.length ? 'ambiguous' : 'no_payment';
      const updated = await this.setTxn(txn.id, 'unmatched', null, reason === 'ambiguous' ? 'more than one payment has this amount' : 'no open payment has this amount');
      return { kind: 'unmatched', txn: updated, reason };
    }
    return this.settle(toPayment(rows[0]!), txn, `bank:${txn.id}`);
  }

  /** Operator: this deposit belongs to that order (or payment). */
  async assign(txnId: number, ref: string, operatorId: number): Promise<DepositOutcome> {
    await this.users.assertStaff(operatorId);
    const txn = await this.txn(txnId);
    if (txn.status === 'matched') throw new PaychiError('invalid_transition', 'deposit already matched');
    if (!txn.amountMinor) throw new PaychiError('invalid_input', 'deposit has no amount; record it again with the amount');
    let payment: Payment;
    if (/^PY-/i.test(ref.trim())) payment = await this.payment(ref);
    else {
      const order = await this.orders.get(ref);
      const open = await this.openForOrder(order.id);
      if (open) payment = open.payment;
      else {
        // The window ran out or the order never had one: open a record so the ledger has something to point at.
        const { rows: [row] } = await this.db.query(
          `INSERT INTO payments (ref, purpose, order_id, user_id, provider, method_id, status, base_amount_minor, amount_minor, currency, card_id, expires_at)
           VALUES ($1, 'order', $2, $3, 'card_to_card', $4, 'pending', $5, $5, $6, $7, now()) RETURNING *`,
          [newPaymentRef(), order.id, order.userId, order.paymentMethodId, txn.amountMinor, txn.currency, txn.cardId],
        );
        payment = toPayment(row!);
      }
    }
    if (payment.status === 'verified') throw new PaychiError('invalid_transition', 'payment already verified');
    if (payment.status !== 'pending') await this.db.query(`UPDATE payments SET status = 'pending' WHERE id = $1`, [payment.id]);
    return this.settle({ ...payment, status: 'pending' }, txn, `operator:${operatorId}`, `matched by operator ${operatorId}`);
  }

  async ignore(txnId: number, operatorId: number, note: string): Promise<BankTransaction> {
    await this.users.assertStaff(operatorId);
    const txn = await this.txn(txnId);
    if (txn.status === 'matched') throw new PaychiError('invalid_transition', 'deposit already matched');
    return this.setTxn(txnId, 'ignored', null, `${note.trim().slice(0, 200) || 'ignored'} (operator ${operatorId})`);
  }

  async unmatched(limit = 20): Promise<BankTransaction[]> {
    const { rows } = await this.db.query(`SELECT * FROM bank_transactions WHERE status = 'unmatched' ORDER BY id DESC LIMIT $1`, [limit]);
    return rows.map(toBankTxn);
  }

  async txn(id: number): Promise<BankTransaction> {
    const { rows } = await this.db.query('SELECT * FROM bank_transactions WHERE id = $1', [id]);
    if (!rows[0]) throw new PaychiError('not_found', `deposit ${id}`);
    return toBankTxn(rows[0]);
  }

  private async setTxn(id: number, status: BankTransaction['status'], paymentId: number | null, note: string | null, q: Queryable = this.db): Promise<BankTransaction> {
    const { rows } = await q.query('UPDATE bank_transactions SET status = $2, payment_id = $3, note = $4 WHERE id = $1 RETURNING *', [id, status, paymentId, note]);
    return toBankTxn(rows[0]!);
  }

  /** Marks the payment verified, books the money, then marks the order paid (or fills the wallet). */
  private async settle(payment: Payment, txn: BankTransaction, verifiedBy: string, note?: string): Promise<DepositOutcome> {
    const topUp = payment.purpose === 'wallet_topup';
    if (topUp && !this.wallet) throw new Error('wallet top-up settled with no wallet attached');
    const settled = await this.db.transaction(async tx => {
      const { rows } = await tx.query(
        `UPDATE payments SET status = 'verified', verified_at = now(), verified_by = $2 WHERE id = $1 AND status = 'pending' RETURNING *`,
        [payment.id, verifiedBy],
      );
      if (!rows[0]) throw new PaychiError('invalid_transition', 'payment changed concurrently');
      const amount = txn.amountMinor;
      const account = `card:${txn.cardId ?? payment.cardId ?? 'unknown'}`;
      if (topUp) {
        // The customer gets exactly what arrived (the unique amount included).
        await this.wallet!.creditInTx(tx, {
          userId: payment.userId!, currency: payment.currency, amountMinor: amount, kind: 'topup', idemKey: `topup:${payment.id}`,
          paymentId: payment.id, note: note ?? null, actor: verifiedBy, from: account,
        });
      } else {
        await this.book(tx, `pay:${payment.ref}`, [
          { account, amountMinor: amount, currency: payment.currency },
          { account: 'customers', amountMinor: -amount, currency: payment.currency },
        ], { paymentId: payment.id, actor: verifiedBy, note: note ?? null });
      }
      const t = await this.setTxn(txn.id, 'matched', payment.id, note ?? null, tx);
      return { payment: toPayment(rows[0]), txn: t };
    });
    if (topUp || !payment.orderId) return { kind: 'matched', txn: settled.txn, payment: settled.payment, order: null };
    const order = await this.orders.confirmPaidByGateway(payment.orderId, `${settled.payment.ref} ${verifiedBy}`);
    const fresh = await this.orders.getById(payment.orderId);
    if (order) return { kind: 'matched', txn: settled.txn, payment: settled.payment, order: fresh };
    // The order can't take the money any more: keep it for the customer in their wallet.
    let walletRef: string | null = null;
    if (this.wallet && this.config.wallet.enabled && this.config.wallet.orphansToWallet && payment.userId
      && this.config.wallet.currencies.includes(payment.currency)) {
      walletRef = await this.db.transaction(tx => this.wallet!.creditInTx(tx, {
        userId: payment.userId!, currency: payment.currency, amountMinor: settled.txn.amountMinor, kind: 'refund',
        idemKey: `orphan:${payment.id}`, paymentId: payment.id, orderId: payment.orderId,
        note: `paid after ${fresh.ref} was ${fresh.status}`, actor: verifiedBy, from: 'customers',
      }));
    }
    return { kind: 'orphaned', txn: settled.txn, payment: settled.payment, order: fresh, walletRef };
  }

  /** An operator confirmed the receipt by hand: close the open payment and book the rial. */
  private async settleByOperator(orderId: number, operatorId: number): Promise<void> {
    const open = await this.openForOrder(orderId);
    if (!open) return;
    await this.db.transaction(async tx => {
      const { rows } = await tx.query(
        `UPDATE payments SET status = 'verified', verified_at = now(), verified_by = $2 WHERE id = $1 AND status = 'pending' RETURNING id`,
        [open.payment.id, `operator:${operatorId}`],
      );
      if (!rows[0]) return;
      await this.book(tx, `pay:${open.payment.ref}`, [
        { account: `card:${open.payment.cardId}`, amountMinor: open.payment.amountMinor, currency: open.payment.currency },
        { account: 'customers', amountMinor: -open.payment.amountMinor, currency: open.payment.currency },
      ], { paymentId: open.payment.id, actor: `operator:${operatorId}`, note: 'receipt confirmed by operator' });
    });
  }

  // ---------- demo ----------

  /**
   * Demo mode: pays the customer's open order without money. The payment is marked
   * verified by "demo" and nothing is booked in the ledger.
   */
  async demoPay(ref: string, userId: number): Promise<Order> {
    if (!this.demoFor(await this.users.isStaff(userId))) throw new PaychiError('forbidden', 'demo payments are off for this user');
    const order = await this.orders.getForUser(ref, userId);
    if (order.status !== 'awaiting_payment' && order.status !== 'payment_submitted') throw new PaychiError('invalid_transition');
    // Demo money never touches the ledger or a card's daily limit, even when a real card was reserved.
    const open = await this.openForOrder(order.id);
    if (open) {
      await this.db.query(`UPDATE payments SET status = 'verified', verified_at = now(), verified_by = 'demo' WHERE id = $1 AND status = 'pending'`, [open.payment.id]);
    } else {
      const method = this.config.paymentMethods.find(m => m.id === order.paymentMethodId);
      await this.db.query(
        `INSERT INTO payments (ref, purpose, order_id, user_id, provider, method_id, status, base_amount_minor, amount_minor, currency, expires_at, verified_at, verified_by)
         VALUES ($1, 'order', $2, $3, $4, $5, 'verified', $6, $6, $7, now(), now(), 'demo')`,
        [newPaymentRef(), order.id, order.userId, `demo_${method?.type ?? 'manual'}`, order.paymentMethodId, order.payAmountMinor ?? 0, order.payCurrency ?? 'IRR'],
      );
    }
    await this.orders.confirmPaidByGateway(order.id, 'DEMO payment: no money received');
    return this.orders.getById(order.id);
  }

  // ---------- treasury ----------

  private book(q: Queryable, groupId: string, lines: LedgerLine[], meta: LedgerMeta = {}): Promise<void> {
    return bookLedger(q, groupId, lines, meta);
  }

  /** Rial left a card and became USDT at the exchange. */
  async recordConversion(operatorId: number, input: { cardId: string; rialMinor: number; usdtMinor: number; note?: string }): Promise<void> {
    await this.users.assertStaff(operatorId);
    if (!this.card(input.cardId)) throw new PaychiError('invalid_input', `unknown card ${input.cardId}`);
    if (!(input.rialMinor > 0) || !(input.usdtMinor > 0)) throw new PaychiError('invalid_input', 'amounts must be positive');
    await this.db.transaction(tx => this.book(tx, `fx:${Date.now()}:${randomInt(1e6)}`, [
      { account: `card:${input.cardId}`, amountMinor: -input.rialMinor, currency: 'IRR' },
      { account: 'fx', amountMinor: input.rialMinor, currency: 'IRR' },
      { account: 'fx', amountMinor: -input.usdtMinor, currency: 'USDT' },
      { account: 'exchange', amountMinor: input.usdtMinor, currency: 'USDT' },
    ], { actor: `operator:${operatorId}`, note: input.note ?? null }));
  }

  /** USDT sent on-chain between Paychi's accounts (exchange → hotlever, etc.). */
  async recordTransfer(operatorId: number, input: { from: string; to: string; usdtMinor: number; txHash?: string | null; note?: string }): Promise<void> {
    await this.users.assertStaff(operatorId);
    const valid = /^[a-z0-9_:]+$/;
    if (!valid.test(input.from) || !valid.test(input.to) || input.from === input.to) throw new PaychiError('invalid_input', 'bad account');
    if (!(input.usdtMinor > 0)) throw new PaychiError('invalid_input', 'amount must be positive');
    await this.db.transaction(tx => this.book(tx, `xfer:${Date.now()}:${randomInt(1e6)}`, [
      { account: input.from, amountMinor: -input.usdtMinor, currency: 'USDT' },
      { account: input.to, amountMinor: input.usdtMinor, currency: 'USDT' },
    ], { actor: `operator:${operatorId}`, note: input.note ?? null, txHash: input.txHash ?? null }));
  }

  /** Every account's balance. `customers` is negative: what customers have paid in. */
  async balances(): Promise<Balance[]> {
    const { rows } = await this.db.query<{ account: string; currency: string; total: number }>(
      // Customers' wallets are summed into one line: "wallets" (negative = what Paychi owes them).
      `SELECT CASE WHEN account LIKE 'wallet:%' THEN 'wallets' ELSE account END AS account, currency, sum(amount_minor)::bigint AS total
       FROM ledger_entries GROUP BY 1, currency HAVING sum(amount_minor) <> 0 ORDER BY 1, currency`,
    );
    return rows.map(r => ({ account: r.account, currency: r.currency, amountMinor: Number(r.total) }));
  }
}
