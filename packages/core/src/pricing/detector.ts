import type { AiPriceReader } from './ai.ts';
import { extractFromHtml, htmlToText, type DetectedPrice } from './extract.ts';

export type PageFetch = (url: string) => Promise<{ html: string; contentType: string } | null>;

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
  return { html: (await res.text()).slice(0, 3_000_000), contentType };
};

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

  async fromFile(bytes: Buffer, mime: string, caption?: string | null): Promise<DetectedPrice | null> {
    if (!this.ai) return null;
    if (!/^(image\/(jpeg|png|gif|webp)|application\/pdf)$/.test(mime)) return null;
    return this.ai.fromFile(bytes, mime, caption).catch(err => { console.error('AI invoice read failed', err); return null; });
  }
}
