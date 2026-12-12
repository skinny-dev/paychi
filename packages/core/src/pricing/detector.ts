import type { AiPriceReader } from './ai.ts';
import { extractFromHtml, htmlToText, type DetectedPrice } from './extract.ts';
import { dedupePlans, extractFromSource, extractPlans, pricingCandidates, type PlanOption } from './plans.ts';
import { isInvoiceLink, planSourceFor } from './sources.ts';
import { hostOf, rootDomain } from '../links.ts';

/** `url` is where the request ended up after redirects. */
export type PageFetch = (url: string) => Promise<{ html: string; contentType: string; url?: string } | null>;

export const defaultPageFetch: PageFetch = async url => {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
    headers: {
      // A browser-like UA: many shops serve an empty shell or block obvious bots.
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'accept-language': 'en-US,en;q=0.9',
    },
  });
  if (!res.ok) return null;
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('html')) return null;
  return { html: (await res.text()).slice(0, 3_000_000), contentType, url: res.url };
};

/** False when a redirect left the site: those prices belong to another company. */
function sameSite(requested: string, landed: string | undefined): boolean {
  const a = hostOf(requested), b = hostOf(landed ?? requested);
  return !!a && !!b && rootDomain(a) === rootDomain(b);
}

/** Blocks fetching our own network: only public http(s) URLs. */
export function isFetchableUrl(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const h = u.hostname;
  return !(h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':'));
}

/**
 * Tries to find the price of a link or an invoice file:
 * 1. structured data in the page (schema.org, meta tags) - free and reliable
 * 2. Claude reading the page text, when structured data is missing or vague
 * 3. Claude reading an invoice photo / PDF
 */
export class PriceDetector {
  constructor(private ai: AiPriceReader | null, private fetchPage: PageFetch = defaultPageFetch) {}

  get aiEnabled() { return !!this.ai; }

  async fromUrl(url: string, opts: { allowAi?: boolean } = {}): Promise<DetectedPrice | null> {
    if (!isFetchableUrl(url)) return null;
    const page = await this.fetchPage(url).catch(() => null);
    if (!page) return null;
    const found = extractFromHtml(page.html);
    if (found && found.confidence !== 'low') return found;
    if (this.ai && opts.allowAi !== false) {
      const text = htmlToText(page.html);
      if (text.length > 40) {
        const viaAi = await this.ai.fromPage(url, text).catch(err => { console.error('AI price read failed', err); return null; });
        if (viaAi) return viaAi;
      }
    }
    return found;
  }

  /**
   * Finds the plans and prices for a site. Popular sites have a known price
   * page (sources.ts); for the rest, the page itself, then its pricing page
   * (links like /pricing, /plans, /premium). Uses AI only if configured
   * and nothing was found without it. Results are cached for a few hours.
   */
  async plansFromUrl(url: string): Promise<{ pageUrl: string; plans: PlanOption[] } | null> {
    if (!isFetchableUrl(url) || isInvoiceLink(url)) return null;
    const source = planSourceFor(hostOf(url)!);
    const key = source?.url ?? new URL(url).hostname + new URL(url).pathname;
    const hit = this.planCache.get(key);
    // "Nothing found" may just be a failed request, so that is retried sooner.
    if (hit && hit.at > Date.now() - (hit.value ? 6 * 3600_000 : 10 * 60_000)) return hit.value;

    const fetchSame = async (u: string) => {
      const page = await this.fetchPage(u).catch(() => null);
      return page && sameSite(u, page.url) ? page : null;
    };
    if (source) {
      const page = await fetchSame(source.url);
      const plans = page ? extractFromSource(page.html, source) : [];
      const value = plans.length ? { pageUrl: source.url, plans } : null;
      this.planCache.set(key, { at: Date.now(), value });
      return value;
    }

    const first = await fetchSame(url);
    let best: { pageUrl: string; plans: PlanOption[]; html: string } | null = first ? { pageUrl: url, plans: extractPlans(first.html), html: first.html } : null;
    if (!best || best.plans.length < 2) {
      for (const candidate of first ? pricingCandidates(first.html, url) : []) {
        if (!isFetchableUrl(candidate)) continue;
        const page = await fetchSame(candidate);
        if (!page) continue;
        const plans = extractPlans(page.html);
        if (plans.length > (best?.plans.length ?? 0)) best = { pageUrl: candidate, plans, html: page.html };
        if (plans.length >= 2) break;
      }
    }
    if (this.ai?.plansFromPage && best && best.plans.length < 2) {
      const viaAi = await this.ai.plansFromPage(best.pageUrl, htmlToText(best.html)).catch(() => []);
      if (viaAi.length) best = { ...best, plans: dedupePlans(viaAi) };
    }
    const value = best && best.plans.length ? { pageUrl: best.pageUrl, plans: best.plans } : null;
    this.planCache.set(key, { at: Date.now(), value });
    return value;
  }

  private planCache = new Map<string, { at: number; value: { pageUrl: string; plans: PlanOption[] } | null }>();

  async fromFile(bytes: Buffer, mime: string, caption?: string | null): Promise<DetectedPrice | null> {
    if (!this.ai) return null;
    if (!/^(image\/(jpeg|png|gif|webp)|application\/pdf)$/.test(mime)) return null;
    return this.ai.fromFile(bytes, mime, caption).catch(err => { console.error('AI invoice read failed', err); return null; });
  }
}
