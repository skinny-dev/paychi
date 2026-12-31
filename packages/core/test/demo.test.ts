import { describe, expect, it } from 'vitest';
import { hasDemoData, removeDemoData, seedDemoData } from '../src/db/demo-data.ts';
import { setup } from './helpers.ts';

describe('demo data', () => {
  it('loads about 100 completed orders, ranks popular services, and removes cleanly', async () => {
    const { paychi } = await setup();
    // An operator already confirmed one Netflix plan at a different price.
    const nf = await paychi.catalog.productForHost('netflix.com');
    await paychi.catalog.upsertPlan(nf, 'Standard · monthly', 1799, 'USD', true);
    const r = await seedDemoData(paychi);
    expect((await paychi.catalog.variants(nf)).find(v => v.labelEn === 'Standard · monthly')).toMatchObject({ amountMinor: 1799, verified: true });
    expect(r.orders).toBe(102);
    const top = await paychi.catalog.storefront(3);
    expect(top.map(p => p.nameEn)).toEqual(['ChatGPT', 'Claude', 'ElevenLabs']);
    expect(top[0]!.timesOrdered).toBe(14);
    expect((await paychi.catalog.storefront(12)).map(p => p.nameEn)).toHaveLength(12);
    // Every demo service has its plans, as estimates an operator still confirms.
    expect((await paychi.catalog.variants(top[0]!.id)).map(v => [v.labelEn, v.amountMinor, v.verified]))
      .toEqual([['Go · monthly', 800, false], ['Plus · monthly', 2000, false], ['Pro · monthly', 20000, false]]);
    await expect(seedDemoData(paychi)).rejects.toThrow(/already loaded/);

    expect(await removeDemoData(paychi.db)).toEqual({ orders: 102 });
    // A plan an operator saved before the demo survives it, untouched.
    expect((await paychi.catalog.verifiedPlansForHost('netflix.com')).map(v => [v.labelEn, v.amountMinor])).toEqual([['Standard · monthly', 1799]]);
    expect(await hasDemoData(paychi.db)).toBe(false);
    expect(await paychi.catalog.storefront(3)).toEqual([]);
    expect(await paychi.catalog.variants(top[0]!.id)).toEqual([]);
  });
});
