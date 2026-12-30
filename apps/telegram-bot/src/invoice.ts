// Invoice builder ("فاکتور ساز") for operators: one line in, a clean invoice message out.
//
//   /order $20 14% console.x.ai client@gmail.com secret123 any note here
//
// Every part is optional and can come in any order; parts are recognised by their shape.
// Pure functions only, so the parsing and the layout are easy to test.

import { currencyExponent, formatMoney, roundUp, toMajor, type Lang } from '@paychi/core';
import { escapeHtml, formatDate } from './i18n.ts';

export interface InvoiceInput {
  amountMinor?: number;
  currency: string;
  /** Fee percent written in the command (overrides the standard fee). */
  feePercent?: number;
  service?: string;
  email?: string;
  password?: string;
  note?: string;
  /** Customer: Telegram @username or numeric id. */
  customerUsername?: string;
  customerId?: string;
  /** e.g. "1m", "3m", "1y", "30d". */
  duration?: { n: number; unit: 'd' | 'm' | 'y' };
  qty: number;
  /** Discount, either a percent of the item or an amount in the item currency. */
  discount?: { percent?: number; minor?: number };
  payMethod?: PayMethod;
  /** Validity of the toman price, in minutes. */
  validMinutes?: number;
  /** Toman per 1 unit of the item currency, when the operator sets it by hand. */
  tomanRate?: number;
  orderRef?: string;
  lang?: Lang;
}

export type PayMethod = 'card' | 'ipg' | 'wallet' | 'usdt' | 'cash';

const PAY_METHODS: Record<string, PayMethod> = {
  card: 'card', c2c: 'card', kart: 'card', 'کارت': 'card',
  ipg: 'ipg', online: 'ipg', shaparak: 'ipg', gateway: 'ipg', 'درگاه': 'ipg',
  wallet: 'wallet', 'کیف': 'wallet',
  usdt: 'usdt', tether: 'usdt', crypto: 'usdt', 'تتر': 'usdt',
  cash: 'cash',
};

const PAY_LABELS: Record<PayMethod, Record<Lang, string>> = {
  card: { fa: 'کارت به کارت', en: 'Card-to-card' },
  ipg: { fa: 'درگاه پرداخت آنلاین (شاپرک)', en: 'Online gateway (Shaparak)' },
  wallet: { fa: 'کیف پول پی‌چی', en: 'Paychi Wallet' },
  usdt: { fa: 'تتر (USDT)', en: 'Tether (USDT)' },
  cash: { fa: 'نقدی', en: 'Cash' },
};

export const SYMBOLS: Record<string, string> = { '$': 'USD', '€': 'EUR', '£': 'GBP', '₺': 'TRY', '₽': 'RUB', '¥': 'CNY' };
const CURRENCY_WORDS: Record<string, string> = {
  usd: 'USD', dollar: 'USD', 'دلار': 'USD',
  eur: 'EUR', euro: 'EUR', 'یورو': 'EUR',
  gbp: 'GBP', try: 'TRY', aed: 'AED', rub: 'RUB', cny: 'CNY', cad: 'CAD', aud: 'AUD',
  usdt: 'USDT', usdc: 'USDC',
  irt: 'IRT', toman: 'IRT', t: 'IRT', 'تومان': 'IRT', irr: 'IRR', rial: 'IRR', 'ریال': 'IRR',
};

export const toAscii = (s: string) => s
  .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06f0))
  .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
  .replace(/٫/g, '.').replace(/[٪]/g, '%');

export const NUM = String.raw`\d[\d,]*(?:\.\d+)?`;

