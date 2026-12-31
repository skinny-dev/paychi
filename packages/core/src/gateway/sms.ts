/**
 * Reads deposits out of Iranian bank SMS and statement lines.
 *
 * Banks word these differently, so the parser looks for the shape rather than
 * one bank's template: a deposit word (واریز, انتقال به, +) next to an amount,
 * ignoring balance lines (مانده, موجودی). Anything it is unsure about returns
 * null and goes to an operator instead of guessing.
 */

export interface ParsedDeposit {
  /** Rials. */
  amountMinor: number;
  /** Digit groups that may identify the card or account (matched against card smsHints). */
  hints: string[];
}

const DIGITS: Record<string, string> = {};
'۰۱۲۳۴۵۶۷۸۹'.split('').forEach((d, i) => { DIGITS[d] = String(i); });
'٠١٢٣٤٥٦٧٨٩'.split('').forEach((d, i) => { DIGITS[d] = String(i); });

export function normalizeBankText(text: string): string {
  return text
    .replace(/[۰-۹٠-٩]/g, d => DIGITS[d]!)
    .replace(/ي/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[‌‏‎]/g, ' ')
    .replace(/٬/g, ',');
}

const BALANCE = /(مانده|موجودی|balance|bal\b)/i;
const DEPOSIT = /(واریز|انتقال\s*به|دریافت|افزایش|deposit|credit|\+)/i;
const WITHDRAW = /(برداشت|خرید|انتقال\s*از|کسر|withdraw|debit|purchase|(^|\s)-\s*[\d,])/i;
const ACCOUNT_REF = /(?:حساب|کارت|سپرده|acc(?:ount)?|card)[^\d\n]{0,6}[\d*.\-]{4,}/gi;
const AMOUNT = /(?:^|[^\d/:])(\d{1,3}(?:,\d{3})+|\d{4,})(?![\d/:])/g;

function amountsIn(line: string): number[] {
  const out: number[] = [];
  for (const m of line.matchAll(AMOUNT)) {
    const n = Number(m[1]!.replace(/,/g, ''));
    if (Number.isSafeInteger(n) && n > 0) out.push(n);
  }
  return out;
}

/**
 * Finds the deposited amount in an SMS. Returns null for withdrawals, purchases,
 * messages with no clear deposit, and messages with conflicting deposit amounts.
 */
export function parseBankSms(text: string): ParsedDeposit | null {
  const norm = normalizeBankText(text);
  const lines = norm.split(/\r?\n|\s{2,}|;/).map(l => l.trim()).filter(Boolean);
  const amounts = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (BALANCE.test(line)) continue;
    if (WITHDRAW.test(line)) continue;
    if (!DEPOSIT.test(line)) continue;
    let found = amountsIn(line.replace(ACCOUNT_REF, ' ').replace(DEPOSIT, ' '));
    // "واریز:" on one line and the amount on the next.
    if (!found.length && lines[i + 1] && !BALANCE.test(lines[i + 1]!)) found = amountsIn(lines[i + 1]!.replace(ACCOUNT_REF, ' '));
    for (const a of found) amounts.add(a);
  }
  if (amounts.size !== 1) return null;
  const amountMinor = [...amounts][0]!;
  if (amountMinor < 1000) return null;
  // Account or card digits: masked groups like 1234***5678, or 4+ digit runs next to حساب/کارت/acc.
  const hints = new Set<string>();
  for (const m of norm.matchAll(/(?:حساب|کارت|سپرده|acc(?:ount)?|card)[^\d\n]{0,6}([\d*.\-]{4,})/gi)) {
    const digits = m[1]!.replace(/[^\d]/g, '');
    if (digits.length >= 4) hints.add(digits.slice(-4));
  }
  return { amountMinor, hints: [...hints] };
}
