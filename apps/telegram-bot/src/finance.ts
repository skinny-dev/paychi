// Text side of the books: reads what an operator types and lays out records. Pure functions only.
//
//   /buy PC-ABC234 2x 12usdt fee:0.2 rate:290000
//   مشتری: سارا
//   از: کیف پول تتر
//
// First line: parts recognised by shape, the rest is the title. Next lines: "key: value".
// A blank line starts another purchase.

import { costOf, currencyExponent, formatJalali, formatMoney, parseDate, splitProfit, type FinanceEntry, type FinanceInput, type FinanceStatus, type FinanceSummary, type Partner, type RateSource } from '@paychi/core';
import { amountToMinor, currencyOf, NUM, SYMBOLS, toAscii } from './invoice.ts';
import { escapeHtml } from './i18n.ts';

/** A record being filled in: amount and rate may still be missing. */
export interface FinanceDraft extends Omit<FinanceInput, 'unitMinor' | 'rate'> {
  unitMinor: number | null;
  rate: number | null;
  /** "Received = cost + this percent", worked out once the cost is known. */
  marginPercent?: number;
}

export interface FinancePatch extends Partial<FinanceInput> { marginPercent?: number; split?: number[]; feeText?: string }

type Field = 'fee' | 'rate' | 'src' | 'got' | 'margin' | 'split' | 'date' | 'qty' | 'paidFrom' | 'route' | 'receiptNo' | 'receiveMethod' | 'receiveRef' | 'customer' | 'title' | 'note';
const KEYS: Record<string, Field> = {
  fee: 'fee', 'کارمزد': 'fee', rate: 'rate', 'نرخ': 'rate', src: 'src', 'منبع نرخ': 'src', got: 'got', 'دریافتی': 'got',
  margin: 'margin', 'سود': 'margin', split: 'split', 'سهم': 'split', date: 'date', 'تاریخ': 'date', qty: 'qty', 'تعداد': 'qty',
  from: 'paidFrom', 'از': 'paidFrom', 'پرداخت از': 'paidFrom', via: 'route', 'مسیر': 'route', rcpt: 'receiptNo', 'رسید': 'receiptNo',
  by: 'receiveMethod', 'روش': 'receiveMethod', 'روش دریافت': 'receiveMethod', ref: 'receiveRef', 'پیگیری': 'receiveRef',
  who: 'customer', 'مشتری': 'customer', title: 'title', 'خرید': 'title', note: 'note', 'یادداشت': 'note',
};
const SOURCES: Record<string, RateSource> = {
  exact: 'exact', 'رسید': 'exact', 'قطعی': 'exact', 'دقیق': 'exact', live: 'live', 'لحظه ای': 'live', 'روز': 'live', est: 'estimated', 'تخمینی': 'estimated', 'تخمین': 'estimated',
};

// Arabic keyboard letters, half-spaces and Persian digits all read the same.
const plain = (s: string) => toAscii(s).replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/[\u200c\u200e\u200f]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const digits = (s: string) => toAscii(s).replace(/٬/g, ',').replace(/[\u200e\u200f]/g, '');
const number = (s: string): number | null => {
  const t = digits(s).replace(/\s*(تومان|toman|t)$/i, '').replace(/,/g, '').trim();
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
};

