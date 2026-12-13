import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import { normalizeCurrency, toMinor } from '../money.ts';
import type { DetectedPrice } from './extract.ts';
import type { PlanOption } from './plans.ts';

/** Reads a price out of page text or an invoice image/PDF. */
export interface AiPriceReader {
  fromPage(url: string, text: string): Promise<DetectedPrice | null>;
  fromFile(bytes: Buffer, mime: string, caption?: string | null): Promise<DetectedPrice | null>;
  /** All plans on a pricing page. Optional. */
  plansFromPage?(url: string, text: string): Promise<PlanOption[]>;
}

const Result = z.object({
  found: z.boolean(),
  amount: z.number().nullable().describe('Total the customer must pay, as a plain number, e.g. 20 or 19.99'),
  currency: z.string().nullable().describe('ISO 4217 code, e.g. USD, EUR; USDT for Tether'),
  item: z.string().nullable().describe('What is being bought, in a few words'),
  confidence: z.enum(['high', 'medium', 'low']),
  note: z.string().nullable().describe('Anything an operator should know: several plans, tax not included, monthly vs yearly, etc.'),
});

const Plans = z.object({
  plans: z.array(z.object({ name: z.string(), amount: z.number(), currency: z.string() })),
});

const SYSTEM = `You read checkout pages, product pages and invoices for a payment service and report the price the customer has to pay.
Report the total to pay (including tax and shipping if shown). If there are several plans or options and the request doesn't say which one, pick the one the page highlights or the cheapest, set confidence to low, and list the options in note.
If no price is visible, set found to false. Never guess a number that isn't shown.`;

/**
 * Claude-backed reader. Needs ANTHROPIC_API_KEY (or another credential the
 * SDK picks up). Server-side fallbacks are on so a rare refusal is retried on
 * the fallback model instead of failing.
 */
/**
 * Server-side refusal fallbacks exist only on some models (not Haiku), so
 * send them only where they're accepted.
 */
function fallbackParams(model: string): { betas?: string[]; fallbacks?: 'default' } {
  return /^claude-(opus-5|fable-5|sonnet-5-5|mythos-5)/.test(model)
    ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }
    : {};
}

/** Default model for Paychi's small reading jobs: cheap and quick. Override with PAYCHI_AI_MODEL. */
export const DEFAULT_AI_MODEL = 'claude-haiku-5-5';

/** Works out which service and plan a free-text request means. */
export interface AiRequestReader {
  intent(text: string, knownUrls: string[]): Promise<{ url: string; planWords: string[] } | null>;
  /** A short reply and quick-reply chips that move an unclear request forward. Optional. */
  clarify?(text: string, history: ClarifyTurn[], knownUrls: string[], lang: 'fa' | 'en'): Promise<ClarifyAnswer | null>;
}

export interface ClarifyTurn { role: 'customer' | 'assistant'; text: string }
export interface ClarifyAnswer { reply: string; options: string[]; url: string | null; planWords: string[] }

const Clarify = z.object({
  service_url: z.string().nullable().describe('Homepage of the service, once it is clear. null while unclear.'),
  plan_words: z.array(z.string()).describe('Plan and period words in English, lowercase, e.g. ["max", "yearly"]'),
  reply: z.string().describe('One or two short, friendly sentences to the customer, in their language'),
  options: z.array(z.string()).describe('2 to 4 short quick-reply choices the customer can tap, in their language'),
});

const Intent = z.object({
  service_url: z.string().nullable().describe('Homepage of the service the customer wants to pay for, e.g. https://claude.ai. null if unclear.'),
  plan_words: z.array(z.string()).describe('Plan and period words in English, lowercase, e.g. ["max", "yearly"]'),
});

export class ClaudeRequestReader implements AiRequestReader {
  private client: Anthropic;
  constructor(private model = process.env.PAYCHI_AI_MODEL || DEFAULT_AI_MODEL, client?: Anthropic) {
    this.client = client ?? new Anthropic();
  }

