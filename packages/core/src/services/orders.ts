import type { Db, Queryable } from '../db/db.ts';
import type { PaychiConfig, PaymentMethodConfig } from '../config.ts';
import { computeFee, quoteMethods, type MethodQuote, type RateLookup } from '../fees.ts';
import { extractUrls, hostOf } from '../links.ts';
import { toAttachment, toOrder, toOrderMessage } from '../mappers.ts';
import { newOrderRef, normalizeRef } from '../ref.ts';
import { randomBytes } from 'node:crypto';
import { canTransition, USER_CANCELLABLE, type OrderStatus } from '../status.ts';
import type { SecretBox } from '../crypto.ts';
import { PaychiError } from '../errors.ts';
import { convertMinor, normalizeCurrency, roundUp } from '../money.ts';
import type { Attachment, FileInput, Order, OrderEvent, OrderMessage } from '../types.ts';
import type { DetectedPrice } from '../pricing/extract.ts';
import type { CatalogService } from './catalog.ts';
import type { RateService } from './rates.ts';
import type { UserService } from './users.ts';

type Actor = OrderEvent['actor'];
export type OrderListener = (event: OrderEvent) => void | Promise<void>;
/** Reserves the exact amount to pay (the Payment Gateway gives card-to-card payments a unique amount). */
export type PaymentAllocator = (order: Order, method: PaymentMethodConfig, amountMinor: number, deadline: Date) =>
  Promise<{ amountMinor: number; release: () => Promise<void> } | null>;

/** Takes an order's price out of the customer's Paychi Wallet; release() puts it back if the order can't be paid. */
export type WalletPayer = (order: Order, method: PaymentMethodConfig, amountMinor: number) =>
  Promise<{ note: string; release: () => Promise<void> }>;
/** The customer's spendable wallet balance in one currency, and the wallet payment methods. */
export interface WalletQuoter {
  methods(): PaymentMethodConfig[];
  balance(userId: number, currency: string): Promise<number>;
}

export interface CustomOrderInput {
  details: string;
  /** Plan the customer picked from the site's plan list, e.g. "Plus · monthly". */
  planName?: string | null;
  link?: string | null;
  itemAmountMinor?: number | null;
  itemCurrency?: string | null;
  credentials?: string | null;
  files?: FileInput[];
}

export interface CatalogOrderInput {
  productId: number;
  variantId?: number | null;
  details?: string;
  credentials?: string | null;
}

export interface QuotePreview {
  itemAmountMinor: number;
  itemCurrency: string;
  feeMinor: number;
  feeBreakdown: { id: string; minor: number }[];
  totalMinor: number;
  methods: MethodQuote[];
}

const MAX_TEXT = 4000;

export class OrderService {
  private listeners: OrderListener[] = [];
  private allocator: PaymentAllocator | null = null;
  private walletPayer: WalletPayer | null = null;
  private walletQuoter: WalletQuoter | null = null;

  constructor(
    private db: Db,
    private config: PaychiConfig,
    private users: UserService,
    private catalog: CatalogService,
    private rates: RateService,
    private secrets: SecretBox | null,
  ) {}

  /** Subscribe to every status change (used by bots to notify users and operators). */
  onEvent(listener: OrderListener): () => void {
    this.listeners.push(listener);
    return () => { this.listeners = this.listeners.filter(l => l !== listener); };
  }

  setPaymentAllocator(allocator: PaymentAllocator | null): void {
    this.allocator = allocator;
  }

  /** The Paychi Wallet plugs in here so "pay from wallet" is one more way to pay at the payment step. */
  setWallet(quoter: WalletQuoter | null, payer: WalletPayer | null): void {
    this.walletQuoter = quoter;
    this.walletPayer = payer;
  }

  // ---------- intake ----------