/** "1,200.5" in `currency` -> minor units; null when not a positive amount. */
export function amountToMinor(raw: string, currency: string): number | null {
  const n = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  // Toman is kept as rials (minor units of IRR) so formatMoney shows it right.
  if (currency === 'IRT') return Math.round(n * 10);
  const minor = Math.round(n * 10 ** currencyExponent(currency));
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

export const currencyOf = (w: string) => CURRENCY_WORDS[w.toLowerCase()];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i;

export function parseInvoice(text: string): InvoiceInput {
  const [first = '', ...rest] = text.trim().split('\n');
  const out: InvoiceInput = { currency: 'USD', qty: 1 };
  const noteWords: string[] = [];
  const tokens = first.trim().split(/\s+/).filter(Boolean);
  let expectPassword = false;
  let noteStarted = false;
  let discountRaw: string | undefined;

  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i]!;
    const tok = toAscii(raw);
    const low = tok.toLowerCase();
    let m: RegExpMatchArray | null;
    const wasExpectingPassword = expectPassword;
    expectPassword = false;

    // Once free text starts, everything else is the note (so notes can contain anything).
    if (noteStarted) { noteWords.push(raw); continue; }

    // key:value parts
    const kv = low.match(/^([a-z]+)[:=](.+)$/);
    if (kv) {
      const [, key, value] = kv as unknown as [string, string, string];
      const original = raw.slice(raw.search(/[:=]/) + 1);
      if (['pass', 'pw', 'password', 'p'].includes(key)) { out.password = original; continue; }
      if (['note', 'n'].includes(key)) { noteWords.push(original, ...tokens.slice(i + 1)); break; }
      if (['pay', 'method', 'via'].includes(key) && PAY_METHODS[value]) { out.payMethod = PAY_METHODS[value]; continue; }
      if (['tg', 'id', 'user'].includes(key) && /^\d{4,}$/.test(value)) { out.customerId = value; continue; }
      if (['exp', 'valid', 'v'].includes(key) && (m = value.match(/^(\d+)(m|min|h|d)?$/))) {
        const n = Number(m[1]); const u = m[2] ?? 'h';
        out.validMinutes = u === 'd' ? n * 1440 : u === 'h' ? n * 60 : n;
        continue;
      }
      if (['rate', 'r'].includes(key) && (m = value.match(new RegExp(`^(${NUM})$`)))) { out.tomanRate = Number(m[1]!.replace(/,/g, '')); continue; }
      if (['off', 'disc', 'discount'].includes(key) && (m = value.match(new RegExp(`^(${NUM})(%)?$`)))) {
        if (m[2]) out.discount = { percent: Math.min(100, Number(m[1]!.replace(/,/g, ''))) };
        else discountRaw = m[1]!;
        continue;
      }
      if (['qty', 'q'].includes(key) && /^\d+$/.test(value)) { out.qty = Math.max(1, Number(value)); continue; }
      if (['email', 'mail', 'e'].includes(key) && EMAIL.test(original)) { out.email = original; expectPassword = true; continue; }
      if (['site', 'service', 's'].includes(key)) { out.service = original; continue; }
    }

    // The word right after the account email is its password.
    if (wasExpectingPassword && !out.password) { out.password = raw; continue; }

    if (/^#?pc-\w+$/i.test(tok)) { out.orderRef = tok.replace(/^#/, '').toUpperCase(); continue; }
    if (low === 'fa' || low === 'en') { out.lang = low; continue; }

    if ((m = tok.match(/^\+?(\d+(?:\.\d+)?)%$/))) { out.feePercent = Number(m[1]); continue; }

    if (out.amountMinor === undefined) {
      // $20, 20$, 20usd, usd20, 20 usd, 20
      let cur: string | undefined, num: string | undefined;
      if ((m = tok.match(new RegExp(`^([$€£₺₽¥])(${NUM})$`)))) { cur = SYMBOLS[m[1]!]; num = m[2]; }
      else if ((m = tok.match(new RegExp(`^(${NUM})([$€£₺₽¥])$`)))) { cur = SYMBOLS[m[2]!]; num = m[1]; }
      else if ((m = tok.match(new RegExp(`^(${NUM})([a-z\u0600-\u06ff]+)$`, 'i'))) && currencyOf(m[2]!)) { cur = currencyOf(m[2]!); num = m[1]; }
      else if ((m = tok.match(new RegExp(`^([a-z]+)(${NUM})$`, 'i'))) && currencyOf(m[1]!)) { cur = currencyOf(m[1]!); num = m[2]; }
      else if ((m = tok.match(new RegExp(`^(${NUM})$`)))) {
        num = m[1];
        const next = tokens[i + 1] && currencyOf(toAscii(tokens[i + 1]!));
        if (next) { cur = next; i++; }
      }
      if (num) {
        const currency = cur ?? out.currency;
        const minor = amountToMinor(num, currency);
        if (minor) { out.amountMinor = minor; out.currency = currency; continue; }
      }
    }

    if ((m = low.match(/^(?:x(\d+)|(\d+)x)$/))) { out.qty = Math.max(1, Number(m[1] ?? m[2])); continue; }
    if ((m = low.match(/^(\d+)(d|day|days|m|mo|month|months|y|yr|year|years)$/))) {
      const u = m[2]![0] as 'd' | 'm' | 'y';
      out.duration = { n: Number(m[1]), unit: u };
      continue;
    }
    if (raw.startsWith('@') && /^@[a-z0-9_]{4,32}$/i.test(raw)) { out.customerUsername = raw.slice(1); continue; }
    if (!out.email && EMAIL.test(raw)) { out.email = raw; expectPassword = true; continue; }
    if (!out.service && DOMAIN.test(raw)) { out.service = raw; continue; }
    if (PAY_METHODS[low] && !out.payMethod) { out.payMethod = PAY_METHODS[low]; continue; }

    // Anything else starts the note.
    noteStarted = true;
    noteWords.push(raw);
  }

  // A discount written as an amount is in the item currency, which may come later in the line.
  if (discountRaw) out.discount = { minor: amountToMinor(discountRaw, out.currency) ?? 0 };

  const note = [noteWords.join(' '), ...rest].join('\n').trim();
  if (note) out.note = note;
  return out;
}

