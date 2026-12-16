import { createServer, type Server } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configSchema, createPaychi, defaultConfig, migrate, seedBrands, type Paychi } from '@paychi/core';
import { createPgliteDb } from '../../../packages/core/src/db/pglite.ts';
import { createWebHandler } from '../src/api.ts';

const page = `<html><body><h2>Pro</h2><p>$20 / month</p><h2>Max 5x</h2><p>$100 / month</p></body></html>`;

let server: Server, base: string, paychi: Paychi;
beforeEach(async () => {
  const db = await createPgliteDb();
  await migrate(db);
  paychi = createPaychi({ db, config: configSchema.parse({ ...defaultConfig, gateway: { ...defaultConfig.gateway, cards: [{ id: 'mellat1', bank: { en: 'Mellat', fa: 'ملت' }, number: '6104337711112222', holder: 'Paychi', enabled: true, smsHints: [] }] } }), pageFetch: async () => ({ html: page, contentType: 'text/html' }) });
  await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
  const dir = mkdtempSync(join(tmpdir(), 'web-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>hero</title>');
  server = createServer(createWebHandler(paychi, { botUsername: 'paychi_test_bot', staticDirs: [dir] }));
  await new Promise<void>(r => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterEach(() => new Promise<void>(r => server.close(() => r())));

const post = (path: string, data: unknown) => fetch(base + path, { method: 'POST', body: JSON.stringify(data), headers: { 'content-type': 'application/json' } });

describe('web api', () => {
  it('shows a failed-payment page for an unknown online payment, without leaking anything', async () => {
    const r = await fetch(base + '/api/gateway/ipg/callback?ref=PY-NOPE00&Authority=A1&Status=OK');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const html = await r.text();
    expect(html).toContain('پرداخت انجام نشد');
    expect(html).toContain('https://t.me/paychi_test_bot');
  });

  it('lists popular services with their brand icon, and leaves out those without one', async () => {
    await seedBrands(paychi.db);
    const mark = async (host: string) => {
      const id = await paychi.catalog.productForHost(host);
      await paychi.db.query('UPDATE products SET times_ordered = 3, active = true WHERE id = $1', [id]);
    };
    await mark('spotify.com');
    await mark('no-brand.example');
    const { items } = await (await fetch(base + '/api/popular')).json();
    expect(items).toHaveLength(1);
    expect(items[0].brand).toMatchObject({ slug: 'spotify', color: '#1DB954', icon: '/brands/spotify.png' });
  });

  it('knows a service from a name being typed, and from brands in the database', async () => {
    await seedBrands(paychi.db);
    await paychi.catalog.productForHost('aeza.net');
    await paychi.db.query("UPDATE products SET name_en = 'Aeza' WHERE 'aeza.net' = ANY(merchant_hosts)");
    const hint = async (text: string) => (await fetch(base + '/api/hint', { method: 'POST', body: JSON.stringify({ text }) })).json();
    expect(await hint('ChatGP')).toMatchObject({ kind: 'service', host: 'chatgpt.com', source: 'guess' });
    expect(await hint('duolingo super')).toMatchObject({ kind: 'service', host: 'duolingo.com' });
    expect(await hint('اسپاتیف')).toMatchObject({ kind: 'service', host: 'spotify.com' });
    expect(await hint('نتفلی')).toMatchObject({ kind: 'service', host: 'netflix.com' });
    expect(await hint('چت جی پی')).toMatchObject({ kind: 'service', host: 'chatgpt.com' });
    expect(await hint('aeza hosting')).toMatchObject({ kind: 'service', host: 'aeza.net' });
  });

  it('lists the brands with icons for the names on the site', async () => {
    await seedBrands(paychi.db);
    const { brands } = await (await fetch(base + '/api/brands')).json();
    expect(brands.length).toBe(24);
    expect(brands.find((b: any) => b.slug === 'netflix')).toMatchObject({ name: 'Netflix', icon: '/brands/netflix.png', hosts: ['netflix.com'] });
  });

  it('serves the real brand logo from the logo API, keeps it, and falls back to the placeholder', async () => {
    await seedBrands(paychi.db);
    // A 64x64 PNG header is enough for the size check.
    const png = new Uint8Array(64); png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 64, 0, 0, 0, 64]);
    const asked: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), 'web-'));
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, 'brands'));
    writeFileSync(join(dir, 'brands', 'netflix.png'), 'placeholder');
    const srv = createServer(createWebHandler(paychi, {
      botUsername: 'b', staticDirs: [dir],
      brandLogos: { token: 'pk_test', fetch: async url => { asked.push(url); return url.includes('spotify.com') ? { status: 200, body: png } : { status: 404, body: new Uint8Array() }; } },
    }));
    await new Promise<void>(r => srv.listen(0, r));
    const at = `http://127.0.0.1:${(srv.address() as any).port}`;
    try {
      const r = await fetch(at + '/brands/spotify.png');
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toBe('image/png');
      expect(new Uint8Array(await r.arrayBuffer())).toEqual(png);
      expect(asked[0]).toContain('img.logo.dev/spotify.com?token=pk_test');
      // Kept in the database: no second call.
      await fetch(at + '/brands/spotify.png');
      expect(asked.filter(u => u.includes('spotify.com'))).toHaveLength(1);
      // No logo anywhere: the placeholder file.
      expect(await (await fetch(at + '/brands/netflix.png')).text()).toBe('placeholder');
    } finally { await new Promise<void>(r => srv.close(() => r())); }
  });

  it('serves the page and health', async () => {
    expect(await (await fetch(base + '/')).text()).toContain('hero');
    expect(await (await fetch(base + '/api/health')).json()).toEqual({ ok: true, bot: 'paychi_test_bot', ai: false });
    expect((await fetch(base + '/../etc/passwd')).status).toBe(404);
  });

  it('understands a service name and suggests the plan the customer named', async () => {
    const r = await (await post('/api/understand', { text: 'اشتراک کلاد مکس میخواستم' })).json();
    expect(r).toMatchObject({ kind: 'service', host: 'claude.ai' });
    expect(r.plans.length).toBeGreaterThan(0);
    if (r.suggested >= 0) expect(r.plans[r.suggested].name.toLowerCase()).toContain('max');
  });

  it('asks how much to add for a balance top-up instead of listing plans', async () => {
    const r = await (await post('/api/understand', { text: 'top up my ChatGPT balance' })).json();
    expect(r).toMatchObject({ kind: 'service', topUp: true, plans: [] });
    const l = await (await post('/api/understand', { text: 'میخوام حساب aeza.net م رو شارژ کنی' })).json();
    expect(l).toMatchObject({ kind: 'link', topUp: true, host: 'aeza.net', plans: [] });
  });

  it('spots invoice links and unknown text', async () => {
    expect(await (await post('/api/understand', { text: 'https://pay.example.com/i/123' })).json()).toMatchObject({ kind: 'invoice', host: 'pay.example.com' });
    expect(await (await post('/api/understand', { text: 'some course I need' })).json()).toMatchObject({ kind: 'other' });
    expect((await post('/api/understand', { text: '' })).status).toBe(400);
  });

  it('gives rial rates and the fee share for toman prices', async () => {
    const r = await (await fetch(base + '/api/rates')).json();
    expect(r.irr.USD).toBe(1_000_000);
    expect(r.feePercent).toBe(14);
  });

  it('prices with the engine fee and payment methods', async () => {
    const r = await (await post('/api/preview', { amountMinor: 10000, currency: 'USD' })).json();
    expect(r).toMatchObject({ itemAmountMinor: 10000, feeMinor: 1400, totalMinor: 11400 });
    expect(r.methods[0]).toMatchObject({ id: 'card_irr', available: true, payCurrency: 'IRR' });
    expect((await post('/api/preview', { amountMinor: -1, currency: 'USD' })).status).toBe(400);
  });

  it('saves a request, links to the bot, and follows the order', async () => {
    const res = await post('/api/requests', { text: 'Claude Max', link: 'https://claude.ai', planName: 'Max 5x · monthly', amountMinor: 10000, currency: 'USD', note: 'me@example.com', credentials: 'secret' });
    expect(res.status).toBe(201);
    const { token, telegramUrl } = await res.json();
    expect(telegramUrl).toBe(`https://t.me/paychi_test_bot?start=web_${token}`);
    expect(await (await fetch(`${base}/api/requests/${token}`)).json()).toEqual({ token, claimed: false, order: null });

    const user = await paychi.users.upsert({ platform: 'telegram', platformUserId: '100', displayName: 'C' });
    const order = await paychi.web.claim(token, user.id);
    expect(order.hasCredentials).toBe(false);
    const s = await (await fetch(`${base}/api/requests/${token}`)).json();
    expect(s).toMatchObject({ claimed: true, order: { ref: order.ref, status: 'submitted' } });
    expect((await fetch(`${base}/api/requests/${'a'.repeat(22)}`)).status).toBe(404);
  });

  it('gives live hints while typing and a follow-up question when unclear', async () => {
    expect(await (await post('/api/hint', { text: 'need spotify family' })).json()).toMatchObject({ kind: 'service', host: 'spotify.com', planWords: ['family'], source: 'names' });
    expect(await (await post('/api/hint', { text: 'buy.stripe.com/abc' })).json()).toMatchObject({ kind: 'invoice', host: 'buy.stripe.com' });
    expect(await (await post('/api/hint', { text: 'something random' })).json()).toEqual({ kind: 'none' });
    const c = await (await post('/api/clarify', { text: 'a course', history: [], lang: 'en' })).json();
    expect(c.reply.length).toBeGreaterThan(0);
    expect(c.result).toBeNull();
    const found = await (await post('/api/clarify', { text: 'spotify', history: [{ role: 'assistant', text: 'Which service?' }], lang: 'en' })).json();
    expect(found.result).toMatchObject({ kind: 'service', host: 'spotify.com' });
  });

  it('keeps AI calls within the per-client and daily budget', async () => {
    let calls = 0;
    const db = await createPgliteDb();
    await migrate(db);
    const reader = { intent: async () => { calls++; return null; } };
    const p2 = createPaychi({ db, config: configSchema.parse({ ...defaultConfig, gateway: { ...defaultConfig.gateway, cards: [{ id: 'mellat1', bank: { en: 'Mellat', fa: 'ملت' }, number: '6104337711112222', holder: 'Paychi', enabled: true, smsHints: [] }] } }), aiRequestReader: reader, pageFetch: async () => null });
    const s2 = createServer(createWebHandler(p2, { botUsername: 'b', staticDirs: [], ai: true, aiDailyCap: 5, aiHintsPerMinute: 3 }));
    await new Promise<void>(r => s2.listen(0, r));
    const b2 = `http://127.0.0.1:${(s2.address() as any).port}`;
    const hint = (text: string) => fetch(b2 + '/api/hint', { method: 'POST', body: JSON.stringify({ text }) }).then(r => r.json());
    for (let i = 0; i < 6; i++) expect(await hint(`some unclear thing ${i}`)).toEqual({ kind: 'none' });
    expect(calls).toBe(3); // per-client minute limit
    expect(await hint('need spotify')).toMatchObject({ kind: 'service', source: 'names' }); // names still work
    for (let i = 0; i < 4; i++) await fetch(b2 + '/api/understand', { method: 'POST', body: JSON.stringify({ text: `unclear request ${i}` }) });
    expect(calls).toBe(5); // daily cap reached
    await new Promise<void>(r => s2.close(() => r()));
  });

  it('limits how many requests one client can save', async () => {
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await post('/api/requests', { text: 'x' + i })).status);
    expect(codes.filter(c => c === 429).length).toBe(2);
  });

  it('answers a slow price page later instead of leaving the plans empty', async () => {
    const db = await createPgliteDb();
    await migrate(db);
    const slow = createPaychi({ db, config: configSchema.parse({ ...defaultConfig, gateway: { ...defaultConfig.gateway, cards: [{ id: 'mellat1', bank: { en: 'Mellat', fa: 'ملت' }, number: '6104337711112222', holder: 'Paychi', enabled: true, smsHints: [] }] } }), pageFetch: () => new Promise(r => setTimeout(() => r({ html: page, contentType: 'text/html' }), 300)) });
    const srv = createServer(createWebHandler(slow, { botUsername: 'b', staticDirs: [], plansTimeoutMs: 50 }));
    await new Promise<void>(r => srv.listen(0, r));
    const at = `http://127.0.0.1:${(srv.address() as any).port}`;
    const ask = (path: string, data: unknown) => fetch(at + path, { method: 'POST', body: JSON.stringify(data), headers: { 'content-type': 'application/json' } }).then(r => r.json());
    try {
      const first = await ask('/api/understand', { text: 'https://shop.example.com/pricing' });
      expect(first).toMatchObject({ kind: 'link', plans: [], pending: true });
      await new Promise(r => setTimeout(r, 400));
      const later = await ask('/api/plans', { url: first.url, words: [] });
      expect(later.plans.length).toBeGreaterThan(0);
      expect(later.pending).toBeUndefined();
    } finally { await new Promise<void>(r => srv.close(() => r())); }
  });
});

