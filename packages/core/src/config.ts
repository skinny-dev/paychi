import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';

const localized = z.object({ en: z.string(), fa: z.string() });

const feeTier = z.object({
  /** Upper bound of the order value in baseCurrency major units; omit for "and above". */
  upTo: z.number().positive().optional(),
  percent: z.number().min(0).default(0),
  /** Flat fee in baseCurrency major units. */
  fixed: z.number().min(0).default(0),
});

const feeComponent = z.object({
  id: z.string(),
  label: localized,
  percent: z.number().min(0),
});

const feeRule = z.object({
  /** The service fee, by order size. */
  tiers: z.array(feeTier).min(1),
  /** Extra percentages charged on every order on top of the tier (exchange, bank costs, ...). */
  components: z.array(feeComponent).default([]),
  /** Minimum fee in baseCurrency major units. */
  min: z.number().min(0).default(0),
});

const gatewayCard = z.object({
  /** Short id used in commands and the SMS intake URL, e.g. "mellat1". */
  id: z.string().regex(/^[a-z0-9_]+$/),
  /** Bank name shown to customers, e.g. "Mellat" / "ملت". */
  bank: localized,
  /** 16-digit card number customers transfer to. */
  number: z.string().transform(s => s.replace(/[^0-9]/g, '')).refine(s => s.length === 16, 'card number must have 16 digits'),
  holder: z.string(),
  enabled: z.boolean().default(true),
  /** Digits that identify this card or its account in bank SMS (e.g. the last 4 of the account number). */
  smsHints: z.array(z.string()).default([]),
  /** Stop offering the card once this many rials were received today. */
  dailyLimit: z.number().int().positive().optional(),
});