  async intent(text: string, knownUrls: string[]) {
    const res = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 2000,
      ...fallbackParams(this.model),
      output_config: { effort: 'low', format: betaZodOutputFormat(Intent) },
      system: `Customers of a payment service write (often in Persian) what they want to buy, e.g. "اشتراک کلاد مکس میخواستم" = Claude, plan Max.
Return the service's homepage URL and the plan/period words. Prefer one of these when it fits: ${knownUrls.join(', ')}.
If the message doesn't name a specific online service, return null for service_url. Never invent a service.`,
      messages: [{ role: 'user', content: [{ type: 'text', text: `<customer_message>\n${text.slice(0, 2000)}\n</customer_message>` }] }],
    });
    if (res.stop_reason === 'refusal' || !res.parsed_output?.service_url) return null;
    const url = res.parsed_output.service_url.trim();
    if (!/^https?:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(url)) return null;
    return { url, planWords: res.parsed_output.plan_words.map(w => w.toLowerCase()).slice(0, 4) };
  }

  async clarify(text: string, history: ClarifyTurn[], knownUrls: string[], lang: 'fa' | 'en'): Promise<ClarifyAnswer | null> {
    const convo = [...history.slice(-6), { role: 'customer' as const, text }]
      .map(t => `<${t.role}>${t.text.slice(0, 1000)}</${t.role}>`).join('\n');
    const res = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 2000,
      ...fallbackParams(this.model),
      output_config: { effort: 'low', format: betaZodOutputFormat(Clarify) },
      system: `You are the request box of Paychi, a service that pays foreign subscriptions, invoices, top-ups and gift cards for customers who can't pay abroad. Reply in ${lang === 'fa' ? 'Persian' : 'English'}.
Your only job is to find out what the customer wants to pay for: which service, and which plan, top-up or amount. Ask at most one short question at a time and offer 2-4 tappable options (service names, plans, "top-up", "something else").
When the service is clear, set service_url (prefer one of: ${knownUrls.join(', ')}) and say you'll show its plans.
Never state or guess prices, fees, delivery times or availability; the site shows real prices separately. Never ask for passwords or card details. Don't promise anything about sanctions or restrictions.`,
      messages: [{ role: 'user', content: [{ type: 'text', text: `<conversation>\n${convo}\n</conversation>` }] }],
    });
    const out = res.parsed_output;
    if (res.stop_reason === 'refusal' || !out) return null;
    const url = out.service_url?.trim() ?? null;
    return {
      reply: out.reply.trim().slice(0, 400),
      options: out.options.map(o => o.trim()).filter(o => o && o.length <= 40).slice(0, 4),
      url: url && /^https?:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(url) ? url : null,
      planWords: out.plan_words.map(w => w.toLowerCase()).slice(0, 4),
    };
  }
}

export class ClaudePriceReader implements AiPriceReader {
  private client: Anthropic;
  constructor(private model = process.env.PAYCHI_AI_MODEL || DEFAULT_AI_MODEL, client?: Anthropic) {
    this.client = client ?? new Anthropic();
  }

  private async ask(content: Anthropic.Beta.BetaContentBlockParam[], source: string): Promise<DetectedPrice | null> {
    const res = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 16000,
      ...fallbackParams(this.model),
      output_config: { effort: 'low', format: betaZodOutputFormat(Result) },
      system: SYSTEM,
      messages: [{ role: 'user', content }],
    });
    if (res.stop_reason === 'refusal') return null;
    const out = res.parsed_output;
    if (!out?.found || !out.amount || !out.currency || !/^[A-Za-z]{3,4}$/.test(out.currency)) return null;
    const currency = normalizeCurrency(out.currency);
    return {
      amountMinor: toMinor(out.amount, currency),
      currency,
      source,
      confidence: out.confidence,
      note: [out.item, out.note].filter(Boolean).join(' · ') || null,
    };
  }

  async plansFromPage(url: string, text: string): Promise<PlanOption[]> {
    const body = text.length > 60_000 ? text.slice(0, 60_000) : text;
    const res = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 16000,
      ...fallbackParams(this.model),
      output_config: { effort: 'low', format: betaZodOutputFormat(Plans) },
      system: 'You read pricing pages and list every paid plan with its price exactly as shown. Include the billing period in the plan name (e.g. "Plus · monthly"). Skip free plans and plans without a visible price. Never invent prices.',
      messages: [{ role: 'user', content: [{ type: 'text', text: `Page: ${url}\n\n<page_text>\n${body}\n</page_text>` }] }],
    });
    if (res.stop_reason === 'refusal' || !res.parsed_output) return [];
    return res.parsed_output.plans
      .filter(p => p.amount > 0 && /^[A-Za-z]{3,4}$/.test(p.currency))
      .map(p => {
        const currency = normalizeCurrency(p.currency);
        return { name: p.name.slice(0, 40), amountMinor: toMinor(p.amount, currency), currency, source: 'ai' };
      });
  }

  fromPage(url: string, text: string) {
    // Pages can be huge; the price is almost always in the first part.
    const body = text.length > 60_000 ? text.slice(0, 60_000) : text;
    return this.ask([{ type: 'text', text: `Page: ${url}\n\n<page_text>\n${body}\n</page_text>` }], 'ai-page');
  }

  fromFile(bytes: Buffer, mime: string, caption?: string | null) {
    const data = bytes.toString('base64');
    const file: Anthropic.Beta.BetaContentBlockParam = mime === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
      : { type: 'image', source: { type: 'base64', media_type: mime as 'image/jpeg', data } };
    return this.ask([file, { type: 'text', text: caption ? `Customer's note: ${caption}` : 'Invoice or screenshot from a customer.' }], 'ai-file');
  }
}
