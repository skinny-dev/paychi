import { describe, expect, it } from 'vitest';
import { paidOrder, setup } from './helpers.ts';
import type { OrderEvent } from '../src/types.ts';
import { BRAND_SEED, matchBrand, seedBrands } from '../src/db/brands.ts';

describe('matchBrand', () => {
  const brands = BRAND_SEED.map(b => ({ slug: b.slug, nameEn: b.en, nameFa: b.fa, hosts: b.hosts }));
  const slug = (w: Parameters<typeof matchBrand>[1]) => matchBrand(brands, w)?.slug ?? null;
  it('finds the brand by the link, then by its name in the text', () => {
    expect(slug({ link: 'https://open.spotify.com/premium' })).toBe('spotify');
    expect(slug({ link: 'www.netflix.com/signup' })).toBe('netflix');
    expect(slug({ text: 'Discord Nitro 1 month' })).toBe('discord');
    expect(slug({ text: 'Gemini Advanced' })).toBe('gemini');
    expect(slug({ text: 'اشتراک اسپاتیفای' })).toBe('spotify');
    expect(slug({ text: 'Apple Music family' })).toBe('apple-music');
  });
  it('does not match parts of other words', () => {
    expect(slug({ text: 'canvas print' })).toBeNull();
    expect(slug({ text: 'ساندکلاد' })).toBe('soundcloud');
    expect(slug({ text: 'Payment on example.com' })).toBeNull();
  });
});

