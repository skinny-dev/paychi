// Jalali (Persian) calendar helpers. Dates are plain 'YYYY-MM-DD' strings, "today" is Tehran's.

const DAY = 86_400_000;
const persian = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export interface JalaliDate { y: number; m: number; d: number }

export const JALALI_MONTHS_FA = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];

export function tehranToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function toJalali(date: string): JalaliDate {
  const parts = Object.fromEntries(persian.formatToParts(new Date(date + 'T00:00:00Z')).map(p => [p.type, parseInt(p.value, 10)]));
  return { y: parts.year!, m: parts.month!, d: parts.day! };
}

/** Null when the date does not exist (e.g. 30 Esfand of a common year). */
export function fromJalali(y: number, m: number, d: number): string | null {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  // The year starts on 19-22 March, so the date is within a few days of this guess.
  const guess = Date.UTC(y + 621, 2, 19) + ((m - 1) * 31 - Math.max(0, m - 7) + d - 1) * DAY;
  for (let i = 0; i <= 4; i++) {
    const s = iso(guess + i * DAY);
    const j = toJalali(s);
    if (j.y === y && j.m === m && j.d === d) return s;
  }
  return null;
}

/** First day of the month and of the month after it. */
export function jalaliMonthRange(y: number, m: number): { from: string; to: string } {
  return { from: fromJalali(y, m, 1)!, to: m === 12 ? fromJalali(y + 1, 1, 1)! : fromJalali(y, m + 1, 1)! };
}

/** Reads "1405/10/09" or "2026-12-30" (either separator); null when it is no real date. */
export function parseDate(input: string): string | null {
  const m = input.trim().match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1700) return fromJalali(y, mo, d);
  const t = Date.UTC(y, mo - 1, d);
  const s = iso(t);
  return s === `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` ? s : null;
}

export function formatJalali(date: string): string {
  const { y, m, d } = toJalali(date);
  return `${y}/${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
}
