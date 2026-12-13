import { currencyExponent, normalizeCurrency } from '../money.ts';
import { htmlToText } from './extract.ts';
import { hostOf, rootDomain } from '../links.ts';
import type { PlanSource } from './sources.ts';

export interface PlanOption {
  /** e.g. "Plus · monthly" */
  name: string;
  amountMinor: number;
  currency: string;
  /** jsonld | page | appstore | ai | paid (from an order we completed) */
  source: string;
  /** Introductory offer shown with the plan. Usually for new accounts only, so never used as the price. */
  offer?: PlanOffer;
  /** Crossed-out old price: the site is selling the plan at a discount right now. */
  wasMinor?: number;
}

export interface PlanOffer {
  /** 0 for a free trial */
  amountMinor: number;
  currency: string;
  /** "first month", "3 months" */
  length: string;
}

const SYMBOLS: Record<string, string> = { '$': 'USD', 'US$': 'USD', '€': 'EUR', '£': 'GBP', '₺': 'TRY', '₽': 'RUB' };
const PRICE_RE = /(US\$|\$|€|£|₺|₽)\s?(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)|\b(USD|EUR|GBP|TRY|AED)\s?(\d+(?:[.,]\d{1,2})?)|(\d+(?:[.,]\d{1,2})?)\s?(USD|EUR|GBP|TRY|AED)\b/;

function minor(amount: string, currency: string): number | null {
  let s = amount.replace(/\s/g, '');
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10 ** currencyExponent(currency)) : null;
}

function period(text: string): string | null {
  const t = text.toLowerCase();
  if (/\/\s?(mo|month)\b|per month|monthly|a month|billed monthly/.test(t)) return 'monthly';
  if (/\/\s?(yr|year)\b|per year|billed up front|yearly|annual|a year|billed annually/.test(t)) return 'yearly';
  if (/one[- ]time|lifetime/.test(t)) return 'one-time';
  return null;
}

/** Text right after a price that says it is only an introductory offer. */
const PROMO_RE = /^\W*(USD|EUR|GBP)?\W*(for\s+(the\s+)?(first|\d+|one|two|three)\b|first\s+(month|year|\d+)|(free\s+)?trial|intro)/i;
/** A monthly rate you only get by paying for a year up front. */
const YEARLY_COMMITMENT_RE = /annual|billed\s+(yearly|once a year)|\byearly\b/i;
const UNIT_RE = /\bper\s+(gb|tb|token|request|minute|hour|seat\s+hour)\b|\/\s?(gb|tb)\b/i;

const OFFER_LENGTH_RE = /^\W*(?:USD|EUR|GBP)?\W*(?:for\s+)?(?:the\s+)?(first\s+(?:month|year|\d+\s+months)|\d+\s+(?:day|week|month|year)s?)\b/i;
/** "50% off for 3 months", "20% off your first year", "first month 50% off" */
const PERCENT_RE = /\b(\d{1,2})\s?%\s+off\s+(?:for\s+)?(?:your\s+|the\s+)?(first\s+(?:month|year|\d+\s+months)|\d+\s+months?)\b|\b(first\s+(?:month|year|\d+\s+months))\s+(\d{1,2})\s?%\s+off\b/i;
/** Crossed-out old prices. */
const STRUCK_RE = /<(s|del|strike)(?:\s[^>]*)?>([\s\S]*?)<\/\1>|<(\w+)\s[^>]*(?:line-through|strikethrough)[^>]*>([\s\S]*?)<\/\3>/gi;

/** "$100 a month in credits", "save $40 a year": amounts that are not the plan's price. */
const NOT_PRICE_RE = /\b(credits?|off|sav(e|ings?)|value|worth)\b/i;

interface CardPrice { amountMinor: number; currency: string; period: string; perSeat: boolean; offer?: PlanOffer; wasMinor?: number }

/**
 * The regular prices on a pricing card, monthly and yearly. $0 and introductory
 * offers ("$1 first month, then $6") are kept apart as the plan's offer, never
 * used as its price. Monthly rates that need a yearly payment are skipped:
 * quoting those as monthly would be wrong. Empty when nothing is clear.
 */
