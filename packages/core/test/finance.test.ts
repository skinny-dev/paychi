import { describe, expect, it } from 'vitest';
import { formatJalali, fromJalali, jalaliMonthRange, parseDate, splitProfit, type FinanceInput } from '../src/index.ts';
import { paidOrder, setup } from './helpers.ts';

const sale = (o: Partial<FinanceInput> = {}): FinanceInput => ({
  kind: 'sale', date: '2026-12-25', title: 'Premium', qty: 2, currency: 'USDT', unitMinor: 1200, feeMinor: 20, rate: 2_900_000, rateSource: 'exact', receivedRials: 80_010_000, ...o,
});

async function books() {
  const s = await setup();
  await s.paychi.finance.setPartners(s.operator.id, [{ name: 'A', percent: 50 }, { name: 'B', percent: 50 }]);
  return { ...s, f: s.paychi.finance, op: s.operator.id };
}

describe('jalali dates', () => {
  it('converts both ways and knows leap years', () => {
    expect(fromJalali(1405, 1, 1)).toBe('2026-03-21');
    expect(fromJalali(1405, 10, 9)).toBe('2026-12-30');
    expect(formatJalali('2026-12-30')).toBe('1405/10/09');
    expect(fromJalali(1403, 12, 30)).toBe('2025-03-20');
    expect(fromJalali(1404, 12, 30)).toBeNull();
    expect(parseDate('1405-7-31')).toBeNull();
    expect(parseDate('2026-02-30')).toBeNull();
    expect(jalaliMonthRange(1405, 12)).toEqual({ from: '2027-02-20', to: '2027-03-21' });
  });
});

describe('finance', () => {
  it('never loses a rial when splitting', () => {
    const shares = [33.3, 33.3, 33.4].map((percent, i) => ({ id: String(i), name: String(i), percent }));
    for (const n of [1, 100, -101, 9_830_001]) expect(splitProfit(n, shares).reduce((a, b) => a + b, 0)).toBe(n);
  });

  it('counts profit only with a real rate and money in, and takes running costs off', async () => {
    const { f, op } = await books();
    const [a] = await f.record(op, [sale(), sale({ rateSource: 'estimated' }), sale({ receivedRials: null }), sale({ kind: 'expense', title: 'Server', qty: 1, currency: 'EUR', unitMinor: 600, feeMinor: 0, rate: 1_000_000, receivedRials: 5 })]);
    expect(a).toMatchObject({ totalMinor: 2420, costRials: 70_180_000, profitRials: 9_830_000, status: 'complete' });
    const s = await f.summary();
    expect(s).toMatchObject({ salesProfitRials: 9_830_000, expenseRials: 6_000_000, netRials: 3_830_000, awaiting: { count: 1 }, needsRate: { count: 1 } });
    expect(s.partners.map(p => p.rials)).toEqual([1_915_000, 1_915_000]);
    expect((await f.summary({ from: '2026-12-26' })).receivedRials).toBe(0);
    expect((await f.summary({ from: '2026-12-25', to: '2026-12-26' })).receivedRials).toBe(80_010_000);
  });

  it('keeps the old split on old records when shares change', async () => {
    const { f, op } = await books();
    const [old] = await f.record(op, [sale()]);
    await f.setPartners(op, [{ name: 'A', percent: 70 }, { name: 'C', percent: 30 }]);
    await f.record(op, [sale()]);
    await f.update(op, old!.id, sale({ note: 'x' }));
    expect((await f.get(old!.id)).shares.map(s => s.percent)).toEqual([50, 50]);
    expect(Object.fromEntries((await f.summary()).partners.map(p => [p.name, p.rials]))).toEqual({ A: 4_915_000 + 6_881_000, C: 2_949_000, B: 4_915_000 });
    // A corrected name shows everywhere.
    const a = (await f.settings()).partners[0]!;
    await f.renamePartner(op, a.id, 'Ali');
    expect((await f.summary()).partners[0]!.name).toBe('Ali');
  });

  it('refuses bad shares, bad records, customers, and saves a batch whole or not at all', async () => {
    const { f, op, customer } = await books();
    await expect(f.setPartners(op, [{ name: 'A', percent: 60 }])).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(f.record(customer.id, [sale()])).rejects.toMatchObject({ code: 'forbidden' });
    await expect(f.record(op, [sale(), sale({ rate: 0 })])).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(f.record(op, [sale(), sale({ orderRef: 'PC-NOPE22' })])).rejects.toMatchObject({ code: 'not_found' });
    expect(await f.list()).toEqual([]);
  });

  it('fills in an order, keeps one record per order, and lets a removed one be recorded again', async () => {
    const { f, op, paychi, customer } = await books();
    const o = await paidOrder(paychi, customer.id, op, 'https://shop.example.com/x');
    expect((await f.unrecordedOrders()).map(x => x.ref)).toEqual([o.ref]);
    const d = await f.draftForOrder(o.ref);
    expect(d).toMatchObject({ customer: 'Customer', currency: 'USD', unitMinor: 1000, rate: 1_000_000, rateSource: 'live', receivedRials: o.payAmountMinor });
    const [first] = await f.record(op, [d as FinanceInput]);
    const [again] = await f.record(op, [{ ...(d as FinanceInput), rate: 1_100_000, rateSource: 'exact' }]);
    expect(again!.id).toBe(first!.id);
    expect(again!.costRials).toBe(11_000_000);
    expect(await f.unrecordedOrders()).toEqual([]);
    await f.remove(op, again!.id);
    expect(await f.list()).toEqual([]);
    expect((await f.record(op, [d as FinanceInput]))[0]!.id).not.toBe(first!.id);
  });

  it('keeps test payments out', async () => {
    const { f, op, paychi, customer } = await books();
    const o = await paidOrder(paychi, customer.id, op, 'https://shop.example.com/x');
    await paychi.db.query(`UPDATE users SET platform = 'demo' WHERE id = $1`, [customer.id]);
    await expect(f.draftForOrder(o.ref)).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await f.unrecordedOrders()).toEqual([]);
  });
});
