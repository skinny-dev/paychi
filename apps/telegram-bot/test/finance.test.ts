import { describe, expect, it } from 'vitest';
import { applyPatch, parsePurchase, splitPurchases, toCsv, toInput, type FinanceDraft } from '../src/finance.ts';
import { parsePartners } from '../src/handlers/finance.ts';

const base: FinanceDraft = { kind: 'sale', date: '2026-12-30', title: '', qty: 1, currency: 'USD', unitMinor: null, feeMinor: 0, rate: null, rateSource: 'live', receivedRials: null };
const ctx = { today: '2026-12-30', liveRate: (c: string) => c === 'USD' ? 2_900_000 : null, partners: [{ id: 'a', name: 'A', percent: 50 }, { id: 'b', name: 'B', percent: 50 }] };
const read = (text: string, b = base) => { const { patch, error } = parsePurchase(text); if (error) throw new Error(error); const r = applyPatch(b, patch, ctx); if (r.error) throw new Error(r.error); return r.draft; };

describe('reading purchases', () => {
  it('reads one line and labelled lines, with Persian digits and half-spaces', () => {
    expect(read('۲ تا ۱۲ تتر Telegram Premium 3 months\nمشتری: سارا رضایی\nنرخ: ۲۹۰٬۰۰۰\nکارمزد: ۰٫۲\nدریافتی: 8,001,000 تومان\nاز: کیف پول تتر\nتاریخ: ۱۴۰۵/۱۰/۰۴'))
      .toMatchObject({ qty: 2, currency: 'USDT', unitMinor: 1200, feeMinor: 20, title: 'Telegram Premium 3 months', customer: 'سارا رضایی', rate: 2_900_000, rateSource: 'exact', receivedRials: 80_010_000, paidFrom: 'کیف پول تتر', date: '2026-12-25' });
    expect(read('100درهم گیفت کارت نرخ:79000')).toMatchObject({ currency: 'AED', unitMinor: 10000, rate: 790_000 });
    expect(read('مشتری: سارا رضایی', read('$20 X')).customer).toBe('سارا رضایی');
  });

  it('uses the live rate today, marks it a guess for another day, and says when there is none', () => {
    expect(read('$20 X')).toMatchObject({ rate: 2_900_000, rateSource: 'live' });
    expect(read('$20 X\nتاریخ: 1405/10/01')).toMatchObject({ rateSource: 'estimated' });
    expect(read('$20 X\nنرخ: ~294100')).toMatchObject({ rate: 2_941_000, rateSource: 'estimated' });
    expect(read('99try X').rate).toBeNull();
  });

  it('works out income from a percent, follows edits, and drops the note once the real amount is typed', () => {
    const d = read('$20 X\nسود: ۱۴٪');
    expect(d.receivedRials).toBe(66_120_000);
    const saved = toInput(read('نرخ:300000', d)) as FinanceDraft;
    expect(saved).toMatchObject({ receivedRials: 68_400_000, note: 'دریافتی با سود ۱۴٪ حساب شده' });
    expect(read('دریافتی:7000000', saved)).toMatchObject({ receivedRials: 70_000_000, note: null });
  });

  it('takes a split for one purchase and explains what it cannot read', () => {
    expect(read('$20 X سهم:60/40').shares!.map(s => s.percent)).toEqual([60, 40]);
    expect(() => read('$20 X سهم:60/50')).toThrow('سهم');
    expect(parsePurchase('$20 X\nچیزی: ۵').error).toContain('چیزی');
    expect(parsePurchase('$20 X\nنرخ: abc').error).toContain('نرخ');
    expect(splitPurchases('a\nb\n\n\nc')).toEqual(['a\nb', 'c']);
  });

  it('reads partner lists only when they add up', () => {
    expect(parsePartners('شریک یک ۶۰\nشریک دو: 40%')).toEqual([{ name: 'شریک یک', percent: 60 }, { name: 'شریک دو', percent: 40 }]);
    expect(parsePartners('A 60\nB 50')).toBeNull();
    expect(parsePartners('A 50\nA 50')).toBeNull();
  });

  it('exports text that cannot run as a formula', () => {
    const e: any = { ...read('$20 X'), id: 1, ref: 'FN-1', customer: '=HYPERLINK("x")', totalMinor: 2000, costRials: 58_000_000, receivedRials: 66_120_000, profitRials: 8_120_000, status: 'complete', shares: ctx.partners };
    const csv = toCsv([e]);
    expect(csv.startsWith('\ufeff')).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('5800000,6612000,812000,406000,406000');
  });
});
