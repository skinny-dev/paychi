import type { Db, Queryable } from '../db/db.ts';
import { PaychiError } from '../errors.ts';
import { convertMinor, normalizeCurrency, toMajor } from '../money.ts';
import { tehranToday } from '../jalali.ts';
import { newOrderRef } from '../ref.ts';
import type { GatewayService } from '../gateway/service.ts';
import type { Order } from '../types.ts';
import type { OrderService } from './orders.ts';
import type { RateService } from './rates.ts';
import type { UserService } from './users.ts';

/** sale: bought for a customer. expense: Paychi's own running cost. */
export type FinanceKind = 'sale' | 'expense';
/** exact: from a receipt. live: the day's market rate. estimated: a guess, kept out of profit until corrected. */
export type RateSource = 'exact' | 'live' | 'estimated';
export type FinanceStatus = 'complete' | 'needs_rate' | 'awaiting_payment';

export interface Partner { id: string; name: string; percent: number }
export interface FinanceSettings {
  /** Who shares the profit, adding up to 100%. Changes apply to new records only. */
  partners: Partner[];
  /** Usual profit in percent of cost, used when "cost + profit" is asked for. */
  marginPercent: number;
}

export interface FinanceInput {
  kind: FinanceKind;
  orderRef?: string | null;
  /** YYYY-MM-DD */
  date: string;
  customer?: string | null;
  title: string;
  qty: number;
  currency: string;
  unitMinor: number;
  /** Extra fee paid for the purchase, in the purchase currency. */
  feeMinor: number;
  /** Rials per 1 unit of the purchase currency. */
  rate: number;
  rateSource: RateSource;
  /** Null while the customer hasn't paid. */
  receivedRials: number | null;
  paidFrom?: string | null;
  route?: string | null;
  receiptNo?: string | null;
  receiveMethod?: string | null;
  receiveRef?: string | null;
  note?: string | null;
  /** Split for this record only; default: the current settings (new) or what the record has (edit). */
  shares?: Partner[] | null;
}

export interface FinanceEntry extends Required<FinanceInput> {
  id: number;
  ref: string;
  totalMinor: number;
  costRials: number;
  shares: Partner[];
  status: FinanceStatus;
  /** Null until the record is complete. */
  profitRials: number | null;
}

export interface FinanceSummary {
  receivedRials: number;
  costRials: number;
  salesProfitRials: number;
  expenseRials: number;
  netRials: number;
  partners: { id: string; name: string; rials: number }[];
  awaiting: { count: number; costRials: number };
  needsRate: { count: number; costRials: number };
  currencies: { currency: string; totalMinor: number; costRials: number; avgRate: number }[];
}

const DEFAULTS: FinanceSettings = { partners: [], marginPercent: 14 };
const SETTINGS_KEY = 'finance';

/** Splits rials by percent without losing any: the last partner takes the rounding. */
export function splitProfit(rials: number, shares: Partner[]): number[] {
  let left = rials;
  return shares.map((s, i) => {
    const part = i === shares.length - 1 ? left : Math.round(rials * s.percent / 100);
    left -= part;
    return part;
  });
}

export function costOf(i: Pick<FinanceInput, 'qty' | 'unitMinor' | 'feeMinor' | 'currency' | 'rate'>): { totalMinor: number; costRials: number } {
  const totalMinor = i.qty * i.unitMinor + i.feeMinor;
  return { totalMinor, costRials: Math.round(toMajor(totalMinor, i.currency) * i.rate) };
}

/** Real purchases: what was bought, at which rate, what came in, and who gets which part of the profit. */
export class FinanceService {
  constructor(
    private db: Db,
    private orders: OrderService,
    private users: UserService,
    private rates: RateService,
    private gateway: GatewayService,
  ) {}

  // ---------- settings ----------

  async settings(): Promise<FinanceSettings> {
    const { rows } = await this.db.query<{ value: FinanceSettings }>('SELECT value FROM finance_settings WHERE key = $1', [SETTINGS_KEY]);
    return { ...DEFAULTS, ...rows[0]?.value };
  }

  /** Replaces the partner list. A partner whose name stays keeps their history. */
  async setPartners(operatorId: number, list: { name: string; percent: number }[]): Promise<FinanceSettings> {
    const current = await this.settings();
    const partners = list.map(p => {
      const name = p.name.trim().slice(0, 80);
      return { id: current.partners.find(c => c.name === name)?.id ?? newOrderRef().slice(3), name, percent: p.percent };
    });
    checkShares(partners);
    return this.saveSettings(operatorId, { ...current, partners });
  }