  async createCustom(userId: number, input: CustomOrderInput): Promise<Order> {
    const details = input.details.trim().slice(0, MAX_TEXT);
    const link = input.link?.trim() || extractUrls(details)[0] || null;
    if (!details && !link) throw new PaychiError('invalid_input', 'details or link required');
    const host = link ? hostOf(link) : null;
    const product = host ? await this.catalog.matchHost(host) : null;
    const title = product?.nameEn ?? host ?? details.split('\n')[0]!.slice(0, 60);
    const currency = input.itemCurrency ? normalizeCurrency(input.itemCurrency) : null;

    const planName = input.planName?.trim().slice(0, 60) || null;
    // A plan we've already paid for (or an operator approved) at this exact price is quoted right away.
    const verified = product && planName && input.itemAmountMinor && currency
      ? (await this.catalog.variants(product.id)).find(v => v.verified && v.labelEn.toLowerCase() === planName.toLowerCase()
          && v.amountMinor === input.itemAmountMinor && v.currency === currency)
      : undefined;
    const order = await this.insert(userId, {
      kind: 'custom', title: planName ? `${title} · ${planName}` : title, plan_name: planName, link, details, merchant_host: host,
      product_id: product?.id ?? null, variant_id: verified?.id ?? null,
      item_amount_minor: input.itemAmountMinor ?? null, item_currency: currency,
    }, input.credentials, input.files?.map(f => ({ ...f, kind: 'invoice' as const })));
    return this.maybeAutoQuote(order, !!verified);
  }

  async createFromCatalog(userId: number, input: CatalogOrderInput): Promise<Order> {
    const product = await this.catalog.product(input.productId);
    if (!product.active) throw new PaychiError('invalid_input', 'product not available');
    const variant = input.variantId ? await this.catalog.variant(input.variantId) : null;
    if (variant && variant.productId !== product.id) throw new PaychiError('invalid_input', 'variant mismatch');
    const order = await this.insert(userId, {
      kind: 'catalog',
      title: variant ? `${product.nameEn} · ${variant.labelEn}` : product.nameEn,
      link: null,
      details: (input.details ?? '').trim().slice(0, MAX_TEXT),
      merchant_host: product.merchantHosts[0] ?? null,
      product_id: product.id,
      variant_id: variant?.id ?? null,
      item_amount_minor: variant?.amountMinor ?? null,
      item_currency: variant?.currency ?? null,
      plan_name: variant?.labelEn ?? null,
    }, input.credentials);
    return this.maybeAutoQuote(order, !!variant?.verified);
  }

  private async insert(
    userId: number,
    fields: Record<string, unknown>,
    credentials?: string | null,
    files?: (FileInput & { kind: Attachment['kind'] })[],
  ): Promise<Order> {
    const order = await this.db.transaction(async tx => {
      let row: Record<string, unknown> | undefined;
      for (let attempt = 0; !row; attempt++) {
        const cols = ['ref', 'user_id', 'status', 'has_credentials', ...Object.keys(fields)];
        const vals = [newOrderRef(), userId, 'submitted', !!credentials?.trim(), ...Object.values(fields)];
        const ph = vals.map((_, i) => `$${i + 1}`).join(', ');
        try {
          ({ rows: [row] } = await tx.query(`INSERT INTO orders (${cols.join(', ')}) VALUES (${ph}) RETURNING *`, vals));
        } catch (err: any) {
          if (err?.code !== '23505' || attempt > 4) throw err; // ref collision: retry
        }
      }
      const o = toOrder(row);
      if (credentials?.trim()) await this.storeSecret(tx, o, credentials.trim());
      for (const f of files ?? []) await this.addAttachment(tx, o.id, f.kind, f);
      await this.logEvent(tx, o.id, null, 'submitted', { type: 'user', userId });
      return o;
    });
    await this.emit({ order, from: null, to: 'submitted', actor: { type: 'user', userId } });
    return order;
  }

  // ---------- quoting ----------

