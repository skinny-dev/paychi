import { describe, expect, it } from 'vitest';
import { hasDemoData, removeDemoData, seedDemoData } from '../src/db/demo-data.ts';
import { setup } from './helpers.ts';

describe('demo data', () => {
  it('loads about 100 completed orders, ranks popular services, and removes cleanly', async () => {
    const { paychi } = await setup();
    const r = await seedDemoData(paychi);
    expect(r.orders).toBe(100);
    const top = await paychi.catalog.storefront(3);
    expect(top.map(p => p.nameEn)).toEqual(['ChatGPT', 'Claude', 'ElevenLabs']);
    expect(top[0]!.timesOrdered).toBe(14);
    expect((await paychi.catalog.storefront(12)).map(p => p.nameEn)).toHaveLength(12);
    // Every demo service has its plans as confirmed prices.
    expect((await paychi.catalog.variants(top[0]!.id)).map(v => [v.labelEn, v.amountMinor, v.verified]))
      .toEqual([['Go · monthly', 800, true], ['Plus · monthly', 2000, true], ['Pro · monthly', 20000, true]]);
    await expect(seedDemoData(paychi)).rejects.toThrow(/already loaded/);

    expect(await removeDemoData(paychi.db)).toEqual({ orders: 100 });
    expect(await hasDemoData(paychi.db)).toBe(false);
    expect(await paychi.catalog.storefront(3)).toEqual([]);
    expect(await paychi.catalog.variants(top[0]!.id)).toEqual([]);
  });
});