/** Reads one purchase. `error` is a short Persian explanation of what couldn't be read. */
export function parsePurchase(text: string): { patch: FinancePatch; error?: string } {
  const [first = '', ...rest] = text.trim().split('\n');
  const patch: FinancePatch = {};
  const title: string[] = [];
  let error: string | undefined;
  const bad = (what: string) => { error ??= what; };

  const set = (key: Field, raw: string) => {
    const value = raw.trim();
    switch (key) {
      case 'fee': return void (patch.feeText = value);
      case 'rate': {
        const guess = /^[~≈]/.test(value);
        const n = number(value.replace(/^[~≈]\s*/, ''));
        if (!n) return bad(`نرخ «${value}»`);
        patch.rate = n * 10;
        patch.rateSource ??= guess ? 'estimated' : 'exact';
        return;
      }
      case 'src': { const s = SOURCES[plain(value)]; return s ? void (patch.rateSource = s) : bad(`منبع نرخ «${value}»`); }
      case 'got': {
        if (value === '-') return void (patch.receivedRials = null);
        const n = number(value);
        return n === null ? bad(`دریافتی «${value}»`) : void (patch.receivedRials = Math.round(n * 10));
      }
      case 'margin': { const n = number(digits(value).replace(/%$/, '')); return n === null ? bad(`سود «${value}»`) : void (patch.marginPercent = n); }
      case 'split': {
        const parts = value.split(/[/،]/).map(p => number(digits(p).replace(/%\s*$/, '')));
        return parts.some(p => p === null) ? bad(`سهم «${value}»`) : void (patch.split = parts as number[]);
      }
      case 'date': { const d = parseDate(digits(value)); return d ? void (patch.date = d) : bad(`تاریخ «${value}»`); }
      case 'qty': { const n = number(value); return n && Number.isInteger(n) ? void (patch.qty = n) : bad(`تعداد «${value}»`); }
      default: patch[key] = value.slice(0, 200);
    }
  };

  // "مشتری: سارا رضایی" as the very first line is a line of its own, not a title.
  const lead = first.match(/^([^:=]+)[:=]\s+(.+)$/);
  const leadKey = lead && KEYS[plain(lead[1]!)];
  if (leadKey) set(leadKey, lead[2]!);
  const tokens = leadKey ? [] : first.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i]!, tok = digits(raw);
    let m: RegExpMatchArray | null;
    if ((m = raw.match(/^([^:=]+)[:=](.+)$/)) && KEYS[plain(m[1]!)]) { set(KEYS[plain(m[1]!)]!, m[2]!); continue; }
    if (/^#?pc-\w+$/i.test(tok)) { patch.orderRef = tok.replace(/^#/, '').toUpperCase(); continue; }
    if ((m = tok.match(/^(?:(\d+)(?:x|×|تا)|[x×](\d+))$/i))) { patch.qty = Number(m[1] ?? m[2]); continue; }
    if (/^\d+$/.test(tok) && tokens[i + 1] === 'تا') { patch.qty = Number(tok); i++; continue; }
    if (patch.unitMinor === undefined) {
      let cur: string | undefined, num: string | undefined;
      if ((m = tok.match(new RegExp(`^([$€£₺₽¥])(${NUM})$`)))) { cur = SYMBOLS[m[1]!]; num = m[2]; }
      else if ((m = tok.match(new RegExp(`^(${NUM})([$€£₺₽¥])$`)))) { cur = SYMBOLS[m[2]!]; num = m[1]; }
      else if ((m = tok.match(new RegExp(`^(${NUM})([a-z\u0600-\u06ff]+)$`, 'i')))) { cur = money(m[2]!); num = m[1]; }
      else if (new RegExp(`^${NUM}$`).test(tok) && tokens[i + 1] && money(tokens[i + 1]!)) { cur = money(tokens[i + 1]!); num = tok; i++; }
      const minor = cur && num ? amountToMinor(num, cur) : null;
      if (minor) { patch.unitMinor = minor; patch.currency = cur === 'IRT' ? 'IRR' : cur; continue; }
    }
    title.push(raw);
  }
  if (title.length) patch.title = title.join(' ');

  for (const line of rest) {
    if (!line.trim()) continue;
    const m = line.match(/^([^:=]+)[:=](.*)$/);
    const key = m && KEYS[plain(m[1]!)];
    if (key) set(key, m[2]!); else bad(`خط «${line.trim().slice(0, 60)}»`);
  }
  return error ? { patch, error } : { patch };
}

const MORE: Record<string, string> = { 'تتر': 'USDT', 'درهم': 'AED', 'لیر': 'TRY', 'پوند': 'GBP', 'روبل': 'RUB', 'یوان': 'CNY' };
const money = (w: string) => currencyOf(w) ?? MORE[plain(w)];

