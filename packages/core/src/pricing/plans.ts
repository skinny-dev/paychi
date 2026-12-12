import { currencyExponent, normalizeCurrency } from '../money.ts';
import { htmlToText } from './extract.ts';
import { hostOf, rootDomain } from '../links.ts';

export interface PlanOption {
  /** e.g. "Plus · monthly" */
  name: string;
  amountMinor: number;
  currency: string;
  /** jsonld | page | ai | paid (from an order we completed) */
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

function priceIn(text: string): { amountMinor: number; currency: string; rest: string } | null {
  const m = text.match(PRICE_RE);
  if (!m) return null;
  const currency = m[1] ? SYMBOLS[m[1]]! : normalizeCurrency((m[3] ?? m[6])!);
  const amountMinor = minor((m[2] ?? m[4] ?? m[5])!, currency);
  return amountMinor ? { amountMinor, currency, rest: text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 60) } : null;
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
 * price. Walk the headings and take the first price under each one.
 */
function plansFromHeadings(html: string): PlanOption[] {
  const body = html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ');
  const parts = body.split(/(?=<h[1-4][\s>])/i);
  const out: PlanOption[] = [];
  for (const part of parts) {
    const h = part.match(/^<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i);
    if (!h) continue;
    const name = clean(h[1]!);
    // Everything after the FAQ is questions and answers, not plans.
    if (FAQ_RE.test(name)) break;
    if (!looksLikePlanName(name)) continue;
    // The price has to sit right under the plan name, like on a pricing card.
    const text = clean(part.slice(h[0].length)).slice(0, 200);
    const p = priceIn(text);
    if (!p) continue;
    // Pricing cards say how often you pay; a bare price under a heading is usually something else.
    const per = period(p.rest);
    if (!per) continue;
    if (/\bper\s+(gb|tb|token|request|minute|hour|seat\s+hour)\b|\/\s?(gb|tb)\b/i.test(p.rest)) continue;
    out.push({ name: `${name} · ${per}`, amountMinor: p.amountMinor, currency: p.currency, source: 'page' });
  }
  // One stray match is more likely a mistake than a pricing table.
  return out.length >= 2 ? out : [];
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
  return dedupePlans(fromLd.length >= 2 ? fromLd : [...fromLd, ...plansFromHeadings(html)]);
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
