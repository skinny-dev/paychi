import { readFileSync, existsSync } from 'node:fs';
import { z } from 'zod';

const localized = z.object({ en: z.string(), fa: z.string() });

const feeTier = z.object({
  /** Upper bound of the order value in baseCurrency major units; omit for "and above". */
  upTo: z.number().positive().optional(),
  percent: z.number().min(0).default(0),
  /** Flat fee in baseCurrency major units. */
  fixed: z.number().min(0).default(0),
});

const feeRule = z.object({
  tiers: z.array(feeTier).min(1),
  /** Minimum fee in baseCurrency major units. */
  min: z.number().min(0).default(0),
});

const paymentMethod = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  type: z.enum(['card_to_card', 'crypto', 'manual']),
  currency: z.string().transform(s => s.toUpperCase()),
  enabled: z.boolean().default(true),
  label: localized,
  /** Shown after the user picks this method. Placeholders: {amount} {ref} {deadline}. */
  instructions: localized,
  surchargePercent: z.number().min(0).default(0),
  /** Round the payable amount up to this many minor units (e.g. 10000 rials). */
  roundTo: z.number().int().min(1).default(1),
  minAmount: z.number().min(0).optional(),
  maxAmount: z.number().min(0).optional(),
});

export const configSchema = z.object({
  /** Currency the fee tiers, fixed fees and minimums are written in. */
  baseCurrency: z.string().default('USD'),
  /** Currencies a user can choose for the item price. */
  itemCurrencies: z.array(z.string()).default(['USD', 'EUR']),
  /**
   * manual: operator confirms every quote (the system suggests one).
   * auto: when the amount is known and FX rates exist, the quote is sent straight away.
   */
  quoteMode: z.enum(['manual', 'auto']).default('manual'),
  fees: z.object({
    default: feeRule,
    byCategory: z.record(feeRule).default({}),
  }),
  paymentMethods: z.array(paymentMethod),
  /** How long a user has to pay after choosing a method. */
  paymentWindowMinutes: z.number().int().positive().default(60),
  catalog: z.object({
    /** Add completed custom orders to the catalog automatically. */
    autoPromote: z.boolean().default(true),
    /** Promoted items are visible right away (true) or wait for an admin (false). */
    autoPublish: z.boolean().default(true),
    promotedCategory: z.string().default('other'),
  }).default({}),
});

export type PaychiConfig = z.infer<typeof configSchema>;
export type PaymentMethodConfig = z.infer<typeof paymentMethod>;
export type FeeRule = z.infer<typeof feeRule>;

/**
 * Placeholder configuration. Every number here is a stand-in until the real
 * fee rules, rails and accounts are decided; fees are zero on purpose.
 */
export const defaultConfig: PaychiConfig = configSchema.parse({
  baseCurrency: 'USD',
  itemCurrencies: ['USD', 'EUR'],
  quoteMode: 'manual',
  fees: {
    default: { tiers: [{ percent: 0, fixed: 0 }], min: 0 },
  },
  paymentMethods: [
    {
      id: 'card_irr',
      type: 'card_to_card',
      currency: 'IRR',
      enabled: true,
      roundTo: 10000,
      label: { en: 'Card to card (Rial)', fa: 'کارت به کارت (ریال)' },
      instructions: {
        en: 'Transfer {amount} to card XXXX-XXXX-XXXX-XXXX (placeholder) before {deadline}, then send the receipt here. Reference: {ref}',
        fa: 'مبلغ {amount} را تا {deadline} به کارت XXXX-XXXX-XXXX-XXXX (نمونه) واریز کنید و رسید را همین‌جا بفرستید. کد پیگیری: {ref}',
      },
    },
    {
      id: 'usdt_trc20',
      type: 'crypto',
      currency: 'USDT',
      enabled: true,
      label: { en: 'Tether USDT (TRC20)', fa: 'تتر USDT (شبکه TRC20)' },
      instructions: {
        en: 'Send exactly {amount} on TRC20 to the address T... (placeholder) before {deadline}, then send the transaction hash or a screenshot here. Reference: {ref}',
        fa: 'دقیقاً {amount} را روی شبکه TRC20 تا {deadline} به آدرس T... (نمونه) بفرستید و هش تراکنش یا اسکرین‌شات را همین‌جا ارسال کنید. کد پیگیری: {ref}',
      },
    },
  ],
});

/** Loads config from a JSON file (PAYCHI_CONFIG), falling back to the placeholder defaults. */
export function loadConfig(path = process.env.PAYCHI_CONFIG): PaychiConfig {
  if (!path || !existsSync(path)) return defaultConfig;
  return configSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}