/** A blank line separates purchases. */
export const splitPurchases = (text: string) => text.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);

/**
 * Puts what was typed over what is known. `liveRate` is the market rate for the draft's currency;
 * it is only a guess for a purchase made on another day.
 */
export function applyPatch(base: FinanceDraft, patch: FinancePatch, ctx: { today: string; liveRate: (currency: string) => number | null; partners: Partner[] }): { draft: FinanceDraft; error?: string } {
  const { split, feeText, orderRef: _ref, ...fields } = patch;
  const draft: FinanceDraft = { ...base, ...fields };
  if (feeText !== undefined || draft.currency !== base.currency) {
    const n = feeText === undefined ? 0 : number(feeText);
    if (n === null) return { draft, error: `کارمزد «${feeText}»` };
    draft.feeMinor = Math.round(n * 10 ** currencyExponent(draft.currency)) * (draft.currency === 'IRR' ? 10 : 1);
  }
  if (draft.currency === 'IRR') { draft.rate = 1; draft.rateSource = 'exact'; }
  else if (patch.rate === undefined && (draft.rate === null || draft.currency !== base.currency)) {
    draft.rate = ctx.liveRate(draft.currency);
    draft.rateSource = patch.rateSource ?? 'live';
  }
  if (draft.rateSource === 'live' && draft.date !== ctx.today && patch.rate === undefined && (patch.date !== undefined || patch.currency !== undefined || base.rate === null) && patch.rateSource === undefined) draft.rateSource = 'estimated';
  if (patch.receivedRials !== undefined || patch.marginPercent !== undefined) {
    if (patch.marginPercent === undefined) draft.marginPercent = undefined;
    draft.note = (draft.note ?? '').split(' · ').filter(n => !MARGIN_NOTE.test(n)).join(' · ') || null; // no longer true
  }
  if (split) {
    const partners = base.shares?.length ? base.shares : ctx.partners;
    if (split.length !== partners.length || Math.abs(split.reduce((a, b) => a + b, 0) - 100) > 0.001) return { draft, error: `سهم‌ها: باید ${partners.length} عدد با جمع ۱۰۰ باشه` };
    draft.shares = partners.map((p, i) => ({ ...p, percent: split[i]! }));
  }
  return { draft: withMargin(draft) };
}

/** Works out "cost + percent", to the whole toman. */
export function withMargin(d: FinanceDraft): FinanceDraft {
  if (d.kind === 'expense') return { ...d, receivedRials: 0, marginPercent: undefined };
  if (d.marginPercent === undefined || !d.unitMinor || !d.rate) return d;
  const cost = costOf(d as FinanceInput).costRials;
  return { ...d, receivedRials: Math.round(cost * (1 + d.marginPercent / 100) / 10) * 10 };
}

/** What still has to be typed before the record can be saved; null when ready. */
export function missing(d: FinanceDraft): string | null {
  if (!d.title.trim()) return 'اسم خرید';
  if (!d.unitMinor) return 'مبلغ خرید، مثل 20usd';
  if (!d.rate) return `نرخ ${d.currency}، مثل نرخ:290000`;
  return null;
}

const MARGIN_NOTE = /^دریافتی با سود .+٪ حساب شده$/;

/** The final record. An amount worked out from a percent says so in its note. */
export function toInput(d: FinanceDraft): FinanceInput {
  const { marginPercent, ...rest } = d;
  const mark = marginPercent === undefined ? null : `دریافتی با سود ${fa(marginPercent)}٪ حساب شده`;
  return { ...rest, note: [rest.note, mark].filter(Boolean).join(' · ') || null } as FinanceInput;
}

// ---------- layout ----------

const fa = (n: number, digits = 2) => new Intl.NumberFormat('fa-IR', { maximumFractionDigits: digits }).format(n);
export const faNumber = fa;
const toman = (rials: number) => formatMoney(rials, 'IRR', 'fa');
const cash = (minor: number, currency: string) => formatMoney(minor, currency, 'fa');
export const faDate = (date: string) => formatJalali(date).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]!);

