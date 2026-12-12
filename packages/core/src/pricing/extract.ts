import { currencyExponent, normalizeCurrency } from '../money.ts';

export interface DetectedPrice {
  amountMinor: number;
  currency: string;
  /** How it was found: jsonld, meta, microdata, text, ai-page, ai-file. */
  source: string;
  confidence: 'high' | 'medium' | 'low';
  note?: string | null;
}

const SYMBOLS: Record<string, string> = { '$': 'USD', 'US$': 'USD', '€': 'EUR', '£': 'GBP', '₺': 'TRY', '₽': 'RUB', '¥': 'JPY', 'AED': 'AED' };

function toMinor(amount: number | string, currency: string): number | null {
  let s = String(amount).trim().replace(/\s/g, '');
  // "1.234,56" (EU) -> "1234.56"; "1,234.56" -> "1234.56"
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 10 ** currencyExponent(currency));
}

function mk(amount: unknown, currency: unknown, source: string, confidence: DetectedPrice['confidence']): DetectedPrice | null {
  if (amount === undefined || amount === null || typeof currency !== 'string' || !/^[A-Za-z]{3,4}$/.test(currency)) return null;
  const c = normalizeCurrency(currency);
  const minor = toMinor(amount as string, c);
  return minor ? { amountMinor: minor, currency: c, source, confidence } : null;
}

function attr(tag: string, name: string): string | undefined {
  return tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1];
}

/** schema.org Product/Offer data, which most shops embed for search engines. */
function fromJsonLd(html: string): DetectedPrice | null {
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try { data = JSON.parse(m[1]!.trim()); } catch { continue; }
    const stack: unknown[] = [data];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) { stack.push(...node); continue; }
      const o = node as Record<string, unknown>;
      const price = o.price ?? o.lowPrice ?? (o.priceSpecification as Record<string, unknown> | undefined)?.price;
      const currency = o.priceCurrency ?? (o.priceSpecification as Record<string, unknown> | undefined)?.priceCurrency;
      const hit = mk(price, currency, 'jsonld', 'high');
      if (hit) return hit;
      stack.push(...Object.values(o));
    }
  }
  return null;
}

/** OpenGraph / product meta tags. */
function fromMeta(html: string): DetectedPrice | null {
  const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].map(m => m[0]);
  const get = (...names: string[]) => {
    for (const tag of metas) {
      const key = (attr(tag, 'property') ?? attr(tag, 'name') ?? attr(tag, 'itemprop'))?.toLowerCase();
      if (key && names.includes(key)) return attr(tag, 'content');
    }
  };
  return mk(get('product:price:amount', 'og:price:amount', 'price'), get('product:price:currency', 'og:price:currency', 'pricecurrency'), 'meta', 'high');
}

/** HTML microdata: <span itemprop="price" content="19.99"> + itemprop="priceCurrency". */
function fromMicrodata(html: string): DetectedPrice | null {
  const priceTag = html.match(/<[^>]+itemprop=["']price["'][^>]*>([^<]*)/i);
  const curTag = html.match(/<[^>]+itemprop=["']priceCurrency["'][^>]*>/i);
  if (!priceTag || !curTag) return null;
  return mk(attr(priceTag[0], 'content') ?? priceTag[1], attr(curTag[0], 'content'), 'microdata', 'medium');
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#36;/g, '$').replace(/&euro;/g, '€').replace(/&pound;/g, '£')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Price-looking strings in plain text ("$20.00", "€19,99", "USD 25", "25 EUR").
 * Only trusted when one price clearly dominates; otherwise it's a guess.
 */
/**
 * Rewrites prices typed in Persian, e.g. "۲۰ دلار" or "۱۹٫۹۹ یورو", into
 * "20 USD" / "19.99 EUR" so the normal price reader understands them.
 */
export function normalizePersianPrice(text: string): string {
  return text
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[٫]/g, '.').replace(/[٬،](?=\d{3}\b)/g, ',')
    .replace(/(\d)\s*(دلار|دلاری)/g, '$1 USD')
    .replace(/(\d)\s*(یورو|یوروئی)/g, '$1 EUR')
    .replace(/(\d)\s*پوند/g, '$1 GBP')
    .replace(/(\d)\s*(لیر|لیره)/g, '$1 TRY')
    .replace(/(\d)\s*درهم/g, '$1 AED')
    .replace(/(\d)\s*تتر/g, '$1 USDT');
}

export function fromText(text: string): DetectedPrice | null {
  const re = /(US\$|\$|€|£|₺|₽)\s?(\d[\d.,]*\d|\d)|\b(USD|EUR|GBP|TRY|AED|USDT)\s?(\d[\d.,]*\d|\d)|(\d[\d.,]*\d|\d)\s?(USD|EUR|GBP|TRY|AED|USDT)\b/g;
  const counts = new Map<string, { p: DetectedPrice; n: number; first: number }>();
  let i = 0;
  for (const m of text.matchAll(re)) {
    const currency = m[1] ? SYMBOLS[m[1]]! : (m[3] ?? m[6])!;
    const amount = m[2] ?? m[4] ?? m[5];
    const p = mk(amount, currency, 'text', 'low');
    if (!p) continue;
    const key = `${p.amountMinor}${p.currency}`;
    const e = counts.get(key);
    if (e) e.n++; else counts.set(key, { p, n: 1, first: i++ });
  }
  if (!counts.size) return null;
  const ranked = [...counts.values()].sort((a, b) => b.n - a.n || a.first - b.first);
  const best = ranked[0]!;
  return { ...best.p, confidence: counts.size === 1 ? 'medium' : 'low', note: counts.size > 1 ? `${counts.size} different prices on the page` : null };
}

/** Structured data first (reliable), then text patterns. */
export function extractFromHtml(html: string): DetectedPrice | null {
  return fromJsonLd(html) ?? fromMeta(html) ?? fromMicrodata(html) ?? fromText(htmlToText(html));
}
