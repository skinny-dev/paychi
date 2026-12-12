import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import { normalizeCurrency, toMinor } from '../money.ts';
import type { DetectedPrice } from './extract.ts';

/** Reads a price out of page text or an invoice image/PDF. */
export interface AiPriceReader {
  fromPage(url: string, text: string): Promise<DetectedPrice | null>;
  fromFile(bytes: Buffer, mime: string, caption?: string | null): Promise<DetectedPrice | null>;
}

const Result = z.object({
  found: z.boolean(),
  amount: z.number().nullable().describe('Total the customer must pay, as a plain number, e.g. 20 or 19.99'),
  currency: z.string().nullable().describe('ISO 4217 code, e.g. USD, EUR; USDT for Tether'),
  item: z.string().nullable().describe('What is being bought, in a few words'),
  confidence: z.enum(['high', 'medium', 'low']),
  note: z.string().nullable().describe('Anything an operator should know: several plans, tax not included, monthly vs yearly, etc.'),
});

const SYSTEM = `You read checkout pages, product pages and invoices for a payment service and report the price the customer has to pay.
Report the total to pay (including tax and shipping if shown). If there are several plans or options and the request doesn't say which one, pick the one the page highlights or the cheapest, set confidence to low, and list the options in note.
If no price is visible, set found to false. Never guess a number that isn't shown.`;

/**
 * Claude-backed reader. Needs ANTHROPIC_API_KEY (or another credential the
 * SDK picks up). Server-side fallbacks are on so a rare refusal is retried on
 * the fallback model instead of failing.
 */
export class ClaudePriceReader implements AiPriceReader {
  private client: Anthropic;
  constructor(private model = process.env.PAYCHI_AI_MODEL || 'claude-opus-5-5', client?: Anthropic) {
    this.client = client ?? new Anthropic();
  }

  private async ask(content: Anthropic.Beta.BetaContentBlockParam[], source: string): Promise<DetectedPrice | null> {
    const res = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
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