const paymentMethod = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  type: z.enum(['card_to_card', 'online', 'crypto', 'app', 'manual', 'wallet']),
  /** Shown to customers greyed out as "coming soon" while not enabled. */
  comingSoon: z.boolean().default(false),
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
  /** Live exchange rates from free public sources. */
  fx: z.object({
    autoUpdate: z.boolean().default(true),
    intervalMinutes: z.number().int().min(1).default(10),
    /** Ignore a new reading that moves more than this % from the stored rate (bad data guard). */
    maxJumpPercent: z.number().positive().default(25),
    /** For each pair, sources tried in order: "tgju:<indicator>" or "nobitex:<src>-<dst>". */
    pairs: z.array(z.object({ base: z.string(), quote: z.string(), sources: z.array(z.string()).min(1) })).default([
      { base: 'USD', quote: 'IRR', sources: ['tgju:price_dollar_rl', 'nobitex:usdt-rls'] },
      { base: 'EUR', quote: 'IRR', sources: ['tgju:price_eur'] },
      { base: 'USDT', quote: 'IRR', sources: ['nobitex:usdt-rls', 'tgju:crypto-tether-irr'] },
      { base: 'GBP', quote: 'IRR', sources: ['tgju:price_gbp'] },
      { base: 'AED', quote: 'IRR', sources: ['tgju:price_aed'] },
      { base: 'TRY', quote: 'IRR', sources: ['tgju:price_try'] },
      { base: 'CAD', quote: 'IRR', sources: ['tgju:price_cad'] },
      { base: 'AUD', quote: 'IRR', sources: ['tgju:price_aud'] },
      { base: 'CNY', quote: 'IRR', sources: ['tgju:price_cny'] },
    ]),
  }).default({}),
  /**
   * Payment Gateway: rial collection. Card-to-card payments get a unique amount
   * (base + slot × uniqueStep rials) so a bank SMS or statement line can be matched
   * to exactly one payment without a receipt.
   */
  gateway: z.object({
    cards: z.array(gatewayCard).default([]),
    uniqueStep: z.number().int().min(1).default(1000),
    uniqueSlots: z.number().int().min(1).max(999).default(99),
    /** A deposit still matches this long after the payment window closed. */
    graceMinutes: z.number().int().min(0).default(60),
    /**
     * Offer card-to-card even with no card configured (receipts only, support sends
     * the card in chat). Off by default: the method is hidden until a card is added.
     */
    offerWithoutCards: z.boolean().default(false),
    /**
     * Demo payments: every gateway option (online, card to card, crypto) works, a built-in
     * demo card is used when none is configured, and customers get a "demo payment" button
     * that marks the order paid. No money moves. Also on with PAYCHI_PAYMENTS_DEMO=1 (staff)
     * or PAYCHI_PAYMENTS_DEMO=all (everyone).
     */
    demo: z.boolean().default(false),
    /** Who gets demo payments: staff only (safe on the live bot), or every visitor (a pure demo site). */
    demoFor: z.enum(['staff', 'everyone']).default('staff'),
    /**
     * Online payment (Shaparak IPG). The ipg_irr method is offered once a merchant id is set
     * (here or PAYCHI_ZARINPAL_MERCHANT) and the public URL the bank sends customers back to
     * (here or PAYCHI_PUBLIC_URL). Keep the merchant id out of git: put it in .env.
     */
    ipg: z.object({
      provider: z.enum(['zarinpal']).default('zarinpal'),
      merchantId: z.string().nullable().default(null),
      /** sandbox.zarinpal.com: test payments, no money moves. */
      sandbox: z.boolean().default(false),
      /** Public base URL of the website (https://paychi.com), for the callback. */
      publicUrl: z.string().nullable().default(null),
      /** How long an online payment link stays usable. */
      windowMinutes: z.number().int().min(5).default(30),
    }).default({}),
  }).default({}),
  /**
   * Paychi Wallet: one balance shared by every Paychi product. Customers top it up through the
   * Payment Gateway and pay orders (or anything else) from it; cash-out sends it to their own card.
   * Amounts are in minor units of each currency (rials for IRR).
   */
  wallet: z.object({
    enabled: z.boolean().default(true),
    /** Wallet currencies, the first is the main one. IRR is shown as toman. */
    currencies: z.array(z.string().transform(s => s.toUpperCase())).min(1).default(['IRR']),
    label: localized.default({ en: 'Paychi Wallet', fa: 'کیف پول پی‌چی' }),
    /** Round what an order costs from the wallet up to this many minor units (like card-to-card). */
    roundTo: z.number().int().min(1).default(10000),
    /** One top-up, in rials: 100,000 to 10,000,000 toman (the usual card-to-card cap). */
    minTopUp: z.number().int().positive().default(1_000_000),
    maxTopUp: z.number().int().positive().default(100_000_000),
    /** Smallest cash-out, in rials (500,000 toman). */
    minPayout: z.number().int().positive().default(5_000_000),
    /** A rejected order that was already paid goes back to the customer's wallet automatically. */
    refundOnReject: z.boolean().default(true),
    /** Money that arrives for an order that was closed meanwhile goes to the customer's wallet. */
    orphansToWallet: z.boolean().default(true),
  }).default({}),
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
export type GatewayCard = z.infer<typeof gatewayCard>;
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
    // Standard Paychi fee: 14% in total.
    default: {
      tiers: [{ percent: 10, fixed: 0 }],
      components: [
        { id: 'exchange', percent: 2, label: { en: 'Broker and wallet swap', fa: 'کارگزاری و تبدیل کیف پول' } },
        { id: 'bank', percent: 2, label: { en: 'International bank charges', fa: 'کارمزدهای بانکی بین‌المللی' } },
      ],
      min: 0,
    },
  },
  paymentMethods: [
    {
      id: 'fipays',
      type: 'app',
      currency: 'IRR',
      enabled: false, // replaced by the Paychi Gateway (card_irr)
      roundTo: 10000,
      label: { en: 'Fepays', fa: 'فی‌پیز (FePays)' },
      instructions: {
        en: 'Pay {amount} in Fepays (fepays.com) before {deadline} (payment details to be added), then send the receipt here. Reference: {ref}',
        fa: 'مبلغ {amount} را تا {deadline} از طریق فی‌پیز (fepays.com) پرداخت کنید (اطلاعات پرداخت به‌زودی اضافه می‌شود) و رسید را همین‌جا بفرستید. کد پیگیری: {ref}',
      },
    },
    {
      // Shaparak IPG through the Paychi Gateway, once a merchant account (Zibal, Zarinpal or a bank) is connected.
      id: 'ipg_irr',
      type: 'online',
      currency: 'IRR',
      enabled: false,
      comingSoon: true,
      roundTo: 10000,
      label: { en: 'Online payment (Shaparak)', fa: 'پرداخت آنلاین (شاپرک)' },
      instructions: {
        en: 'Pay {amount} online on the bank page before {deadline}. Reference: {ref}',
        fa: 'مبلغ {amount} را تا {deadline} در صفحه بانک به‌صورت آنلاین پرداخت کنید. کد پیگیری: {ref}',
      },
    },
    {
      id: 'card_irr',
      type: 'card_to_card',
      currency: 'IRR',
      enabled: true, // Paychi Gateway: unique amount on a Paychi card, matched from bank SMS
      roundTo: 10000,
      label: { en: 'Card to card', fa: 'پرداخت کارت به کارت' },
      instructions: {
        en: 'Transfer exactly {amount} to card {card} ({holder}, {bank}) before {deadline}. Your payment is confirmed automatically when this exact amount arrives; you can also send the receipt here. Reference: {ref}',
        fa: 'دقیقاً مبلغ {amount} را تا {deadline} به کارت {card} به نام {holder} ({bank}) واریز کنید. با رسیدن همین مبلغ، پرداخت خودکار تأیید می‌شود؛ می‌توانید رسید را هم همین‌جا بفرستید. کد پیگیری: {ref}',
      },
    },
    {
      id: 'usdt_trc20',
      type: 'crypto',
      currency: 'USDT',
      enabled: false, // not offered yet
      comingSoon: true,
      label: { en: 'Crypto (USDT TRC20)', fa: 'پرداخت با ارز دیجیتال (تتر TRC20)' },
      instructions: {
        en: 'Send exactly {amount} on TRC20 to the address T... (placeholder) before {deadline}, then send the transaction hash or a screenshot here. Reference: {ref}',
        fa: 'دقیقاً {amount} را روی شبکه TRC20 تا {deadline} به آدرس T... (نمونه) بفرستید و هش تراکنش یا اسکرین‌شات را همین‌جا ارسال کنید. کد پیگیری: {ref}',
      },
    },
  ],
});