  /** What the system would charge, without changing the order. */
  async preview(itemAmountMinor: number, itemCurrency: string, categoryId?: string | null, feeOverrideMinor?: number): Promise<QuotePreview> {
    const currency = normalizeCurrency(itemCurrency);
    const lookup = await this.rates.lookup();
    const fee = feeOverrideMinor !== undefined
      ? { feeMinor: feeOverrideMinor, breakdown: [{ id: 'manual', minor: feeOverrideMinor }], totalMinor: itemAmountMinor + feeOverrideMinor }
      : computeFee(this.config, itemAmountMinor, currency, lookup, categoryId);
    if (!fee) throw new PaychiError('rate_missing', `no rate between ${currency} and ${this.config.baseCurrency}`);
    return {
      itemAmountMinor, itemCurrency: currency, feeMinor: fee.feeMinor, feeBreakdown: fee.breakdown, totalMinor: fee.totalMinor,
      methods: quoteMethods(this.config, fee.totalMinor, currency, lookup),
    };
  }

  async previewFor(order: Order): Promise<QuotePreview | null> {
    if (!order.itemAmountMinor || !order.itemCurrency) return null;
    const categoryId = order.productId ? (await this.catalog.product(order.productId)).categoryId : null;
    return this.preview(order.itemAmountMinor, order.itemCurrency, categoryId);
  }

  private async maybeAutoQuote(order: Order, verifiedPrice = false): Promise<Order> {
    if ((this.config.quoteMode !== 'auto' && !verifiedPrice) || !order.itemAmountMinor || !order.itemCurrency) return order;
    try {
      const p = await this.previewFor(order);
      if (!p || !p.methods.some(m => m.available || m.reason === 'no_card')) return order;
      return await this.applyQuote(order, p, null, { type: 'system' });
    } catch (err) {
      if (err instanceof PaychiError && err.code === 'rate_missing') return order;
      throw err;
    }
  }

  /** Operator sets (or changes) the price. Fee is computed unless overridden. */
  async setQuote(ref: string, operatorId: number, input: { itemAmountMinor: number; itemCurrency: string; feeMinor?: number; note?: string | null }): Promise<Order> {
    await this.users.assertStaff(operatorId);
    const order = await this.get(ref);
    if (input.itemAmountMinor <= 0) throw new PaychiError('invalid_input', 'amount must be positive');
    const categoryId = order.productId ? (await this.catalog.product(order.productId)).categoryId : null;
    const p = await this.preview(input.itemAmountMinor, input.itemCurrency, categoryId, input.feeMinor);
    const quoted = await this.applyQuote(order, p, input.note ?? null, { type: 'operator', userId: operatorId });
    // The operator has checked this plan's price: remember it for the next customer.
    if (order.planName && order.merchantHost) {
      const productId = order.productId ?? await this.catalog.productForHost(order.merchantHost);
      await this.catalog.upsertPlan(productId, order.planName, p.itemAmountMinor, p.itemCurrency, true);
      if (!order.productId) await this.db.query('UPDATE orders SET product_id = $2 WHERE id = $1', [order.id, productId]);
    }
    return quoted;
  }

  private async applyQuote(order: Order, p: QuotePreview, note: string | null, actor: Actor): Promise<Order> {
    return this.transition(order, 'quoted', actor, note, {
      item_amount_minor: p.itemAmountMinor, item_currency: p.itemCurrency, fee_minor: p.feeMinor, total_minor: p.totalMinor,
      quote_note: note, payment_method_id: null, pay_amount_minor: null, pay_currency: null, fx_rate: null, pay_deadline: null,
    });
  }

  /** Payment options for a quoted order, priced at current rates. */
  async paymentOptions(ref: string, userId: number): Promise<MethodQuote[]> {
    const order = await this.getForUser(ref, userId);
    if (!order.totalMinor || !order.itemCurrency) return [];
    const demo = this.config.gateway.demo && (this.config.gateway.demoFor === 'everyone' || await this.users.isStaff(userId));
    const rates = await this.rates.lookup();
    const methods = quoteMethods(this.config, order.totalMinor, order.itemCurrency, rates, demo);
    return [...await this.walletOptions(userId, order.totalMinor, order.itemCurrency, rates), ...methods];
  }

