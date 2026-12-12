import { describe, expect, it } from 'vitest';
import { setup } from './helpers.ts';

const fake = (tgju: Record<string, string>, nobitex: Record<string, string>) => async (url: string) => {
  if (url.includes('tgju')) return { current: Object.fromEntries(Object.entries(tgju).map(([k, p]) => [k, { p }])) };
  const m = url.match(/srcCurrency=(\w+)&dstCurrency=(\w+)/)!;
  const pair = `${m[1]}-${m[2]}`;
  return nobitex[pair] ? { status: 'ok', stats: { [pair]: { latest: nobitex[pair], isClosed: false } } } : { status: 'ok', stats: {} };
};

describe('live FX rates', () => {
  it('reads tgju and nobitex, falls back, and derives cross rates', async () => {
    const { paychi } = await setup();
    const res = await paychi.rates.refresh(paychi.config, fake({ price_dollar_rl: '1,050,000', price_eur: '1,200,000' }, { 'usdt-rls': '1040000' }));
    expect(res.filter(r => r.rate && !r.skipped).map(r => `${r.pair}=${r.rate}@${r.source}`)).toEqual([
      'USD/IRR=1050000@tgju:price_dollar_rl', 'EUR/IRR=1200000@tgju:price_eur', 'USDT/IRR=1040000@nobitex:usdt-rls',
    ]);
    const lookup = await paychi.rates.lookup();
    expect(lookup('EUR', 'USD')).toBeCloseTo(1200000 / 1050000);
    expect(lookup('IRR', 'USD')).toBeCloseTo(1 / 1050000);

    // tgju down for USD: nobitex fills in.
    const res2 = await paychi.rates.refresh(paychi.config, fake({}, { 'usdt-rls': '1060000' }));
    expect(res2.find(r => r.pair === 'USD/IRR' && !r.skipped)).toMatchObject({ rate: 1060000, source: 'nobitex:usdt-rls' });
  });

  it('refuses implausible jumps', async () => {
    const { paychi } = await setup();
    await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
    await paychi.rates.refresh(paychi.config, fake({ price_dollar_rl: '10,000' }, {}));
    expect((await paychi.rates.lookup())('USD', 'IRR')).toBe(1_000_000);
  });
});