describe('payment gateway deposit intake', () => {
  let gwServer: Server, gwBase: string;
  beforeEach(async () => {
    gwServer = createServer(createWebHandler(paychi, { botUsername: 'paychi_test_bot', staticDirs: [], gatewayToken: 'sekret-token' }));
    await new Promise<void>(r => gwServer.listen(0, r));
    gwBase = `http://127.0.0.1:${(gwServer.address() as any).port}`;
  });
  afterEach(() => new Promise<void>(r => gwServer.close(() => r())));

  const send = (data: unknown, token?: string) => fetch(gwBase + '/api/gateway/deposits', {
    method: 'POST', body: JSON.stringify(data), headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

  it('is off without a token and refuses wrong tokens', async () => {
    expect((await post('/api/gateway/deposits', { text: 'واریز 1,000,000' })).status).toBe(404);
    expect((await send({ text: 'واریز 1,000,000' })).status).toBe(401);
    expect((await send({ text: 'واریز 1,000,000' }, 'wrong')).status).toBe(401);
  });

  it('stores a forwarded SMS once and leaves matching to the bot', async () => {
    const sms = 'بانک ملت\nواریز: 12,345,000\nمانده: 50,000,000';
    const first = await send({ text: sms, card: 'mellat1' }, 'sekret-token');
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({ duplicate: false, amountRead: true });
    const again = await send({ text: sms }, 'sekret-token');
    expect(await again.json()).toMatchObject({ duplicate: true });
    const { rows } = await paychi.db.query<{ status: string; amount_minor: number }>('SELECT status, amount_minor FROM bank_transactions');
    expect(rows).toEqual([{ status: 'new', amount_minor: 12_345_000 }]);
  });
});

describe('payment gateway on the web', () => {
  it('lets the holder of a request token choose a method, see the card and pay in demo mode', async () => {
    const config = configSchema.parse({ ...defaultConfig, gateway: { ...defaultConfig.gateway, demo: true, demoFor: 'everyone' } });
    const db = await createPgliteDb();
    await migrate(db);
    const p = createPaychi({ db, config, pageFetch: async () => null });
    await p.rates.set('USD', 'IRR', 1_000_000, 'test');
    const srv = createServer(createWebHandler(p, { botUsername: 'b', staticDirs: [] }));
    await new Promise<void>(r => srv.listen(0, r));
    const url = `http://127.0.0.1:${(srv.address() as any).port}`;
    try {
      const token = await p.web.create({ text: 'https://example.com/plan' });
      expect((await fetch(`${url}/api/requests/${token}/pay`)).status).toBe(409); // not in an order yet
      const user = await p.users.upsert({ platform: 'telegram', platformUserId: '5', displayName: 'C' });
      await p.users.syncStaff('telegram', ['6']);
      const op = (await p.users.findByPlatform('telegram', '6'))!;
      const order = await p.web.claim(token, user.id);
      await p.orders.setQuote(order.ref, op.id, { itemAmountMinor: 1000, itemCurrency: 'USD', feeMinor: 0 });

      const view = await (await fetch(`${url}/api/requests/${token}/pay`)).json();
      expect(view.demo).toBe(true);
      expect(view.methods.map((m: any) => m.id)).toEqual(expect.arrayContaining(['ipg_irr', 'card_irr']));

      const chosen = await (await fetch(`${url}/api/requests/${token}/pay`, { method: 'POST', body: JSON.stringify({ method: 'card_irr' }) })).json();
      expect(chosen).toMatchObject({ status: 'awaiting_payment', payment: { methodId: 'card_irr', card: { number: '0000000000000000' } } });

      const paid = await (await fetch(`${url}/api/requests/${token}/demo-pay`, { method: 'POST', body: '{}' })).json();
      expect(paid.status).toBe('paid');

      // Staff-only demo (the live bot's setting): the public site can't demo-pay.
      (config.gateway as any).demoFor = 'staff';
      const t2 = await p.web.create({ text: 'https://example.com/other' });
      const o2 = await p.web.claim(t2, user.id);
      await p.orders.setQuote(o2.ref, op.id, { itemAmountMinor: 1000, itemCurrency: 'USD', feeMinor: 0 });
      expect((await fetch(`${url}/api/requests/${t2}/demo-pay`, { method: 'POST', body: '{}' })).status).toBe(403);
    } finally {
      await new Promise<void>(r => srv.close(() => r()));
    }
  });
});