  /** "Pay from wallet": priced like the rial methods, available when the balance covers it. */
  private async walletOptions(userId: number, totalMinor: number, itemCurrency: string, rates: RateLookup): Promise<MethodQuote[]> {
    if (!this.walletQuoter || !this.config.wallet.enabled) return [];
    const out: MethodQuote[] = [];
    for (const method of this.walletQuoter.methods()) {
      const rate = method.currency === itemCurrency ? 1 : rates(itemCurrency, method.currency);
      const balanceMinor = await this.walletQuoter.balance(userId, method.currency);
      if (rate === undefined) { out.push({ method, available: false, reason: 'rate_missing', balanceMinor }); continue; }
      const pay = roundUp(convertMinor(totalMinor, itemCurrency, method.currency, rate), method.roundTo);
      out.push(balanceMinor >= pay
        ? { method, available: true, payAmountMinor: pay, rate, balanceMinor }
        : { method, available: false, reason: 'insufficient_balance', payAmountMinor: pay, rate, balanceMinor });
    }
    return out;
  }

  async choosePaymentMethod(ref: string, userId: number, methodId: string): Promise<Order> {
    const order = await this.getForUser(ref, userId);
    if (order.status !== 'quoted' && order.status !== 'awaiting_payment') throw new PaychiError('invalid_transition');
    const option = (await this.paymentOptions(ref, userId)).find(m => m.method.id === methodId);
    if (!option?.available) throw new PaychiError(option?.reason === 'insufficient_balance' ? 'insufficient_balance' : 'method_unavailable', methodId);
    if (option.method.type === 'wallet') return this.payFromWallet(order, option, userId);
    const deadline = new Date(Date.now() + this.config.paymentWindowMinutes * 60_000);
    const reserved = this.allocator ? await this.allocator(order, option.method, option.payAmountMinor!, deadline) : null;
    try {
      return await this.transition(order, 'awaiting_payment', { type: 'user', userId }, null, {
        payment_method_id: methodId, pay_amount_minor: reserved?.amountMinor ?? option.payAmountMinor, pay_currency: option.method.currency,
        fx_rate: option.rate, pay_deadline: deadline,
      });
    } catch (err) {
      await reserved?.release();
      throw err;
    }
  }

  /** Takes the price from the wallet, then marks the order paid in one go. */
  private async payFromWallet(order: Order, option: MethodQuote, userId: number): Promise<Order> {
    if (!this.walletPayer) throw new PaychiError('method_unavailable', option.method.id);
    const amount = option.payAmountMinor!;
    const taken = await this.walletPayer(order, option.method, amount);
    try {
      const awaiting = await this.transition(order, 'awaiting_payment', { type: 'user', userId }, null, {
        payment_method_id: option.method.id, pay_amount_minor: amount, pay_currency: option.method.currency, fx_rate: option.rate, pay_deadline: new Date(),
      });
      return await this.transition(awaiting, 'paid', { type: 'system' }, taken.note);
    } catch (err) {
      await taken.release();
      throw err;
    }
  }

  /**
   * The Payment Gateway saw the money arrive. Returns the paid order, or null when
   * the order can no longer take a payment (an operator has to refund or reuse it).
   */
  async confirmPaidByGateway(orderId: number, note: string): Promise<Order | null> {
    const order = await this.getById(orderId);
    if (order.status !== 'awaiting_payment' && order.status !== 'payment_submitted') return null;
    return this.transition(order, 'paid', { type: 'system' }, note);
  }

  // ---------- payment ----------

  async submitPayment(ref: string, userId: number, proof: FileInput): Promise<Order> {
    const order = await this.getForUser(ref, userId);
    if (order.status === 'awaiting_payment' && order.payDeadline && order.payDeadline.getTime() < Date.now()) {
      throw new PaychiError('payment_window_expired');
    }
    if (order.status !== 'awaiting_payment' && order.status !== 'payment_submitted') throw new PaychiError('invalid_transition');
    return this.transition(order, 'payment_submitted', { type: 'user', userId }, proof.text ?? null, {}, async tx => {
      await this.addAttachment(tx, order.id, 'receipt', proof);
    });
  }

  async verifyPayment(ref: string, operatorId: number): Promise<Order> {
    await this.users.assertStaff(operatorId);
    return this.transition(await this.get(ref), 'paid', { type: 'operator', userId: operatorId });
  }