  async renamePartner(operatorId: number, id: string, name: string): Promise<FinanceSettings> {
    const current = await this.settings();
    if (!current.partners.some(p => p.id === id)) throw new PaychiError('not_found', id);
    const partners = current.partners.map(p => p.id === id ? { ...p, name: name.trim().slice(0, 80) } : p);
    checkShares(partners);
    return this.saveSettings(operatorId, { ...current, partners });
  }

  async setMargin(operatorId: number, percent: number): Promise<FinanceSettings> {
    if (!(percent >= 0 && percent <= 1000)) throw new PaychiError('invalid_input', 'margin');
    return this.saveSettings(operatorId, { ...await this.settings(), marginPercent: percent });
  }

  private async saveSettings(operatorId: number, s: FinanceSettings): Promise<FinanceSettings> {
    await this.users.assertStaff(operatorId);
    await this.db.transaction(async tx => {
      await tx.query(
        `INSERT INTO finance_settings (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [SETTINGS_KEY, JSON.stringify(s)]);
      await audit(tx, operatorId, 'finance_settings', null, s);
    });
    return s;
  }

  // ---------- records ----------

  /** Rials per unit now, or null when no rate is known. */
  async liveRate(currency: string): Promise<number | null> {
    return (await this.rates.lookup())(normalizeCurrency(currency), 'IRR') ?? null;
  }

  /** The record of an order, filled in from the order as far as it is known. */
  async draftForOrder(ref: string): Promise<Omit<FinanceInput, 'unitMinor' | 'currency' | 'rate'> & { unitMinor: number | null; currency: string; rate: number | null }> {
    const o = await this.orders.get(ref);
    await this.assertRealOrder(o);
    const saved = await this.forOrder(o.ref);
    if (saved) return saved;
    const owner = await this.users.get(o.userId);
    const currency = o.itemCurrency ?? 'USD';
    const today = tehranToday(), date = o.status === 'completed' ? tehranToday(o.updatedAt) : today;
    return {
      kind: 'sale', orderRef: o.ref, date, title: o.title, qty: 1,
      // An invoice nobody opened yet still belongs to the operator who made it.
      customer: owner.role === 'customer' ? owner.displayName || owner.username || null : null,
      currency, unitMinor: o.itemAmountMinor, feeMinor: 0,
      rate: await this.liveRate(currency), rateSource: date === today ? 'live' : 'estimated', // today's rate is only a guess for another day
      receivedRials: await this.receivedFor(o),
      receiveMethod: o.paymentMethodId,
    };
  }

  private async receivedFor(o: Order): Promise<number | null> {
    if (!['paid', 'completed'].includes(o.status) || o.payAmountMinor === null || !o.payCurrency) return null;
    if (o.payCurrency === 'IRR') return o.payAmountMinor;
    const rate = await this.liveRate(o.payCurrency);
    return rate ? convertMinor(o.payAmountMinor, o.payCurrency, 'IRR', rate) : null;
  }

  private async assertRealOrder(o: Order): Promise<void> {
    if ((await this.users.get(o.userId)).platform === 'demo' || await this.gateway.isDemoPaid(o.id)) {
      throw new PaychiError('invalid_input', 'test orders stay out of the books');
    }
  }

  /** Saves records together: all of them or none. An order has one record; saving it again corrects it. */
  async record(operatorId: number, inputs: FinanceInput[]): Promise<FinanceEntry[]> {
    await this.users.assertStaff(operatorId);
    const { partners } = await this.settings();
    const orderIds: (number | null)[] = [];
    for (const i of inputs) {
      checkInput(i);
      const o = i.orderRef ? await this.orders.get(i.orderRef) : null;
      if (o) await this.assertRealOrder(o);
      orderIds.push(o?.id ?? null);
    }
    const ids = await this.db.transaction(async tx => {
      const out: number[] = [];
      for (const [n, i] of inputs.entries()) {
        const orderId = orderIds[n]!;
        const { rows: old } = orderId === null ? { rows: [] }
          : await tx.query<{ id: number }>('SELECT id FROM finance_entries WHERE order_id = $1 AND voided_at IS NULL', [orderId]);
        out.push(old[0] ? await this.write(tx, operatorId, i, orderId, partners, old[0].id) : await this.write(tx, operatorId, i, orderId, partners));
      }
      return out;
    });
    return Promise.all(ids.map(id => this.get(id)));
  }

  async update(operatorId: number, id: number, input: FinanceInput): Promise<FinanceEntry> {
    await this.users.assertStaff(operatorId);
    checkInput(input);
    const old = await this.get(id);
    const orderId = old.orderRef ? (await this.orders.get(old.orderRef)).id : null;
    await this.db.transaction(async tx => { await this.write(tx, operatorId, input, orderId, [], id); });
    return this.get(id);
  }

  private async write(tx: Queryable, operatorId: number, i: FinanceInput, orderId: number | null, partners: Partner[], id?: number): Promise<number> {
    const shares = i.shares?.length ? i.shares : id ? null : partners;
    if (shares) checkShares(shares);
    const fields: Record<string, unknown> = {
      order_id: orderId, kind: i.kind, occurred_on: i.date, customer: i.customer || null, title: i.title.trim().slice(0, 200), qty: i.qty,
      currency: normalizeCurrency(i.currency), unit_minor: i.unitMinor, fee_minor: i.feeMinor, rate: i.rate, rate_source: i.rateSource,
      total_minor: costOf(i).totalMinor, cost_rials: costOf(i).costRials, received_rials: i.kind === 'expense' ? 0 : i.receivedRials,
      paid_from: i.paidFrom || null, route: i.route || null, receipt_no: i.receiptNo || null,
      receive_method: i.receiveMethod || null, receive_ref: i.receiveRef || null, note: i.note || null,
      ...(shares ? { shares: JSON.stringify(shares) } : {}),
    };
    const cols = Object.keys(fields), vals = Object.values(fields);
    let rowId = id;
    if (id) {
      const { rows } = await tx.query(`UPDATE finance_entries SET ${cols.map((c, n) => `${c} = $${n + 2}`).join(', ')}, updated_at = now() WHERE id = $1 AND voided_at IS NULL RETURNING id`, [id, ...vals]);
      if (!rows[0]) throw new PaychiError('not_found', String(id));
    } else {
      const { rows } = await tx.query<{ id: number }>(
        `INSERT INTO finance_entries (${cols.join(', ')}, ref, created_by) VALUES (${cols.map((_, n) => `$${n + 1}`).join(', ')}, $${cols.length + 1}, $${cols.length + 2}) RETURNING id`,
        [...vals, newOrderRef().replace('PC-', 'FN-'), operatorId]);
      rowId = rows[0]!.id;
    }
    await audit(tx, operatorId, id ? 'finance_update' : 'finance_create', orderId, { entry: rowId, ...fields });
    return rowId!;
  }

  /** Takes a wrong record out of the books. The row stays for the history. */
  async remove(operatorId: number, id: number): Promise<void> {
    await this.users.assertStaff(operatorId);
    await this.db.transaction(async tx => {
      const { rows } = await tx.query('UPDATE finance_entries SET voided_at = now() WHERE id = $1 AND voided_at IS NULL RETURNING id', [id]);
      if (!rows[0]) throw new PaychiError('not_found', String(id));
      await audit(tx, operatorId, 'finance_void', null, { entry: id });
    });
  }

  // ---------- reads ----------

  async get(id: number): Promise<FinanceEntry> {
    const { rows } = await this.db.query(`${SELECT} AND f.id = $1`, [id]);
    if (!rows[0]) throw new PaychiError('not_found', String(id));
    return toEntry(rows[0]);
  }

  async forOrder(ref: string): Promise<FinanceEntry | null> {
    const { rows } = await this.db.query(`${SELECT} AND o.ref = $1`, [ref]);
    return rows[0] ? toEntry(rows[0]) : null;
  }

  /** Newest first. `to` is exclusive. */
  async list(range: { from?: string; to?: string } = {}): Promise<FinanceEntry[]> {
    const { rows } = await this.db.query(
      `${SELECT} AND ($1::date IS NULL OR f.occurred_on >= $1::date) AND ($2::date IS NULL OR f.occurred_on < $2::date) ORDER BY f.occurred_on DESC, f.id DESC`,
      [range.from ?? null, range.to ?? null]);
    return rows.map(toEntry);
  }

  /** Completed real orders with no purchase recorded yet. */
  async unrecordedOrders(limit = 10): Promise<{ ref: string; title: string }[]> {
    const { rows } = await this.db.query<{ ref: string; title: string }>(
      `SELECT o.ref, o.title FROM orders o JOIN users u ON u.id = o.user_id
       WHERE o.status = 'completed' AND u.platform <> 'demo'
         AND NOT EXISTS (SELECT 1 FROM finance_entries f WHERE f.order_id = o.id AND f.voided_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'verified' AND p.verified_by = 'demo')
       ORDER BY o.updated_at DESC LIMIT $1`, [limit]);
    return rows;
  }

  async summary(range: { from?: string; to?: string } = {}): Promise<FinanceSummary> {
    return summarize(await this.list(range), (await this.settings()).partners);
  }
}

export function summarize(entries: FinanceEntry[], partners: Partner[]): FinanceSummary {
  const sum = (list: FinanceEntry[], f: (e: FinanceEntry) => number) => list.reduce((a, e) => a + f(e), 0);
  const done = entries.filter(e => e.status === 'complete');
  const sales = done.filter(e => e.kind === 'sale');
  const byPartner = new Map(partners.map(p => [p.id, { id: p.id, name: p.name, rials: 0 }]));
  for (const e of done) {
    splitProfit(e.profitRials!, e.shares).forEach((rials, i) => {
      const s = e.shares[i]!;
      const row = byPartner.get(s.id) ?? { id: s.id, name: s.name, rials: 0 };
      row.rials += rials;
      byPartner.set(s.id, row);
    });
  }
  const currencies = [...new Set(entries.map(e => e.currency))].map(currency => {
    const list = entries.filter(e => e.currency === currency);
    const totalMinor = sum(list, e => e.totalMinor), costRials = sum(list, e => e.costRials);
    return { currency, totalMinor, costRials, avgRate: costRials / toMajor(totalMinor, currency) };
  });
  const receivedRials = sum(sales, e => e.receivedRials!), costRials = sum(sales, e => e.costRials);
  const expenseRials = sum(done.filter(e => e.kind === 'expense'), e => e.costRials);
  const group = (s: FinanceStatus) => { const l = entries.filter(e => e.status === s); return { count: l.length, costRials: sum(l, e => e.costRials) }; };
  return {
    receivedRials, costRials, salesProfitRials: receivedRials - costRials, expenseRials, netRials: receivedRials - costRials - expenseRials,
    partners: [...byPartner.values()], awaiting: group('awaiting_payment'), needsRate: group('needs_rate'), currencies,
  };
}

export function checkShares(shares: Partner[]): void {
  const total = shares.reduce((a, s) => a + s.percent, 0);
  if (!shares.length || shares.some(s => !s.name.trim() || !(s.percent >= 0)) || Math.abs(total - 100) > 0.001) throw new PaychiError('invalid_input', 'shares must add up to 100');
  if (new Set(shares.map(s => s.name)).size !== shares.length) throw new PaychiError('invalid_input', 'partner named twice');
}

function checkInput(i: FinanceInput): void {
  const ok = i.title.trim() && Number.isSafeInteger(i.qty) && i.qty > 0 && Number.isSafeInteger(i.unitMinor) && i.unitMinor > 0
    && Number.isSafeInteger(i.feeMinor) && i.feeMinor >= 0 && Number.isFinite(i.rate) && i.rate > 0
    && Number.isSafeInteger(costOf(i).costRials)
    && (i.receivedRials === null || (Number.isSafeInteger(i.receivedRials) && i.receivedRials >= 0));
  if (!ok) throw new PaychiError('invalid_input', 'finance record');
}

const audit = (q: Queryable, operatorId: number, action: string, orderId: number | null, meta: unknown) =>
  q.query('INSERT INTO audit_log (actor, action, order_id, meta) VALUES ($1, $2, $3, $4)', [`user:${operatorId}`, action, orderId, JSON.stringify(meta)]);

const SELECT = `SELECT f.*, to_char(f.occurred_on, 'YYYY-MM-DD') AS day, o.ref AS order_ref
  FROM finance_entries f LEFT JOIN orders o ON o.id = f.order_id WHERE f.voided_at IS NULL`;

function toEntry(r: any): FinanceEntry {
  const received = r.received_rials === null ? null : Number(r.received_rials);
  const costRials = Number(r.cost_rials);
  const status: FinanceStatus = r.rate_source === 'estimated' ? 'needs_rate' : received === null ? 'awaiting_payment' : 'complete';
  return {
    id: r.id, ref: r.ref, kind: r.kind, orderRef: r.order_ref, date: r.day, customer: r.customer, title: r.title, qty: r.qty,
    currency: r.currency, unitMinor: Number(r.unit_minor), feeMinor: Number(r.fee_minor), totalMinor: Number(r.total_minor),
    rate: Number(r.rate), rateSource: r.rate_source, costRials, receivedRials: received,
    paidFrom: r.paid_from, route: r.route, receiptNo: r.receipt_no, receiveMethod: r.receive_method, receiveRef: r.receive_ref, note: r.note,
    shares: r.shares, status, profitRials: status === 'complete' ? received! - costRials : null,
  };
}