export interface InvoiceTotals {
  itemMinor: number;
  discountMinor: number;
  feePercent: number;
  feeMinor: number;
  totalMinor: number;
  /** Rials (shown as toman), rounded up to 1,000 toman. Null when no rate is known. */
  tomanRials: number | null;
  /** Toman per 1 unit of the item currency. */
  tomanRate: number | null;
}

/**
 * Works out the totals. `rialRate` = rials per 1 unit of the item currency (from the FX table),
 * used when the command has no rate:.
 */
export function computeInvoice(inv: InvoiceInput, defaultFeePercent: number, rialRate: number | undefined): InvoiceTotals {
  const itemMinor = (inv.amountMinor ?? 0) * inv.qty;
  const discountMinor = Math.min(itemMinor,
    inv.discount?.percent !== undefined ? Math.round(itemMinor * inv.discount.percent / 100) : inv.discount?.minor ?? 0);
  const net = itemMinor - discountMinor;
  const feePercent = inv.feePercent ?? defaultFeePercent;
  const feeMinor = Math.ceil(net * feePercent / 100);
  const totalMinor = net + feeMinor;

  let tomanRials: number | null = null;
  let tomanRate: number | null = null;
  if (inv.currency === 'IRT' || inv.currency === 'IRR') {
    tomanRials = totalMinor;
  } else {
    tomanRate = inv.tomanRate ?? (rialRate ? rialRate / 10 : null);
    if (tomanRate) tomanRials = roundUp(Math.ceil(toMajor(totalMinor, inv.currency) * tomanRate * 10), 10_000);
  }
  return { itemMinor, discountMinor, feePercent, feeMinor, totalMinor, tomanRials, tomanRate };
}

/** Shows that a password exists without showing it: "s•••••3" for long ones, "•••••" otherwise. */
export function maskSecret(secret: string): string {
  const chars = [...secret];
  if (chars.length < 8) return '•'.repeat(Math.max(5, chars.length));
  return chars[0] + '•'.repeat(chars.length - 2) + chars[chars.length - 1];
}

const L = {
  fa: {
    title: '🧾 <b>فاکتور پی‌چی</b>', no: 'شماره سفارش', date: 'تاریخ',
    service: 'سرویس', duration: 'مدت', qty: 'تعداد', account: 'ایمیل حساب', password: 'رمز عبور',
    passwordNote: 'نزد پی‌چی محفوظ است', price: 'مبلغ', discount: 'تخفیف', fee: 'کارمزد خدمات', total: 'جمع کل',
    toman: 'مبلغ قابل پرداخت', rate: 'نرخ هر {cur}', pay: 'روش پرداخت', valid: 'اعتبار قیمت تا',
    validNote: 'پس از این زمان، مبلغ تومانی با نرخ روز به‌روز می‌شود.', note: 'توضیحات',
    payHint: 'برای پرداخت، دکمه‌ی «پرداخت» زیر همین پیام را بزنید.', support: 'پشتیبانی: @paychi_support', tagline: 'پی‌چی، پرداخت‌کننده‌ی شما',
    units: { d: 'روز', m: 'ماه', y: 'سال' },
  },
  en: {
    title: '🧾 <b>Paychi invoice</b>', no: 'Order no.', date: 'Date',
    service: 'Service', duration: 'Duration', qty: 'Quantity', account: 'Account email', password: 'Password',
    passwordNote: 'kept safe by Paychi', price: 'Price', discount: 'Discount', fee: 'Service fee', total: 'Total',
    toman: 'Amount to pay', rate: 'Rate per {cur}', pay: 'Payment method', valid: 'Price valid until',
    validNote: 'After this time the toman amount is updated to the day\'s rate.', note: 'Note',
    payHint: 'To pay, tap the "Pay" button under this message.', support: 'Support: @paychi_support', tagline: 'Paychi, the one who pays for you',
    units: { d: 'day(s)', m: 'month(s)', y: 'year(s)' },
  },
};

const fmtNum = (n: number, lang: Lang, digits = 0) =>
  new Intl.NumberFormat(lang === 'fa' ? 'fa-IR' : 'en-US', { maximumFractionDigits: digits }).format(n);

export interface RenderOptions { number: string; date: Date; lang: Lang; defaultValidMinutes: number; payButton?: boolean }