  /** Receipt didn't check out: back to awaiting payment with a fresh window. */
  async rejectPayment(ref: string, operatorId: number, note: string): Promise<Order> {
    await this.users.assertStaff(operatorId);
    const deadline = new Date(Date.now() + this.config.paymentWindowMinutes * 60_000);
    return this.transition(await this.get(ref), 'awaiting_payment', { type: 'operator', userId: operatorId }, note, { pay_deadline: deadline });
  }

  // ---------- closing ----------

  async complete(ref: string, operatorId: number, deliveryNote: string, file?: FileInput): Promise<Order> {
    await this.users.assertStaff(operatorId);
    const order = await this.get(ref);
    return this.transition(order, 'completed', { type: 'operator', userId: operatorId }, null, { delivery_note: deliveryNote.trim().slice(0, MAX_TEXT) }, async tx => {
      if (file) await this.addAttachment(tx, order.id, 'delivery', file);
      await this.purgeSecret(tx, order.id);
      const productId = await this.catalog.recordCompletion(order, tx);
      if (productId) await tx.query('UPDATE orders SET promoted_product_id = $2 WHERE id = $1', [order.id, productId]);
    });
  }

  async reject(ref: string, operatorId: number, reason: string): Promise<Order> {
    await this.users.assertStaff(operatorId);
    const order = await this.get(ref);
    return this.transition(order, 'rejected', { type: 'operator', userId: operatorId }, reason, { reject_reason: reason }, tx => this.purgeSecret(tx, order.id));
  }

  async cancel(ref: string, userId: number): Promise<Order> {
    const order = await this.getForUser(ref, userId);
    if (!USER_CANCELLABLE.includes(order.status)) throw new PaychiError('invalid_transition');
    return this.transition(order, 'cancelled', { type: 'user', userId }, null, {}, tx => this.purgeSecret(tx, order.id));
  }

  // ---------- invoices (operator /order) ----------