/** Loads config from a JSON file (PAYCHI_CONFIG), falling back to the placeholder defaults. */
export function loadConfig(path = process.env.PAYCHI_CONFIG): PaychiConfig {
  const config = readConfigFile(path);
  return withEnv(config, process.env);
}

/** Settings that come from the environment (.env), on top of the config file. */
export function withEnv(config: PaychiConfig, env: Record<string, string | undefined>): PaychiConfig {
  let gateway = config.gateway;
  const demo = env.PAYCHI_PAYMENTS_DEMO;
  if (demo === '1' || demo === 'staff') gateway = { ...gateway, demo: true, demoFor: 'staff' };
  if (demo === 'all') gateway = { ...gateway, demo: true, demoFor: 'everyone' };
  const merchantId = env.PAYCHI_ZARINPAL_MERCHANT?.trim() || gateway.ipg.merchantId;
  const publicUrl = (env.PAYCHI_PUBLIC_URL?.trim() || gateway.ipg.publicUrl)?.replace(/\/+$/, '') || null;
  const sandbox = env.PAYCHI_ZARINPAL_SANDBOX ? env.PAYCHI_ZARINPAL_SANDBOX === '1' || env.PAYCHI_ZARINPAL_SANDBOX === 'true' : gateway.ipg.sandbox;
  gateway = { ...gateway, ipg: { ...gateway.ipg, merchantId, publicUrl, sandbox } };
  let paymentMethods = config.paymentMethods;
  // A merchant account is connected: online payment is live (it stays hidden without one).
  if (ipgReady({ ...config, gateway })) {
    paymentMethods = paymentMethods.map(m => m.type === 'online' && m.currency === 'IRR' && m.comingSoon ? { ...m, enabled: true, comingSoon: false } : m);
  }
  return { ...config, gateway, paymentMethods };
}

/** An online payment provider is configured. */
export function ipgReady(config: PaychiConfig): boolean {
  const { merchantId, publicUrl } = config.gateway.ipg;
  return !!merchantId && !!publicUrl;
}

function readConfigFile(path: string | undefined): PaychiConfig {
  if (!path || !existsSync(path)) {
    // A missing file is fine (defaults); a file we can't see because of permissions is not.
    if (path) {
      try { accessSync(dirname(path), constants.X_OK); } catch { throw new Error(`PAYCHI_CONFIG ${path}: its folder is not readable by this user (uid ${process.getuid?.() ?? '?'})`); }
    }
    return defaultConfig;
  }
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (err: any) {
    throw new Error(`PAYCHI_CONFIG ${path} exists but can't be read (${err?.code ?? err}); check its owner and mode`);
  }
  return configSchema.parse(JSON.parse(text));
}