export const SOURCE_FA: Record<RateSource, string> = { exact: 'قطعی', live: 'نرخ روز', estimated: 'تخمینی' };
export const STATUS_FA: Record<FinanceStatus, string> = { complete: '✅ کامل', needs_rate: '🟠 منتظر نرخ دقیق', awaiting_payment: '🟡 منتظر پول مشتری' };

export function renderDraft(d: FinanceDraft, partners: Partner[]): string {
  const e = (s: string) => escapeHtml(s);
  const shares = d.shares?.length ? d.shares : partners;
  const ready = d.unitMinor && d.rate;
  const { totalMinor, costRials } = ready ? costOf(d as FinanceInput) : { totalMinor: 0, costRials: 0 };
  const counted = d.kind === 'expense' || (d.receivedRials !== null && d.rateSource !== 'estimated');
  const profit = (d.receivedRials ?? 0) - costRials;
  return [
    `<b>${e(d.title || '؟')}</b>${d.qty > 1 ? ` × ${fa(d.qty)}` : ''}`,
    [d.orderRef, faDate(d.date), d.customer && e(d.customer)].filter(Boolean).join(' · '),
    `خرید: ${d.unitMinor ? `${d.qty > 1 ? `${fa(d.qty)} × ` : ''}${cash(d.unitMinor, d.currency)}${d.feeMinor ? ` + ${cash(d.feeMinor, d.currency)} کارمزد = ${cash(totalMinor || d.qty * d.unitMinor + d.feeMinor, d.currency)}` : ''}` : '؟'}`,
    d.currency === 'IRR' ? '' : `نرخ ${d.currency}: ${d.rate ? `${toman(d.rate)} (${SOURCE_FA[d.rateSource]})` : '؟'}`,
    ready ? `هزینه: <b>${toman(costRials)}</b>` : '',
    d.kind === 'expense' ? 'هزینه‌ی جاری' : `دریافتی: ${d.receivedRials === null ? 'هنوز نیومده' : `<b>${toman(d.receivedRials)}</b>${d.marginPercent !== undefined ? ` (هزینه + ${fa(d.marginPercent)}٪)` : ''}`}`,
    ready && counted ? `سود: <b>${toman(profit)}</b>${d.kind === 'sale' && costRials ? ` (${fa(profit / costRials * 100, 1)}٪)` : ''}` : '',
    ...(ready && counted ? splitProfit(profit, shares).map((r, i) => `   ${e(shares[i]!.name)} (${fa(shares[i]!.percent)}٪): ${toman(r)}`) : []),
    ready && d.rateSource === 'estimated' ? '🟠 نرخ تخمینیه، تا وقتی نرخ دقیق رو نزنی توی سود نمیاد.' : '',
    ...([['پرداخت از', d.paidFrom], ['مسیر', d.route], ['رسید خرید', d.receiptNo], ['روش دریافت', d.receiveMethod], ['پیگیری', d.receiveRef], ['یادداشت', d.note]] as const)
      .filter(([, v]) => v).map(([k, v]) => `${k}: ${e(v!)}`),
  ].filter(Boolean).join('\n');
}

export function renderSummary(s: FinanceSummary, title: string): string {
  return [
    `💰 <b>مالی پی‌چی · ${title}</b>`, '',
    `دریافتی: ${toman(s.receivedRials)}`,
    `هزینه‌ی خرید: ${toman(s.costRials)}`,
    `سود فروش: ${toman(s.salesProfitRials)}`,
    `هزینه‌های جاری: ${toman(s.expenseRials)}`,
    `<b>سود خالص: ${toman(s.netRials)}</b>`,
    ...s.partners.map(p => `   ${escapeHtml(p.name)}: ${toman(p.rials)}`),
    s.awaiting.count ? `\n🟡 منتظر پول مشتری: ${fa(s.awaiting.count)} خرید، ${toman(s.awaiting.costRials)} هزینه` : '',
    s.needsRate.count ? `🟠 منتظر نرخ دقیق: ${fa(s.needsRate.count)} خرید، ${toman(s.needsRate.costRials)} هزینه` : '',
    s.currencies.length ? '\n<b>خرید به تفکیک ارز</b>' : '',
    ...s.currencies.map(c => c.currency === 'IRR' ? `تومان: ${toman(c.totalMinor)}` : `${cash(c.totalMinor, c.currency)}، میانگین نرخ ${fa(Math.round(c.avgRate / 10), 0)}`),
  ].filter(l => l !== '').join('\n');
}