  /**
   * A pay link for an invoice an operator built: whoever opens it first becomes the order's
   * customer (when the operator made it for nobody in particular), or it simply opens the order
   * for the customer it was made for. Returns the token for t.me/<bot>?start=inv_<token>.
   */
  async invoiceLink(ref: string, operatorId: number): Promise<string> {
    await this.users.assertStaff(operatorId);
    const order = await this.get(ref);
    const token = randomBytes(9).toString('base64url');
    await this.db.query(
      `INSERT INTO kv_sessions (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      ['invoice:' + token, JSON.stringify({ ref: order.ref, createdBy: operatorId })],
    );
    return token;
  }

  /** Opens an invoice pay link for `userId`. Orders an operator made for nobody move to this user. */
  async claimInvoice(token: string, userId: number): Promise<Order> {
    const { rows } = await this.db.query<{ value: { ref: string } }>('SELECT value FROM kv_sessions WHERE key = $1', ['invoice:' + token]);
    if (!rows[0]) throw new PaychiError('not_found', 'invoice link');
    const order = await this.get(rows[0].value.ref);
    if (order.userId === userId) return order;
    const owner = await this.users.get(order.userId);
    // Already claimed by (or made for) another customer: not theirs to see.
    if (owner.role === 'customer') throw new PaychiError('forbidden', 'invoice belongs to another customer');
    if (!['submitted', 'quoted', 'awaiting_payment'].includes(order.status)) throw new PaychiError('invalid_transition');
    await this.db.transaction(async tx => {
      await tx.query('UPDATE orders SET user_id = $2, updated_at = now() WHERE id = $1', [order.id, userId]);
      await tx.query(`INSERT INTO audit_log (actor, action, order_id) VALUES ($1, 'claim_invoice', $2)`, [`user:${userId}`, order.id]);
    });
    return this.get(order.ref);
  }

  // ---------- credentials ----------

  /** Decrypts credentials for an operator. Every read is written to the audit log. */
  async revealCredentials(ref: string, operatorId: number): Promise<string | null> {
    await this.users.assertStaff(operatorId);
    if (!this.secrets) throw new PaychiError('no_secret_key');
    const order = await this.get(ref);
    const { rows } = await this.db.query<{ payload: string }>('SELECT payload FROM order_secrets WHERE order_id = $1', [order.id]);
    if (!rows[0]) return null;
    await this.db.query(`INSERT INTO audit_log (actor, action, order_id) VALUES ($1, 'reveal_credentials', $2)`, [`user:${operatorId}`, order.id]);
    return this.secrets.decrypt(rows[0].payload, order.ref);
  }

  async addCredentials(ref: string, userId: number, credentials: string): Promise<void> {
    const order = await this.getForUser(ref, userId);
    if (['completed', 'rejected', 'cancelled'].includes(order.status)) throw new PaychiError('invalid_transition');
    await this.db.transaction(async tx => {
      await this.storeSecret(tx, order, credentials.trim());
      await tx.query('UPDATE orders SET has_credentials = true, updated_at = now() WHERE id = $1', [order.id]);
    });
  }

  private async storeSecret(q: Queryable, order: Order, plaintext: string): Promise<void> {
    if (!this.secrets) throw new PaychiError('no_secret_key', 'PAYCHI_ENCRYPTION_KEY is required to accept credentials');
    await q.query(
      `INSERT INTO order_secrets (order_id, payload) VALUES ($1, $2)
       ON CONFLICT (order_id) DO UPDATE SET payload = EXCLUDED.payload, created_at = now()`,
      [order.id, this.secrets.encrypt(plaintext.slice(0, MAX_TEXT), order.ref)],
    );
  }

  private async purgeSecret(q: Queryable, orderId: number): Promise<void> {
    await q.query('DELETE FROM order_secrets WHERE order_id = $1', [orderId]);
  }

  // ---------- reads ----------

  async get(ref: string): Promise<Order> {
    const { rows } = await this.db.query('SELECT * FROM orders WHERE ref = $1', [normalizeRef(ref)]);
    if (!rows[0]) throw new PaychiError('not_found', ref);
    return toOrder(rows[0]);
  }

  async getById(id: number): Promise<Order> {
    const { rows } = await this.db.query('SELECT * FROM orders WHERE id = $1', [id]);
    if (!rows[0]) throw new PaychiError('not_found', String(id));
    return toOrder(rows[0]);
  }

  /** Same as get, but only if the order belongs to the user. */
  async getForUser(ref: string, userId: number): Promise<Order> {
    const order = await this.get(ref);
    if (order.userId !== userId) throw new PaychiError('not_found', ref);
    return order;
  }

  async listForUser(userId: number, limit = 10, offset = 0, statuses: readonly OrderStatus[] | null = null): Promise<Order[]> {
    const { rows } = await this.db.query(
      'SELECT * FROM orders WHERE user_id = $1 AND ($4::text[] IS NULL OR status = ANY($4)) ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3',
      [userId, limit, offset, statuses]);
    return rows.map(toOrder);
  }

  /** Operator work queue: oldest first. */
  async queue(statuses: OrderStatus[] = ['submitted', 'payment_submitted', 'paid'], limit = 20): Promise<Order[]> {
    const { rows } = await this.db.query('SELECT * FROM orders WHERE status = ANY($1) ORDER BY updated_at ASC LIMIT $2', [statuses, limit]);
    return rows.map(toOrder);
  }

  async counts(): Promise<Record<string, number>> {
    const { rows } = await this.db.query<{ status: string; n: number }>('SELECT status, count(*)::int AS n FROM orders GROUP BY status');
    return Object.fromEntries(rows.map(r => [r.status, Number(r.n)]));
  }

  async attachments(orderId: number): Promise<Attachment[]> {
    const { rows } = await this.db.query('SELECT * FROM order_attachments WHERE order_id = $1 ORDER BY id', [orderId]);
    return rows.map(toAttachment);
  }

  async addFile(ref: string, userId: number, file: FileInput): Promise<void> {
    const order = await this.getForUser(ref, userId);
    await this.addAttachment(this.db, order.id, 'invoice', file);
  }

  async assertStaff(userId: number) {
    return this.users.assertStaff(userId);
  }

  // ---------- detected price ----------

  async saveDetectedPrice(orderId: number, p: DetectedPrice): Promise<void> {
    await this.db.query(
      `UPDATE orders SET detected_amount_minor = $2, detected_currency = $3, detected_source = $4,
         detected_confidence = $5, detected_note = $6, detected_at = now() WHERE id = $1`,
      [orderId, p.amountMinor, p.currency, p.source, p.confidence, p.note ?? null],
    );
  }

  // ---------- conversation ----------

  /** Customer side: only on their own orders. */
  async customerMessage(ref: string, userId: number, text: string): Promise<{ order: Order; message: OrderMessage }> {
    const order = await this.getForUser(ref, userId);
    return { order, message: await this.insertMessage(order.id, 'customer', userId, text) };
  }

  async operatorMessage(ref: string, operatorId: number, text: string): Promise<{ order: Order; message: OrderMessage }> {
    await this.users.assertStaff(operatorId);
    const order = await this.get(ref);
    return { order, message: await this.insertMessage(order.id, 'operator', operatorId, text) };
  }

  async messages(orderId: number, limit = 20): Promise<OrderMessage[]> {
    const { rows } = await this.db.query('SELECT * FROM (SELECT * FROM order_messages WHERE order_id = $1 ORDER BY id DESC LIMIT $2) m ORDER BY id', [orderId, limit]);
    return rows.map(toOrderMessage);
  }

  private async insertMessage(orderId: number, sender: OrderMessage['sender'], userId: number, text: string): Promise<OrderMessage> {
    if (!text.trim()) throw new PaychiError('invalid_input', 'empty message');
    const { rows } = await this.db.query(
      'INSERT INTO order_messages (order_id, sender, user_id, text) VALUES ($1, $2, $3, $4) RETURNING *',
      [orderId, sender, userId, text.trim().slice(0, MAX_TEXT)],
    );
    return toOrderMessage(rows[0]!);
  }

  // ---------- internals ----------

  private async addAttachment(q: Queryable, orderId: number, kind: Attachment['kind'], f: FileInput): Promise<void> {
    await q.query('INSERT INTO order_attachments (order_id, kind, platform, file_ref, text) VALUES ($1, $2, $3, $4, $5)', [orderId, kind, f.platform, f.fileRef, f.text ?? null]);
  }

  private async logEvent(q: Queryable, orderId: number, from: OrderStatus | null, to: OrderStatus, actor: Actor, note?: string | null) {
    await q.query(
      'INSERT INTO order_events (order_id, from_status, to_status, actor_type, actor_id, note) VALUES ($1, $2, $3, $4, $5, $6)',
      [orderId, from, to, actor.type, actor.userId?.toString() ?? null, note ?? null],
    );
  }

  private async transition(
    order: Order,
    to: OrderStatus,
    actor: Actor,
    note: string | null = null,
    fields: Record<string, unknown> = {},
    extra?: (tx: Queryable) => Promise<void>,
  ): Promise<Order> {
    if (!canTransition(order.status, to)) throw new PaychiError('invalid_transition', `${order.status} -> ${to}`);
    const updated = await this.db.transaction(async tx => {
      const sets = ['status = $2', 'updated_at = now()', ...Object.keys(fields).map((k, i) => `${k} = $${i + 4}`)];
      // Optimistic lock on the status we read, so two operators can't both act.
      const { rows } = await tx.query(
        `UPDATE orders SET ${sets.join(', ')} WHERE id = $1 AND status = $3 RETURNING *`,
        [order.id, to, order.status, ...Object.values(fields)],
      );
      if (!rows[0]) throw new PaychiError('invalid_transition', 'order changed concurrently');
      await this.logEvent(tx, order.id, order.status, to, actor, note);
      if (extra) await extra(tx);
      const { rows: fresh } = await tx.query('SELECT * FROM orders WHERE id = $1', [order.id]);
      return toOrder(fresh[0]!);
    });
    await this.emit({ order: updated, from: order.status, to, actor, note });
    return updated;
  }

  private async emit(event: OrderEvent): Promise<void> {
    for (const l of this.listeners) {
      try { await l(event); } catch (err) { console.error('order listener failed', err); }
    }
  }
}