function cardPrices(html: string): CardPrice[] {
  const struck: string[] = [];
  const text = clean(html.replace(STRUCK_RE, (_all, _t1, a, _t2, b) => { struck.push(clean(a ?? b ?? '')); return ' '; })).slice(0, 300);
  const hits = [...text.matchAll(new RegExp(PRICE_RE.source, 'g'))];
  const perSeat = /\bper\s+(seat|user|member|editor)\b/i.test(text);
  const out: CardPrice[] = [];
  let offer: PlanOffer | undefined;
  for (const [i, m] of hits.entries()) {
    const currency = m[1] ? SYMBOLS[m[1]]! : normalizeCurrency((m[3] ?? m[6])!);
    const raw = (m[2] ?? m[4] ?? m[5])!;
    const amountMinor = /^0([.,]0+)?$/.test(raw) ? 0 : minor(raw, currency);
    if (amountMinor === null) continue;
    const end = m.index + m[0].length;
    const rest = text.slice(end, Math.min(end + 60, hits[i + 1]?.index ?? Infinity))
      // "$99 /mo Billed yearly, $990": that label belongs to the next price.
      .replace(/billed\s+(yearly|annually)\s*[,:]\s*$/i, '')
      // "$50 /mo, save 20% with yearly billing" advertises the other option; $50 is the monthly price.
      .replace(/\bsave\s+(up\s+to\s+)?\d+\s?%\s+(with|on|when|by)\b.*$/i, '');
    if (amountMinor === 0 || PROMO_RE.test(rest)) {
      const length = rest.match(OFFER_LENGTH_RE)?.[1];
      // An offer comes before the regular price on the card.
      if (length && !out.length) offer ??= { amountMinor, currency, length: length.toLowerCase() };
      continue;
    }
    const per = period(rest);
    if (!per || UNIT_RE.test(rest) || out.some(p => p.period === per)) continue;
    if (per === 'monthly' && YEARLY_COMMITMENT_RE.test(rest)) continue;
    if (out.length) {
      // After the first price, only add a yearly total that fits the monthly one.
      const monthly = out.find(p => p.period === 'monthly');
      if (NOT_PRICE_RE.test(rest) || per === 'one-time') continue;
      if (per === 'yearly' && monthly && (currency !== monthly.currency || amountMinor < monthly.amountMinor * 6 || amountMinor > monthly.amountMinor * 12)) continue;
    }
    out.push({ amountMinor, currency, period: per, perSeat });
  }
  const first = out.find(p => p.period === 'monthly') ?? out[0];
  if (first && !offer && hits[0]) {
    // "3 months free for new subscribers, then $11.99/month"
    const free = text.slice(0, hits[0].index).match(/\b(\d+\s+(?:day|week|month)s?)\s+free\b/i);
    if (free) offer = { amountMinor: 0, currency: first.currency, length: free[1]!.toLowerCase() };
  }
  const pct = text.match(PERCENT_RE);
  if (first && !offer && pct) {
    const off = Number(pct[1] ?? pct[4]);
    if (off > 0) offer = { amountMinor: Math.round(first.amountMinor * (100 - off) / 100), currency: first.currency, length: (pct[2] ?? pct[3])!.toLowerCase() };
  }
  if (first && offer && offer.currency === first.currency) first.offer = offer;
  const old = struck.map(x => x.match(PRICE_RE)).find(Boolean);
  if (first && old) {
    const currency = old[1] ? SYMBOLS[old[1]]! : normalizeCurrency((old[3] ?? old[6])!);
    const was = minor((old[2] ?? old[4] ?? old[5])!, currency);
    // More than 5 times the price is more likely a yearly total than a discount.
    if (was && currency === first.currency && was > first.amountMinor && was <= first.amountMinor * 5) first.wasMinor = was;
  }
  // Monthly first, whatever the order on the page.
  return out.sort((x, y) => Number(y.period === 'monthly') - Number(x.period === 'monthly'));
}

const clean = (s: string) => htmlToText(s).replace(/\s+/g, ' ').trim();

/** All schema.org offers that carry a name or sit under a named product. */
function plansFromJsonLd(html: string): PlanOption[] {
  const out: PlanOption[] = [];
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try { data = JSON.parse(m[1]!.trim()); } catch { continue; }
    const walk = (node: unknown, parentName?: string) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(n => walk(n, parentName));
      const o = node as Record<string, unknown>;
      const name = typeof o.name === 'string' ? o.name : parentName;
      if ((o.price !== undefined || o.lowPrice !== undefined) && typeof o.priceCurrency === 'string' && name) {
        const currency = normalizeCurrency(o.priceCurrency);
        const amountMinor = minor(String(o.price ?? o.lowPrice), currency);
        if (amountMinor) out.push({ name: name.slice(0, 40), amountMinor, currency, source: 'jsonld' });
      }
      for (const v of Object.values(o)) walk(v, name);
    };
    walk(data);
  }
  return out;
}