/** Opens in Excel and Google Sheets. Amounts are plain numbers, in toman where the header says so. */
export function toCsv(entries: FinanceEntry[]): string {
  const partners = [...new Map(entries.flatMap(e => e.shares).map(s => [s.id, s.name])).entries()];
  const head = ['کد', 'سفارش', 'نوع', 'تاریخ', 'مشتری', 'خرید', 'تعداد', 'ارز', 'قیمت هر عدد', 'کارمزد خرید', 'جمع ارزی', 'نرخ (تومان)', 'منبع نرخ', 'هزینه (تومان)', 'دریافتی (تومان)', 'سود (تومان)',
    ...partners.map(([, name]) => `سهم ${name}`), 'پرداخت از', 'مسیر خرید', 'رسید خرید', 'روش دریافت', 'پیگیری دریافت', 'وضعیت', 'یادداشت'];
  const major = (minor: number, c: string) => c === 'IRR' ? minor / 10 : minor / 10 ** currencyExponent(c);
  const rows = entries.map(e => {
    const parts = e.profitRials === null ? [] : splitProfit(e.profitRials, e.shares);
    return [e.ref, e.orderRef, e.kind === 'sale' ? 'فروش' : 'هزینه جاری', formatJalali(e.date), e.customer, e.title, e.qty, e.currency === 'IRR' ? 'تومان' : e.currency,
      major(e.unitMinor, e.currency), major(e.feeMinor, e.currency), major(e.totalMinor, e.currency), e.currency === 'IRR' ? 1 : e.rate / 10, SOURCE_FA[e.rateSource], e.costRials / 10,
      e.receivedRials === null ? null : e.receivedRials / 10, e.profitRials === null ? null : e.profitRials / 10,
      ...partners.map(([id]) => { const i = e.shares.findIndex(s => s.id === id); return i < 0 || parts[i] === undefined ? null : parts[i]! / 10; }),
      e.paidFrom, e.route, e.receiptNo, e.receiveMethod, e.receiveRef, STATUS_FA[e.status].replace(/^\S+ /, ''), e.note];
  });
  return '\ufeff' + [head, ...rows].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

function cell(v: string | number | null): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(v);
  // Text typed by people must not run as a spreadsheet formula.
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${s.replace(/"/g, '""')}"`;
}

export const BUY_HELP = [
  '<b>ثبت خرید</b>', '',
  'برای سفارشی که توی رباته:', '<code>/buy PC-ABC234</code>', '',
  'برای خرید بیرون از ربات:',
  '<code>/buy 2x 12usdt Telegram Premium\nمشتری: سارا\nنرخ: 290000\nکارمزد: 0.2\nدریافتی: 8001000\nاز: کیف پول تتر</code>', '',
  'خط‌های دیگه (همه اختیاری):',
  'سود: ۱۴٪ (دریافتی رو خودش حساب می‌کنه) · تاریخ: ۱۴۰۵/۱۰/۰۵ · مسیر · رسید · روش · پیگیری · سهم: ۶۰/۴۰ · یادداشت', '',
  'نرخ و دریافتی به تومانه. نرخ تخمینی رو با ~ بنویس: <code>نرخ: ~290000</code>. اگه نرخ ننویسی، نرخ روز رو می‌ذارم.',
  'چند خرید با هم: بین هر دو تا یک خط خالی بذار.', '',
  'هزینه‌ی جاری: <code>/expense 6eur اجاره سرور</code>',
].join('\n');
