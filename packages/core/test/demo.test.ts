import { describe, expect, it } from 'vitest';
import { hasDemoData, removeDemoData, seedDemoData } from '../src/db/demo-data.ts';
import { setup } from './helpers.ts';

describe('demo data', () => {
  it('loads about 100 completed orders, ranks popular services, and removes cleanly', async () => {
    const { paychi } = await setup();
    const r = await seedDemoData(paychi);
    expect(r.orders).toBe(100);
    const top = await paychi.catalog.storefront(3);
    expect(top.map(p => p.nameEn)).toEqual(['ChatGPT', 'Claude', 'Spotify']);
    expect(top[0]!.timesOrdered).toBe(28);
    // No plan prices become confirmed for real customers.
    expect((await paychi.catalog.variants(top[0]!.id)).filter(v => v.verified)).toEqual([]);
    await expect(seedDemoData(paychi)).rejects.toThrow(/already loaded/);

    expect(await removeDemoData(paychi.db)).toEqual({ orders: 100 });
    expect(await hasDemoData(paychi.db)).toBe(false);
    expect(await paychi.catalog.storefront(3)).toEqual([]);
  });
});