/**
 * Pricing pages are usually cards: a heading with the plan name, then the
 * price. Walk the headings and take the regular price under each one.
 */
function plansFromHeadings(html: string): PlanOption[] {
  const body = html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ');
  const parts = body.split(/(?=<h[1-4][\s>])/i);
  const out: PlanOption[] = [];
  for (const part of parts) {
    const h = part.match(/^<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i);
    if (!h) continue;
    const name = clean(h[1]!).replace(/\s+(most popular|popular|recommended|best value|new)$/i, '').replace(/[\s\-–—·]+$/, '');
    // Everything after the FAQ is questions and answers, not plans.
    if (FAQ_RE.test(name)) break;
    if (!looksLikePlanName(name)) continue;
    // The price has to sit near the plan name, like on a pricing card, and say how often you pay.
    for (const p of cardPrices(part.slice(h[0].length))) {
      out.push({ name: `${name} · ${p.period}${p.perSeat ? ' per seat' : ''}`, amountMinor: p.amountMinor, currency: p.currency, source: 'page', ...(p.offer ? { offer: p.offer } : {}), ...(p.wasMinor ? { wasMinor: p.wasMinor } : {}) });
    }
  }
  return dropConflicts(out);
}

/** Comparison tables with the plan and its price in the column heads: <th>Pro <div>$19.99/mo</div></th>. */
function plansFromTable(html: string): PlanOption[] {
  const out: PlanOption[] = [];
  const body = html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ');
  for (const m of body.matchAll(/<th(?:\s[^>]*)?>([\s\S]*?)<\/th>/gi)) {
    const text = clean(m[1]!.replace(STRUCK_RE, ' '));
    const at = text.search(PRICE_RE);
    const name = at > 0 ? text.slice(0, at).trim() : '';
    if (!looksLikePlanName(name)) continue;
    const p = cardPrices(m[1]!)[0];
    if (p) out.push({ name: `${name} · ${p.period}${p.perSeat ? ' per seat' : ''}`, amountMinor: p.amountMinor, currency: p.currency, source: 'page' });
  }
  return dropConflicts(out);
}

/** The same name at two prices (tiers, billing toggles, regions) can't be told apart, so neither is shown. */
function dropConflicts(plans: PlanOption[]): PlanOption[] {
  return plans.filter(p => plans.every(q => q.name.toLowerCase() !== p.name.toLowerCase() || (q.amountMinor === p.amountMinor && q.currency === p.currency)));
}

/** "Standard with ads: $8.99 / month" lines, as on help pages. */
function plansFromList(html: string): PlanOption[] {
  const out: PlanOption[] = [];
  for (const part of html.split(/(?=<(?:li|p|tr|h[1-6])[\s>])/i)) {
    const line = clean(part);
    const m = line.match(/^([^:]{2,32}?)\s*:\s*(.+)$/);
    if (!m || !looksLikePlanName(m[1]!)) continue;
    const p = cardPrices(m[2]!)[0];
    if (p) out.push({ name: `${m[1]} · ${p.period}`, amountMinor: p.amountMinor, currency: p.currency, source: 'page' });
  }
  return dropConflicts(out);
}

/** "Canva Pro - Monthly", "Duo monthly" -> "Canva Pro · monthly", "Duo · monthly", so names compare equal. */
export function normalizePlanName(raw: string, defaultPeriod?: string): string {
  const s = raw.replace(/\s+/g, ' ').trim();
  const m = s.match(/^(.+?)[\s\-–—·(]+(monthly|1 month|yearly|annual|annually|1 year)\)?(\s+subscription)?$/i);
  if (m) return `${m[1]} · ${/month/i.test(m[2]!) ? 'monthly' : 'yearly'}`;
  return defaultPeriod && !/\d\s+(month|year)s?\b|· /i.test(s) ? `${s} · ${defaultPeriod}` : s;
}

/**
 * In-app purchases on an App Store page. Apple lists old and new prices of one
 * plan side by side, most bought first, so the first one is kept. Entries that
 * don't name a period are only used when the prices make it obvious.
 */