describe('custom order lifecycle', () => {
  it('goes from link to completed and lands in the catalog', async () => {
    const { paychi, customer, operator } = await setup();
    const events: OrderEvent[] = [];
    paychi.orders.onEvent(e => { events.push(e); });
    await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');

    const order = await paychi.orders.createCustom(customer.id, {
      details: 'Please pay this course https://www.udemy.com/course/xyz/ 1 year',
      itemAmountMinor: 2000, itemCurrency: 'usd', credentials: 'login: me@x.com pw: secret',
      files: [{ platform: 'telegram', fileRef: 'file-1' }],
    });
    expect(order.ref).toMatch(/^PC-[2-9A-Z]{6}$/);
    expect(order.status).toBe('submitted'); // manual quote mode
    expect(order.merchantHost).toBe('udemy.com');
    expect(order.hasCredentials).toBe(true);
    expect(await paychi.orders.attachments(order.id)).toHaveLength(1);

    // Ciphertext only in the DB.
    const { rows } = await paychi.db.query<{ payload: string }>('SELECT payload FROM order_secrets');
    expect(rows[0]!.payload).not.toContain('secret');

    // Customers can't act as operators.
    await expect(paychi.orders.setQuote(order.ref, customer.id, { itemAmountMinor: 2000, itemCurrency: 'USD' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(paychi.orders.revealCredentials(order.ref, customer.id)).rejects.toMatchObject({ code: 'forbidden' });

    const quoted = await paychi.orders.setQuote(order.ref, operator.id, { itemAmountMinor: 2000, itemCurrency: 'USD', feeMinor: 300 });
    expect(quoted).toMatchObject({ status: 'quoted', feeMinor: 300, totalMinor: 2300 });

    const opts = await paychi.orders.paymentOptions(order.ref, customer.id);
    expect(opts.find(o => o.method.id === 'card_irr')).toMatchObject({ available: true, payAmountMinor: 23_000_000 });
    await expect(paychi.orders.choosePaymentMethod(order.ref, customer.id, 'usdt_trc20')).rejects.toMatchObject({ code: 'method_unavailable' });

    const awaiting = await paychi.orders.choosePaymentMethod(order.ref, customer.id, 'card_irr');
    expect(awaiting).toMatchObject({ status: 'awaiting_payment', payCurrency: 'IRR', payAmountMinor: 23_000_000 });
    expect(awaiting.payDeadline!.getTime()).toBeGreaterThan(Date.now());

    await paychi.orders.submitPayment(order.ref, customer.id, { platform: 'telegram', fileRef: 'receipt-1' });
    await paychi.orders.verifyPayment(order.ref, operator.id);
    expect(await paychi.orders.revealCredentials(order.ref, operator.id)).toBe('login: me@x.com pw: secret');

    const done = await paychi.orders.complete(order.ref, operator.id, 'Paid, receipt attached');
    expect(done.status).toBe('completed');
    expect(done.promotedProductId).toBeTruthy();
    expect(await paychi.orders.revealCredentials(order.ref, operator.id)).toBeNull(); // purged

    const promoted = await paychi.catalog.product(done.promotedProductId!);
    expect(promoted).toMatchObject({ source: 'promoted', active: true, merchantHosts: ['udemy.com'], timesOrdered: 1 });

    // A second order on the same merchant is recognised and bumps popularity.
    const again = await paychi.orders.createCustom(customer.id, { details: 'https://udemy.com/course/other' });
    expect(again.productId).toBe(promoted.id);
    await paychi.orders.setQuote(again.ref, operator.id, { itemAmountMinor: 1000, itemCurrency: 'USD' });
    await paychi.orders.choosePaymentMethod(again.ref, customer.id, 'card_irr');
    await paychi.orders.submitPayment(again.ref, customer.id, { platform: 'telegram', fileRef: 'r2' });
    await paychi.orders.verifyPayment(again.ref, operator.id);
    await paychi.orders.complete(again.ref, operator.id, 'done');
    expect((await paychi.catalog.product(promoted.id)).timesOrdered).toBe(2);

    expect(events.map(e => e.to).slice(0, 6)).toEqual(['submitted', 'quoted', 'awaiting_payment', 'payment_submitted', 'paid', 'completed']);
    const audit = await paychi.db.query('SELECT * FROM audit_log');
    expect(audit.rows.length).toBe(1); // the purged read logs nothing
  });

  it('auto-quotes when configured and the amount is known', async () => {
    const { paychi, customer } = await setup({ quoteMode: 'auto' });
    await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
    const order = await paychi.orders.createCustom(customer.id, { details: 'https://chatgpt.com plus', itemAmountMinor: 2000, itemCurrency: 'USD' });
    expect(order.status).toBe('quoted');
    expect(order.feeMinor).toBe(280); // standard 10% + 2% + 2%
    expect(order.totalMinor).toBe(2280);
  });

  it('stays submitted in auto mode when no rate exists', async () => {
    const { paychi, customer } = await setup({ quoteMode: 'auto' });
    const order = await paychi.orders.createCustom(customer.id, { details: 'x', itemAmountMinor: 2000, itemCurrency: 'EUR' });
    expect(order.status).toBe('submitted');
  });

  it('only lets the owner see or cancel an order', async () => {
    const { paychi, customer } = await setup();
    const other = await paychi.users.upsert({ platform: 'telegram', platformUserId: '200' });
    const order = await paychi.orders.createCustom(customer.id, { details: 'gift card please' });
    await expect(paychi.orders.getForUser(order.ref, other.id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(paychi.orders.cancel(order.ref, other.id)).rejects.toMatchObject({ code: 'not_found' });
    expect((await paychi.orders.cancel(order.ref.toLowerCase(), customer.id)).status).toBe('cancelled');
    await expect(paychi.orders.cancel(order.ref, customer.id)).rejects.toMatchObject({ code: 'invalid_transition' });
  });

  it('rejects late receipts and lets operators bounce a bad receipt', async () => {
    const { paychi, customer, operator } = await setup();
    await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
    const order = await paychi.orders.createCustom(customer.id, { details: 'x' });
    await paychi.orders.setQuote(order.ref, operator.id, { itemAmountMinor: 500, itemCurrency: 'USD' });
    await paychi.orders.choosePaymentMethod(order.ref, customer.id, 'card_irr');
    await paychi.db.query(`UPDATE orders SET pay_deadline = now() - interval '1 minute' WHERE id = $1`, [order.id]);
    await expect(paychi.orders.submitPayment(order.ref, customer.id, { platform: 'telegram', fileRef: 'r' })).rejects.toMatchObject({ code: 'payment_window_expired' });
    // Picking a method again re-prices and reopens the window.
    await paychi.orders.choosePaymentMethod(order.ref, customer.id, 'card_irr');
    await paychi.orders.submitPayment(order.ref, customer.id, { platform: 'telegram', fileRef: 'r' });
    const back = await paychi.orders.rejectPayment(order.ref, operator.id, 'amount does not match');
    expect(back.status).toBe('awaiting_payment');
  });
});

describe('catalog', () => {
  it('starts empty and only grows from paid orders', async () => {
    const { paychi, customer, operator } = await setup();
    await seedBrands(paychi.db);
    expect(await paychi.catalog.storefront()).toEqual([]);

    // Cancelled or unpaid orders don't count.
    const o = await paychi.orders.createCustom(customer.id, { details: 'https://store.steampowered.com/app/1' });
    await paychi.orders.cancel(o.ref, customer.id);
    expect(await paychi.catalog.storefront()).toEqual([]);

    await paidOrder(paychi, customer.id, operator.id, 'https://chatgpt.com/#pricing');
    await paidOrder(paychi, customer.id, operator.id, 'https://store.steampowered.com/app/1');
    await paidOrder(paychi, customer.id, operator.id, 'https://help.steampowered.com/gift');
    const list = await paychi.catalog.storefront();
    expect(list.map(p => [p.nameEn, p.timesOrdered])).toEqual([['steampowered.com', 2], ['chatgpt.com', 1]]);
    // Each got its brand from the site, with a .png icon.
    const brands = await paychi.catalog.brandMap();
    expect(list.map(p => brands.get(p.brandId!)?.icon)).toEqual(['brands/steam.png', 'brands/chatgpt.png']);

    // A paid site with no brand (no icon) stays out of the popular section until it gets one.
    await paidOrder(paychi, customer.id, operator.id, 'https://unknown-shop.example/x');
    expect((await paychi.catalog.storefront()).map(p => p.nameEn)).not.toContain('unknown-shop.example');
    const shop = (await paychi.catalog.all()).find(p => p.nameEn === 'unknown-shop.example')!;
    await expect(paychi.catalog.setFeatured(shop.id, true)).rejects.toMatchObject({ code: 'brand_icon_required' });
    await paychi.catalog.setBrand(shop.id, 'canva');
    expect((await paychi.catalog.storefront()).map(p => p.nameEn)).toContain('unknown-shop.example');
  });

  it('lets admins pin, order, rename and hide products', async () => {
    const { paychi, customer, operator } = await setup();
    for (const url of ['https://a.com', 'https://b.com', 'https://c.com']) await paidOrder(paychi, customer.id, operator.id, url);
    const byName = async (n: string) => (await paychi.catalog.all()).find(p => p.nameEn === n)!;
    const c = await byName('c.com'), b = await byName('b.com'), a = await byName('a.com');
    // The popular section needs brands with icons.
    for (const [x, slug] of [[a, 'a'], [b, 'b'], [c, 'c']] as const) {
      await paychi.db.query(`INSERT INTO brands (slug, name_en, name_fa, icon) VALUES ($1, $1, $1, $2)`, [slug, `brands/${slug}.png`]);
      await paychi.catalog.setBrand(x.id, slug);
    }

    await paychi.catalog.setFeatured(c.id, true);
    await paychi.catalog.setFeatured(a.id, true);
    expect((await paychi.catalog.featured()).map(p => p.nameEn)).toEqual(['c.com', 'a.com']);
    await paychi.catalog.move(a.id, -1);
    expect((await paychi.catalog.featured()).map(p => p.nameEn)).toEqual(['a.com', 'c.com']);
    expect((await paychi.catalog.storefront()).map(p => p.nameEn)).toEqual(['a.com', 'c.com', 'b.com']);

    await paychi.catalog.rename(c.id, 'ChatGPT Plus', 'چت‌جی‌پی‌تی پلاس');
    await paychi.catalog.setActive(b.id, false);
    expect((await paychi.catalog.storefront()).map(p => p.nameFa)).toEqual(['a.com', 'چت‌جی‌پی‌تی پلاس']);

    // A catalog order for a pinned product still counts.
    const order = await paychi.orders.createFromCatalog(customer.id, { productId: c.id, details: '1 month' });
    expect(order).toMatchObject({ kind: 'catalog', productId: c.id, title: 'ChatGPT Plus' });
  });

  it('uses a fixed-price variant as the item amount', async () => {
    const { paychi, customer, operator } = await setup({ quoteMode: 'auto' });
    const done = await paidOrder(paychi, customer.id, operator.id, 'https://store.steampowered.com/app/1');
    const productId = done.promotedProductId!;
    const { rows } = await paychi.db.query<{ id: number }>(
      `INSERT INTO product_variants (product_id, label_en, label_fa, amount_minor, currency) VALUES ($1, '$20', '۲۰ دلار', 2000, 'USD') RETURNING id`, [productId]);
    const order = await paychi.orders.createFromCatalog(customer.id, { productId, variantId: rows[0]!.id });
    expect(order).toMatchObject({ status: 'quoted', itemAmountMinor: 2000, itemCurrency: 'USD' });
  });
});
