// Amounts are kept as integers in minor units (cents, rials, ...) so that
// arithmetic never drifts. Exponents for currencies we expect to see; anything
// unknown is treated as having 2 decimals.
const EXPONENTS: Record<string, number> = {
  USD: 2, EUR: 2, GBP: 2, TRY: 2, AED: 2, RUB: 2, CNY: 2,
  USDT: 2, USDC: 2,
  IRR: 0, IRT: 0, JPY: 0,
};

export function currencyExponent(currency: string): number {
  return EXPONENTS[currency.toUpperCase()] ?? 2;
}

export function normalizeCurrency(currency: string): string {
  return currency.trim().toUpperCase();
}

/** Parses a user-typed amount ("12.5", "1,200", "۱۲۰۰") into minor units. */
export function parseAmount(input: string, currency: string): number | null {
  const ascii = input
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[٬,\s]/g, '')
    .replace('٫', '.');
  if (!/^\d+(\.\d+)?$/.test(ascii)) return null;
  const exp = currencyExponent(currency);
  const [whole, frac = ''] = ascii.split('.');
  if (frac.length > exp) return null;
  const minor = Number(whole) * 10 ** exp + Number(frac.padEnd(exp, '0') || '0');
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

export function toMajor(minor: number, currency: string): number {
  return minor / 10 ** currencyExponent(currency);
}

export function toMinor(major: number, currency: string): number {
  return Math.round(major * 10 ** currencyExponent(currency));
}

export function formatMoney(minor: number, currency: string, locale = 'en'): string {
  // People in Iran think in toman (1 toman = 10 rials), so rial amounts are shown in toman.
  if (currency === 'IRR') return formatToman(minor, locale);
  const exp = currencyExponent(currency);
  const n = new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : 'en-US', {
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  }).format(minor / 10 ** exp);
  return `${n} ${currency}`;
}

/** Converts using a decimal rate (units of `to` per 1 unit of `from`), rounding up. */
export function convertMinor(minor: number, from: string, to: string, rate: number): number {
  if (from === to) return minor;
  const major = toMajor(minor, from) * rate;
  return Math.ceil(major * 10 ** currencyExponent(to) - 1e-9);
}

/** Rounds an amount up to a multiple of `step` minor units. */
export function roundUp(minor: number, step: number): number {
  if (!step || step <= 1) return minor;
  return Math.ceil(minor / step) * step;
}

/** "6,578,000 Toman" / «۶٬۵۷۸٬۰۰۰ تومان» for an amount in rials. */
export function formatToman(rials: number, locale = 'en'): string {
  const n = new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : 'en-US', { maximumFractionDigits: 1 }).format(rials / 10);
  return locale === 'fa' ? `${n} تومان` : `${n} Toman`;
}

/** "65,780,000 IRR" / «۶۵٬۷۸۰٬۰۰۰ ریال»: the exact rial figure, for bank transfers. */
export function formatRial(rials: number, locale = 'en'): string {
  const n = new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : 'en-US', { maximumFractionDigits: 0 }).format(rials);
  return locale === 'fa' ? `${n} ریال` : `${n} IRR`;
}
