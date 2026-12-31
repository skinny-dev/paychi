import { ipgReady, type FeeRule, type PaychiConfig, type PaymentMethodConfig } from './config.ts';
import { convertMinor, roundUp, toMajor, toMinor } from './money.ts';

export type RateLookup = (from: string, to: string) => number | undefined;

export interface FeeResult {
  feeMinor: number;
  /** How the fee splits up (service, exchange, bank, ...). Sums to feeMinor. */
  breakdown: { id: string; minor: number }[];
  totalMinor: number; // item + fee, in the item currency
}

/**
 * Computes the service fee for an item price. Tiers and fixed/min amounts are
 * written in config.baseCurrency and converted to the item currency.
 * Returns null when a needed FX rate is missing.
 */
export function computeFee(
  config: PaychiConfig,
  itemMinor: number,
  itemCurrency: string,
  rates: RateLookup,
  categoryId?: string | null,
): FeeResult | null {
  const rule: FeeRule = (categoryId && config.fees.byCategory[categoryId]) || config.fees.default;
  const base = config.baseCurrency;
  const toBase = itemCurrency === base ? 1 : rates(itemCurrency, base);
  const fromBase = itemCurrency === base ? 1 : rates(base, itemCurrency);
  if (toBase === undefined && fromBase === undefined) return null;
  const itemInBase = toMajor(itemMinor, itemCurrency) * (toBase ?? 1 / fromBase!);
  const baseToItem = (major: number) =>
    toMinor(major * (fromBase ?? 1 / toBase!), itemCurrency);

  const tier = rule.tiers.find(t => t.upTo === undefined || itemInBase <= t.upTo) ?? rule.tiers[rule.tiers.length - 1]!;
  const parts = [
    { id: 'service', minor: Math.ceil((itemMinor * tier.percent) / 100) + baseToItem(tier.fixed) },
    ...rule.components.map(c => ({ id: c.id, minor: Math.ceil((itemMinor * c.percent) / 100) })),
  ];
  const sum = parts.reduce((a, p) => a + p.minor, 0);
  const min = baseToItem(rule.min);
  // A minimum fee tops up the service part.
  if (sum < min) parts[0]!.minor += min - sum;
  const fee = Math.max(sum, min);
  return { feeMinor: fee, breakdown: parts, totalMinor: itemMinor + fee };
}

export interface MethodQuote {
  method: PaymentMethodConfig;
  available: boolean;
  reason?: 'rate_missing' | 'below_min' | 'above_max' | 'no_card' | 'insufficient_balance' | 'no_provider';
  payAmountMinor?: number;
  rate?: number;
  /** Wallet methods: what the customer has to spend in this currency. */
  balanceMinor?: number;
}

/** Works out what the user would pay with each enabled payment method. */
export function quoteMethods(
  config: PaychiConfig,
  totalMinor: number,
  itemCurrency: string,
  rates: RateLookup,
  /** Demo payments apply to this caller (see gateway.demoFor). */
  demo = config.gateway.demo && config.gateway.demoFor === 'everyone',
): MethodQuote[] {
  const hasCard = config.gateway.cards.some(c => c.enabled) || config.gateway.offerWithoutCards || demo;
  // In demo mode the "coming soon" ways to pay work too.
  return config.paymentMethods.filter(m => m.type !== 'wallet' && (m.enabled || (demo && m.comingSoon))).map(method => {
    const rate = method.currency === itemCurrency ? 1 : rates(itemCurrency, method.currency);
    if (rate === undefined) return { method, available: false, reason: 'rate_missing' };
    let pay = convertMinor(totalMinor, itemCurrency, method.currency, rate);
    pay = Math.ceil(pay * (1 + method.surchargePercent / 100));
    pay = roundUp(pay, method.roundTo);
    // No card yet: still priced, so the site and plan lists can show the rial estimate.
    if (method.type === 'card_to_card' && !hasCard) return { method, available: false, reason: 'no_card', payAmountMinor: pay, rate };
    if (method.type === 'online' && !ipgReady(config) && !demo) return { method, available: false, reason: 'no_provider', payAmountMinor: pay, rate };
    const major = toMajor(pay, method.currency);
    if (method.minAmount !== undefined && major < method.minAmount) return { method, available: false, reason: 'below_min', payAmountMinor: pay, rate };
    if (method.maxAmount !== undefined && major > method.maxAmount) return { method, available: false, reason: 'above_max', payAmountMinor: pay, rate };
    return { method, available: true, payAmountMinor: pay, rate };
  });
}