/** The customer-facing invoice: safe to forward (the password is masked). */
export function renderInvoice(inv: InvoiceInput, t: InvoiceTotals, o: RenderOptions): string {
  const lang = o.lang;
  const s = L[lang];
  const money = (minor: number) => formatMoney(minor, inv.currency === 'IRT' ? 'IRR' : inv.currency, lang);
  const row = (icon: string, label: string, value: string) => `${icon} ${label}: ${value}`;
  const lines: string[] = [s.title, ''];
  lines.push(row('🔖', s.no, `<code>${o.number}</code>`));
  lines.push(row('📅', s.date, formatDate(o.date, lang)));
  lines.push('');
  if (inv.service) lines.push(row('🛒', s.service, escapeHtml(inv.service)));
  if (inv.duration) lines.push(row('⏳', s.duration, `${fmtNum(inv.duration.n, lang)} ${s.units[inv.duration.unit]}`));
  if (inv.qty > 1) lines.push(row('🔢', s.qty, fmtNum(inv.qty, lang)));
  if (inv.email) lines.push(row('👤', s.account, escapeHtml(inv.email)));
  if (inv.password) lines.push(row('🔑', s.password, `${maskSecret(inv.password)} (${s.passwordNote})`));

  if (inv.amountMinor) {
    lines.push('');
    lines.push(row('💵', s.price, money(t.itemMinor)));
    if (t.discountMinor) lines.push(row('🎁', s.discount, '−' + money(t.discountMinor)));
    lines.push(row('➕', `${s.fee} (${fmtNum(t.feePercent, lang, 2)}٪)`.replace('٪', lang === 'fa' ? '٪' : '%'), money(t.feeMinor)));
    lines.push('━━━━━━━━━━━━');
    lines.push(row('💰', `<b>${s.total}</b>`, `<b>${money(t.totalMinor)}</b>`));
    if (t.tomanRials !== null && inv.currency !== 'IRT' && inv.currency !== 'IRR') {
      lines.push(row('🇮🇷', `<b>${s.toman}</b>`, `<b>${formatMoney(t.tomanRials, 'IRR', lang)}</b>`));
      if (t.tomanRate) lines.push(`<i>${s.rate.replace('{cur}', inv.currency)}: ${formatMoney(Math.round(t.tomanRate * 10), 'IRR', lang)}</i>`);
    }
  }

  if (inv.payMethod) lines.push('', row('💳', s.pay, PAY_LABELS[inv.payMethod][lang]));
  const minutes = inv.validMinutes ?? (t.tomanRate ? o.defaultValidMinutes : 0);
  if (minutes > 0) {
    lines.push(row('⏰', s.valid, formatDate(new Date(o.date.getTime() + minutes * 60_000), lang)));
    if (t.tomanRate) lines.push(`<i>${s.validNote}</i>`);
  }
  if (inv.note) lines.push('', row('📝', s.note, escapeHtml(inv.note)));
  if (o.payButton) lines.push('', `👇 ${s.payHint}`);
  lines.push('', s.support, `<i>${s.tagline}</i>`);
  return lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
}

export const INVOICE_HELP = [
  '<b>🧾 Invoice builder</b> 🔵 new',
  '',
  '<code>/order $20 14% console.x.ai client@gmail.com pass123 your note</code>',
  '',
  'Any order. Recognised by shape:',
  '• Amount: <code>$20</code> <code>20$</code> <code>20usd</code> <code>€15</code> <code>20 USDT</code> <code>2500000t</code> (toman)',
  '• Fee: <code>14%</code> (left out = standard fee)',
  '• Service: <code>console.x.ai</code> or a link',
  '• Account: <code>email@x.com</code>, then the next word is the password (or <code>pass:…</code>)',
  '• Duration: <code>1m</code> <code>3m</code> <code>1y</code> <code>30d</code> · Quantity: <code>x2</code>',
  '• Customer: <code>@username</code> or <code>tg:123456</code> (they get the quote and pay buttons in the bot right away)',
  '• Payment: <code>card</code> <code>ipg</code> <code>wallet</code> <code>usdt</code> or <code>pay:card</code>',
  '• Discount: <code>off:2</code> or <code>off:10%</code> · Toman rate: <code>rate:105000</code>',
  '• Price valid for: <code>exp:2h</code> <code>exp:30m</code> <code>exp:1d</code> (default 2h)',
  '• Re-price an existing order: <code>PC-ABC234</code> · Language: <code>en</code> (default: the customer\'s, else Persian)',
  '• Note: the rest of the line, and any further lines (or <code>note:…</code>)',
  '',
  'This creates a real order (quoted, with the login saved encrypted) and gives you an invoice to forward. Its Pay button opens the order in the bot; with no customer named, whoever opens it first becomes the customer. The invoice masks the password, and your command message is deleted. <code>/order PC-ABC234</code> alone still opens that order.',
].join('\n');
