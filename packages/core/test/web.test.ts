import { describe, expect, it } from 'vitest';
import { setup } from './helpers.ts';

describe('website requests', () => {
  it('turns a website draft into the customer\'s order once, and shows its status', async () => {
    const { paychi, customer, operator } = await setup();
    const token = await paychi.web.create({ text: 'Claude Max', link: 'https://claude.ai', planName: 'Max 5x · monthly', itemAmountMinor: 10000, itemCurrency: 'usd', note: 'Account: me@example.com' });
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(await paychi.web.status(token)).toEqual({ token, claimed: false, order: null });

    const order = await paychi.web.claim(token, customer.id);
    expect(order).toMatchObject({ userId: customer.id, planName: 'Max 5x · monthly', itemAmountMinor: 10000, itemCurrency: 'USD', merchantHost: 'claude.ai' });
    expect(order.details).toContain('Account: me@example.com');
    expect(order.details).toContain('From the website');

    // Opening the link again gives the same order; another person can't take it.
    expect((await paychi.web.claim(token, customer.id)).ref).toBe(order.ref);
    const other = await paychi.users.upsert({ platform: 'telegram', platformUserId: '101', displayName: 'Other' });
    await expect(paychi.web.claim(token, other.id)).rejects.toMatchObject({ code: 'forbidden' });

    await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
    await paychi.orders.setQuote(order.ref, operator.id, { itemAmountMinor: 10000, itemCurrency: 'USD' });
    const s = await paychi.web.status(token);
    expect(s).toMatchObject({ claimed: true, order: { ref: order.ref, status: 'quoted', totalMinor: 11400 } });
  });

  it('refuses bad tokens and empty requests', async () => {
    const { paychi, customer } = await setup();
    await expect(paychi.web.claim('nope', customer.id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(paychi.web.status('x'.repeat(22))).rejects.toMatchObject({ code: 'not_found' });
    await expect(paychi.web.create({ text: '  ' })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(paychi.web.create({ text: 'x', itemAmountMinor: -5 })).rejects.toMatchObject({ code: 'invalid_input' });
  });
});
