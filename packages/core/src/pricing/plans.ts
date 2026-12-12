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
  if (/\/\s?(yr|year)\b|per year|yearly|annual|a year|billed annually/.test(t)) return 'yearly';
  if (/one[- ]time|lifetime/.test(t)) return 'one-time';
  return null;
}

/** Text right after a price that says it is only an introductory offer. */
const PROMO_RE = /^\W*(USD|EUR|GBP)?\W*(for\s+(the\s+)?(first|\d+|one|two|three)\b|first\s+(month|year|\d+)|(free\s+)?trial|intro)/i;
/** A monthly rate you only get by paying for a year up front. */
const YEARLY_COMMITMENT_RE = /annual|billed\s+(yearly|once a year)|\byearly\b/i;
const UNIT_RE = /\bper\s+(gb|tb|token|request|minute|hour|seat\s+hour)\b|\/\s?(gb|tb)\b/i;

/**
 * The regular price on a pricing card. Skips $0 and introductory offers
 * ("$1 first month, then $6"), and monthly rates that need a yearly payment:
 * quoting those as monthly would be wrong. Null when nothing is clear.
 */
function cardPrice(text: string): { amountMinor: number; currency: string; period: string; perSeat: boolean } | null {
  const hits = [...text.matchAll(new RegExp(PRICE_RE.source, 'g'))];
  for (const [i, m] of hits.entries()) {
    const currency = m[1] ? SYMBOLS[m[1]]! : normalizeCurrency((m[3] ?? m[6])!);
    const amountMinor = minor((m[2] ?? m[4] ?? m[5])!, currency);
    if (!amountMinor) continue;
    const end = m.index + m[0].length;
    const rest = text.slice(end, Math.min(end + 60, hits[i + 1]?.index ?? Infinity))
      // "$99 /mo Billed yearly, $990": that label belongs to the next price.
      .replace(/billed\s+(yearly|annually)\s*[,:]\s*$/i, '');
    const per = period(rest);
    if (!per || PROMO_RE.test(rest) || UNIT_RE.test(rest)) continue;
    if (per === 'monthly' && YEARLY_COMMITMENT_RE.test(rest)) continue;
    return { amountMinor, currency, period: per, perSeat: /\bper\s+(seat|user|member|editor)\b/i.test(text) };
  }
  return null;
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
    const p = cardPrice(clean(part.slice(h[0].length)).slice(0, 300));
    if (!p) continue;
    out.push({ name: `${name} · ${p.period}${p.perSeat ? ' per seat' : ''}`, amountMinor: p.amountMinor, currency: p.currency, source: 'page' });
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
    const p = cardPrice(m[2]!);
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
  if (source.layout === 'appstore') return plansFromAppStore(body, source).slice(0, 8);
  const plans = source.layout === 'list' ? plansFromList(body) : extractPlans(body);
  return dedupePlans(plans
    .map(p => ({ ...p, name: p.name.includes(' · ') ? p.name : normalizePlanName(p.name, source.period) }))
    .filter(p => !source.keep || source.keep.test(p.name)));
}

const FAQ_RE = /\b(faq|frequently asked|questions|q\s?&\s?a)\b|پرسش|سوالات/i;
const NOT_A_PLAN_RE = /\b(api|credits?|tokens?|storage|add-?ons?|extras?|usage|compare|features?|pricing|plans?|billing|payment|enterprise sales|contact)\b/i;

function looksLikePlanName(name: string): boolean {
  if (!name || name.length > 32 || /\d{2,}/.test(name)) return false;
  if (/[?؟:]/.test(name)) return false;
  if (/^(how|what|why|can|do|does|is|are|which|when|where|will|who)\b/i.test(name)) return false;
  if (name.split(/\s+/).length > 4) return false;
  return !NOT_A_PLAN_RE.test(name);
}

export function dedupePlans(plans: PlanOption[], max = 8): PlanOption[] {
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
  const fromCards = plansFromHeadings(html);
  // One stray card is more likely a mistake than a pricing table.
  return dedupePlans([...fromLd, ...(fromCards.length >= 2 ? fromCards : [])]);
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