function plansFromAppStore(html: string, source: PlanSource): PlanOption[] {
  const at = html.indexOf('In-App Purchases</dt>');
  if (at < 0) return [];
  const section = html.slice(at, html.indexOf('</dd>', at) >>> 0);
  const groups = new Map<string, number[]>();
  for (const li of section.split(/<li[\s>]/i).slice(1)) {
    const m = clean('<li ' + li).match(/^(.+?)\s+\$([\d.,]+)$/);
    const amount = m && minor(m[2]!, 'USD');
    if (!m || !amount || (source.keep && !source.keep.test(m[1]!))) continue;
    const name = normalizePlanName(m[1]!);
    const list = groups.get(name) ?? groups.set(name, []).get(name)!;
    if (!list.includes(amount)) list.push(amount);
  }
  const out: PlanOption[] = [];
  const add = (name: string, amountMinor: number) => {
    if (!out.some(p => p.name === name)) out.push({ name, amountMinor, currency: 'USD', source: 'appstore' });
  };
  for (const [name, amounts] of groups) {
    if (/ · |\d\s+(month|year)s?\b/i.test(name)) { add(name, amounts[0]!); continue; }
    if (!source.period) continue;
    const [low, high, ...more] = [...amounts].sort((a, b) => a - b);
    if (high === undefined) add(`${name} · ${source.period}`, low!);
    else if (!more.length && high >= low! * 8 && high <= low! * 12) { add(`${name} · monthly`, low!); add(`${name} · yearly`, high); }
  }
  return out;
}

/** Reads a known price page (see sources.ts). */
export function extractFromSource(html: string, source: PlanSource): PlanOption[] {
  let body = html;
  if (source.after) {
    const at = html.search(source.after);
    if (at < 0) return [];
    body = html.slice(at);
  }
  if (source.layout === 'appstore') return plansFromAppStore(body, source).slice(0, 10);
  const plans = source.layout === 'list' ? plansFromList(body) : extractPlans(body);
  return dedupePlans(plans
    .map(p => ({ ...p, name: p.name.includes(' · ') ? p.name : normalizePlanName(p.name, source.period) }))
    .filter(p => !source.keep || source.keep.test(p.name)));
}

const FAQ_RE = /\b(faq|frequently asked|questions|q\s?&\s?a)\b|پرسش|سوالات/i;
const NOT_A_PLAN_RE = /\b(api|credits?|tokens?|storage|add-?ons?|extras?|usage|compare|features?|pricing|plans?|billing|payment|enterprise sales|contact)\b/i;

function looksLikePlanName(name: string): boolean {
  // Numbers are usually amounts or dates, but "Ultra 20x" is a plan.
  if (!name || name.length > 32 || /\d{2,}/.test(name.replace(/\b\d+x\b/gi, ''))) return false;
  if (/[?؟:]/.test(name)) return false;
  if (/^(how|what|why|can|do|does|is|are|which|when|where|will|who)\b/i.test(name)) return false;
  if (name.split(/\s+/).length > 4) return false;
  return !NOT_A_PLAN_RE.test(name);
}

export function dedupePlans(plans: PlanOption[], max = 10): PlanOption[] {
  const seen = new Set<string>();
  return plans.filter(p => {
    const k = `${p.name.toLowerCase()}|${p.amountMinor}|${p.currency}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, max);
}

/** Every plan with a price found on a page. */
export function extractPlans(html: string): PlanOption[] {
  const fromLd = plansFromJsonLd(html);
  if (fromLd.length >= 2) return dedupePlans(fromLd);
  // One stray match is more likely a mistake than a pricing table.
  const several = (plans: PlanOption[]) => new Set(plans.map(p => p.name.split(' · ')[0])).size >= 2;
  const fromPage = [plansFromHeadings(html), plansFromTable(html)].find(several) ?? [];
  return dedupePlans([...fromLd, ...fromPage]);
}

/** Links on the page (and common paths) that probably lead to plans and prices, same site only. */
export function pricingCandidates(html: string, pageUrl: string): string[] {
  let base: URL;
  try { base = new URL(pageUrl); } catch { return []; }
  const root = rootDomain(base.hostname.replace(/^www\./, ''));
  const found: string[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = m[1]!, text = clean(m[2]!);
    if (!/pric|plan|premium|subscri|upgrade|pro\b|membership|قیمت|تعرفه/i.test(href + ' ' + text)) continue;
    try {
      const u = new URL(href, base);
      const h = hostOf(u.href);
      if (h && (h === root || h.endsWith('.' + root))) found.push(u.href.split('#')[0]!);
    } catch { /* ignore */ }
  }
  for (const p of ['/pricing', '/plans', '/premium', '/subscribe']) found.push(new URL(p, base.origin).href);
  return [...new Set(found)].filter(u => u !== pageUrl).slice(0, 6);
}
