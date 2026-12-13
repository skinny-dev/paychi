import { hostMatches, hostOf } from '../links.ts';

/**
 * Public pages that list a site's plans, for sites whose own pages hide prices
 * from servers, show them in a local currency, or bury them. US pages, so
 * prices are in dollars. What we read is still an estimate (≈) until an
 * operator approves it.
 */
export interface PlanSource {
  /** Domains this covers; the first one names the catalog product. */
  domains: string[];
  /** Hosts under those domains that sell something else (e.g. API credits). */
  except?: string[];
  url: string;
  /** cards: headings with a price under them. list: "Plan: $9.99 / month". appstore: App Store in-app purchases. */
  layout: 'cards' | 'list' | 'appstore';
  /** Only read what follows this text, e.g. the US section of a help page. */
  after?: RegExp;
  /** Plan names to keep; app stores also list credits, boosts and gifts. */
  keep?: RegExp;
  /** Billing period of entries that don't say one. */
  period?: 'monthly';
}

const appStore = (id: string) => `https://apps.apple.com/us/app/id${id}`;

export const PLAN_SOURCES: PlanSource[] = [
  { domains: ['netflix.com'], url: 'https://help.netflix.com/en/node/24926/us', layout: 'list', after: /Pricing \(US Dollar\)/ },
  { domains: ['spotify.com'], url: 'https://www.spotify.com/us/premium/', layout: 'cards' },
  { domains: ['chatgpt.com', 'openai.com'], except: ['platform.openai.com'], url: appStore('6448311069'), layout: 'appstore', keep: /^ChatGPT (Go|Plus|Pro)\b/i, period: 'monthly' },
  { domains: ['canva.com'], url: appStore('897446215'), layout: 'appstore', keep: /^Canva (Pro|Business|Teams)\b/i },
  { domains: ['claude.ai', 'claude.com', 'anthropic.com'], except: ['platform.claude.com', 'console.anthropic.com'], url: 'https://claude.com/pricing', layout: 'cards', keep: /^(Pro|Max|Ultra|Team)\b/i },
  { domains: ['perplexity.ai'], url: appStore('1668000334'), layout: 'appstore', keep: /^Perplexity (Pro|Max)\b/i, period: 'monthly' },
  { domains: ['capcut.com'], url: appStore('1500855883'), layout: 'appstore', keep: /^(Pro|Standard) Monthly\b/i },
  { domains: ['telegram.org'], url: appStore('686449807'), layout: 'appstore', keep: /^Telegram Premium\b/i, period: 'monthly' },
  { domains: ['discord.com'], url: 'https://discord.com/nitro', layout: 'cards' },
  { domains: ['music.apple.com'], url: 'https://www.apple.com/apple-music/', layout: 'cards' },
  // Google's AI plans (Gemini, AI Studio) are sold as Google One plans; AI Studio itself is an app with no prices in its HTML.
  { domains: ['gemini.google.com', 'aistudio.google.com', 'gemini.google', 'ai.google.dev'], url: 'https://one.google.com/about/plans?hl=en&gl=US', layout: 'cards', period: 'monthly', keep: /\bAI\b|Gemini|Ultra/i },
  { domains: ['one.google.com'], url: 'https://one.google.com/about/plans?hl=en&gl=US', layout: 'cards', period: 'monthly' },
  { domains: ['elevenlabs.io'], url: 'https://elevenlabs.io/pricing', layout: 'cards' },
];

export function planSourceFor(host: string): PlanSource | null {
  const s = PLAN_SOURCES.find(x => x.domains.some(d => hostMatches(host, d)));
  return s && !s.except?.some(d => hostMatches(host, d)) ? s : null;
}

/** Invoices and checkouts have their own amount; the site's plan list would be misleading. */
export function isInvoiceLink(url: string): boolean {
  const host = hostOf(url);
  if (!host) return false;
  return /^(pay|payments?|invoices?|checkout|billing|buy)\./.test(host) || /\/(invoices?|checkout|pay|receipts?)(\/|$|\?)/i.test(new URL(url).pathname);
}
