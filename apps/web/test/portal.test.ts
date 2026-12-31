import { createServer, request, type Server } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configSchema, createPaychi, defaultConfig, LogSender, migrate, SecretBox, seedBrands, type Paychi, type User } from '@paychi/core';
import { createPgliteDb } from '../../../packages/core/src/db/pglite.ts';
import { createWebHandler } from '../src/api.ts';

let server: Server, base: string, paychi: Paychi, sms: LogSender, operator: User;
const googleCalls: string[] = [];
beforeEach(async () => {
  const db = await createPgliteDb();
  await migrate(db);
  const config = configSchema.parse({
    ...defaultConfig,
    gateway: { ...defaultConfig.gateway, cards: [{ id: 'mellat1', bank: { en: 'Mellat', fa: 'ملت' }, number: '6104337711112222', holder: 'Paychi', enabled: true, smsHints: [] }] },
  });
  paychi = createPaychi({ db, config, encryptionKey: SecretBox.generateKey(), pageFetch: async () => null });
  await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
  await paychi.users.syncStaff('telegram', ['900']);
  operator = (await paychi.users.findByPlatform('telegram', '900'))!;
  sms = new LogSender('phone');
  paychi.portal.setCodeSender('phone', sms);
  const dir = mkdtempSync(join(tmpdir(), 'web-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>hero</title>');
  writeFileSync(join(dir, 'my.html'), '<!doctype html><title>portal</title>');
  const fakeGoogle = (async (url: string) => {
    googleCalls.push(String(url));
    if (String(url).includes('/token')) return new Response(JSON.stringify({ access_token: 'at' }));
    return new Response(JSON.stringify({ sub: 'g-42', email: 'g@example.com', email_verified: true, name: 'Gee' }));
  }) as typeof fetch;
  server = createServer(createWebHandler(paychi, {
    botUsername: 'paychi_test_bot', staticDirs: [dir],
    portal: { host: 'my.paychi.test', url: 'https://my.paychi.test/', google: { clientId: 'cid', clientSecret: 'cs', fetch: fakeGoogle } },
  }));
  await new Promise<void>(r => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterEach(() => new Promise<void>(r => server.close(() => r())));

/** A tiny browser: keeps the session cookie and sends the portal's CSRF header. */
function browser() {
  const jar = new Map<string, string>();
  const go = async (path: string, data?: unknown, headers: Record<string, string> = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(base + path, {
      method: data === undefined ? 'GET' : 'POST', redirect: 'manual',
      headers: { 'content-type': 'application/json', 'x-paychi': '1', ...(cookie ? { cookie } : {}), ...headers },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    for (const c of r.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv!.indexOf('=');
      const [k, v] = [kv!.slice(0, i), kv!.slice(i + 1)];
      if (v) jar.set(k, v); else jar.delete(k);
    }
    return r;
  };
  return { go, json: async (path: string, data?: unknown) => (await go(path, data)).json(), jar };
}

async function signIn(b: ReturnType<typeof browser>, phone = '09123456789') {
  quiet(async () => expect((await b.go('/api/my/login/code', { channel: 'phone', address: phone })).status).toBe(201));
  await new Promise(r => setTimeout(r, 10));
  const r = await b.json('/api/my/login/verify', { channel: 'phone', address: phone, code: sms.sent.at(-1)!.code });
  return r;
}
const quiet = (fn: () => Promise<void>) => { const w = console.warn; console.warn = () => {}; return fn().finally(() => { console.warn = w; }); };

describe('client portal', () => {
  it('serves the portal page at /my and at / on its own host', async () => {
    expect(await (await fetch(base + '/my')).text()).toContain('portal');
    expect(await (await fetch(base + '/')).text()).toContain('hero');
    const r = await new Promise<{ body: string; headers: Record<string, unknown> }>((ok, bad) => {
      request(base + '/', { headers: { host: 'my.paychi.test' } }, res => {
        let body = ''; res.on('data', c => (body += c)); res.on('end', () => ok({ body, headers: res.headers }));
      }).on('error', bad).end();
    });
    expect(r.body).toContain('portal');
    expect(r.headers['x-frame-options']).toBe('DENY');
    const cfg = await (await fetch(base + '/api/my/config')).json();
    expect(cfg).toMatchObject({ bot: 'paychi_test_bot', codes: ['phone'], google: true, credentials: true });
  });

  it('needs a login and the CSRF header', async () => {
    expect((await fetch(base + '/api/my/orders')).status).toBe(401);
    expect((await fetch(base + '/api/my/login', { method: 'POST' })).status).toBe(403);
  });

  it('signs up with a phone code, claims a front-page request and pays it by card', async () => {
    const b = browser();
    await seedBrands(paychi.db);
    const req = await (await fetch(base + '/api/requests', { method: 'POST', body: JSON.stringify({ text: 'Claude Pro', link: 'https://claude.ai', amountMinor: 2000, currency: 'USD' }) })).json();
    expect(req.portalUrl).toBe(`https://my.paychi.test/?request=${req.token}`);

    await quiet(async () => {
      expect((await b.go('/api/my/login/code', { channel: 'phone', address: '0912 345 6789' })).status).toBe(201);
      expect((await b.go('/api/my/login/code', { channel: 'phone', address: '09123456789' })).status).toBe(429);
    });
    expect((await b.go('/api/my/login/verify', { channel: 'phone', address: '09123456789', code: '00000' })).status).toBe(400);
    const v = await b.json('/api/my/login/verify', { channel: 'phone', address: '09123456789', code: sms.sent.at(-1)!.code });
    expect(v).toMatchObject({ created: true, me: { name: null, phone: '+••••••••6789' } });
    expect((await b.json('/api/my/me', { name: 'Sara' })).me.name).toBe('Sara');

    const { ref } = await b.json('/api/my/requests/claim', { token: req.token });
    expect(ref).toMatch(/^PC-/);
    let d = await b.json(`/api/my/orders/${ref}`);
    expect(d.order).toMatchObject({ ref, status: 'submitted', item: null });
    expect(d.order.brand).toMatchObject({ slug: 'claude', icon: '/brands/claude.png' }); // the icon beside the title

    await paychi.orders.setQuote(ref, operator.id, { itemAmountMinor: 2000, itemCurrency: 'USD' });
    d = await b.json(`/api/my/orders/${ref}`);
    expect(d.order).toMatchObject({ status: 'quoted', totalMinor: 2280 });
    expect(d.options.find((o: any) => o.available)).toMatchObject({ id: 'card_irr', type: 'card_to_card' });
    expect(d.options.some((o: any) => !o.available)).toBe(true); // coming soon methods are listed

    d = await b.json(`/api/my/orders/${ref}/pay`, { method: 'card_irr' });
    expect(d.order.status).toBe('awaiting_payment');
    expect(d.payment).toMatchObject({ exact: true, card: { number: '6104337711112222', holder: 'Paychi' } });
    expect(d.payment.amountMinor).toBeGreaterThan(22_800_000); // base amount + the unique slot

    const list = await b.json('/api/my/orders?filter=open');
    expect(list.orders.map((o: any) => o.ref)).toEqual([ref]);
    expect(list.orders[0].brand.slug).toBe('claude');
    expect((await b.json('/api/my/me')).counts).toEqual({ open: 1, all: 1 });
  });

  it('keeps login details write-only and orders private', async () => {
    const a = browser(), other = browser();
    await signIn(a, '09121111111');
    await signIn(other, '09122222222');
    const me = (await paychi.portal.userByPhone('989121111111'))!;
    const o = await paychi.orders.createCustom(me.id, { details: 'https://netflix.com' });

    const d = await a.json(`/api/my/orders/${o.ref}/credentials`, { text: 'user@x.com / hunter2' });
    expect(d.order.hasCredentials).toBe(true);
    expect(JSON.stringify(d)).not.toContain('hunter2');
    expect(JSON.stringify(await a.json(`/api/my/orders/${o.ref}`))).not.toContain('hunter2');
    expect(await paychi.orders.revealCredentials(o.ref, operator.id)).toBe('user@x.com / hunter2');
    // Not over plain http from another machine: only https behind the proxy (or this machine, as in this test).
    // A request from another machine (here: from 127.0.0.2) over plain http.
    const fromElsewhere = (path: string, method = 'GET', data?: unknown) => new Promise<{ status: number; body: string }>((ok, bad) => {
      const cookie = [...a.jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const rq = request(base + path, { method, localAddress: '127.0.0.2', headers: { 'x-paychi': '1', cookie, 'content-type': 'application/json' } }, res => {
        let body = ''; res.on('data', c => (body += c)); res.on('end', () => ok({ status: res.statusCode!, body }));
      });
      rq.on('error', bad); rq.end(data === undefined ? undefined : JSON.stringify(data));
    });
    expect(JSON.parse((await fromElsewhere('/api/my/config')).body).credentials).toBe(false);
    expect((await fromElsewhere(`/api/my/orders/${o.ref}/credentials`, 'POST', { text: 'x' })).status).toBe(403);

    expect((await other.go(`/api/my/orders/${o.ref}`)).status).toBe(404);
    expect((await other.go(`/api/my/orders/${o.ref}/cancel`, {})).status).toBe(404);
    expect((await other.go(`/api/my/orders/${o.ref}/messages`, { text: 'hi' })).status).toBe(404);
  });

  it('messages and cancels, and hands both to the bot', async () => {
    const b = browser();
    await signIn(b);
    const u = (await paychi.portal.userByPhone('989123456789'))!;
    const o = await paychi.orders.createCustom(u.id, { details: 'https://spotify.com' });
    await paychi.outbox.take();
    let d = await b.json(`/api/my/orders/${o.ref}/messages`, { text: 'Family plan please' });
    expect(d.messages).toMatchObject([{ from: 'customer', text: 'Family plan please' }]);
    await paychi.orders.operatorMessage(o.ref, operator.id, 'Sure');
    d = await b.json(`/api/my/orders/${o.ref}`);
    expect(d.messages.map((m: any) => m.from)).toEqual(['customer', 'operator']);
    d = await b.json(`/api/my/orders/${o.ref}/cancel`, {});
    expect(d.order).toMatchObject({ status: 'cancelled', canCancel: false });
    // (In production the web process forwards order events with forwardOrderEventsToBot; here only the message is queued.)
    expect((await paychi.outbox.take()).map(i => i.kind)).toEqual(['customer_message']);
  });

  it('logs in with Telegram through the bot and with Google', async () => {
    const b = browser();
    const start = await b.json('/api/my/login', {});
    expect(start.telegramUrl).toMatch(/^https:\/\/t\.me\/paychi_test_bot\?start=login_/);
    expect(await b.json('/api/my/login/poll', { pollSecret: start.pollSecret })).toEqual({ status: 'pending' });
    const tg = await paychi.users.upsert({ platform: 'telegram', platformUserId: '555', displayName: 'Tg User' });
    await paychi.portal.answerLogin(start.telegramUrl.split('login_')[1], tg.id, true);
    expect(await b.json('/api/my/login/poll', { pollSecret: start.pollSecret })).toMatchObject({ status: 'approved', me: { name: 'Tg User' } });
    expect((await b.json('/api/my/me')).me.name).toBe('Tg User');
    await b.go('/api/my/logout', {});
    expect((await b.go('/api/my/me')).status).toBe(401);

    const g = browser();
    const r = await g.go('/api/my/google/start?request=abcdefghijklmnopqrstuv');
    expect(r.status).toBe(302);
    const auth = new URL(r.headers.get('location')!);
    expect(auth.searchParams.get('redirect_uri')).toBe('https://my.paychi.test/api/my/google/callback');
    const bad = await g.go('/api/my/google/callback?code=c&state=wrong');
    expect(bad.headers.get('location')).toBe('https://my.paychi.test/?request=abcdefghijklmnopqrstuv#error=google');
    await g.go('/api/my/google/start');
    const st = g.jar.get('paychi_gstate')!.split('.')[0]!;
    const ok = await g.go(`/api/my/google/callback?code=c&state=${st}`);
    expect(ok.headers.get('location')).toBe('https://my.paychi.test/#/');
    expect((await g.json('/api/my/me')).me).toMatchObject({ name: 'Gee', email: 'g@example.com' });
  });
});

describe('Paychi Wallet in the portal', () => {
  it('tops up by card-to-card, pays an order from the wallet and asks for a cash-out', async () => {
    const b = browser();
    await quiet(async () => expect((await b.go('/api/my/login/code', { channel: 'phone', address: '09121112222' })).status).toBe(201));
    const me = await b.json('/api/my/login/verify', { channel: 'phone', address: '09121112222', code: sms.sent.at(-1)!.code });
    const userId = (await paychi.portal.userForSession(b.jar.get('paychi_session')!))!.id;
    let w = await b.json('/api/my/wallet');
    expect(w).toMatchObject({ enabled: true, balances: [{ currency: 'IRR', balanceMinor: 0 }], topUp: null });
    expect(w.methods.find((m: any) => m.id === 'card_irr')).toMatchObject({ available: true, demoOnly: false });
    expect((await b.go('/api/my/wallet/topup', { amountMinor: 100, method: 'card_irr' })).status).toBe(400);

    w = await b.json('/api/my/wallet/topup', { amountMinor: 20_000_000, method: 'card_irr' });
    expect(w.topUp).toMatchObject({ status: 'pending', card: { number: '6104337711112222' } });
    expect((await b.go(`/api/my/wallet/topup/${w.topUp.ref}/demo-pay`, {})).status).toBe(403);
    await paychi.gateway.recordDeposit({ source: 'operator', amountMinor: w.topUp.amountMinor, cardId: 'mellat1' });
    await paychi.gateway.processNew();
    const paidIn = w.topUp.amountMinor;
    w = await b.json('/api/my/wallet');
    expect(w.topUp).toBeNull();
    expect(w.balances[0].balanceMinor).toBe(paidIn);
    expect(w.txns[0]).toMatchObject({ kind: 'topup', amountMinor: paidIn });

    const o = await paychi.orders.createCustom(userId, { details: 'https://example.com/a' });
    await paychi.orders.setQuote(o.ref, operator.id, { itemAmountMinor: 1000, itemCurrency: 'USD', feeMinor: 0 });
    const d = await b.json(`/api/my/orders/${o.ref}`);
    expect(d.wallet).toMatchObject({ id: 'wallet', enough: true, amountMinor: 10_000_000 });
    const paid = await b.json(`/api/my/orders/${o.ref}/pay`, { method: 'wallet' });
    expect(paid.order).toMatchObject({ status: 'paid', pay: { method: { id: 'wallet' } } });

    const r = await b.go('/api/my/wallet/payout', { amountMinor: 5_000_000, destination: '6037 9911 2233 4455', holder: 'Ali' });
    expect(r.status).toBe(201);
    w = await r.json();
    expect(w.payouts[0]).toMatchObject({ status: 'pending', destination: '6037 •••• 4455' });
    expect(w.balances[0]).toMatchObject({ balanceMinor: paidIn - 15_000_000, heldMinor: 5_000_000 });
    w = await b.json(`/api/my/wallet/payout/${w.payouts[0].ref}/cancel`, {});
    expect(w.balances[0]).toMatchObject({ balanceMinor: paidIn - 10_000_000, heldMinor: 0 });
    expect(me).toBeTruthy();
  });

  it('never lets a request link spend the wallet', async () => {
    const b = browser();
    await quiet(async () => expect((await b.go('/api/my/login/code', { channel: 'phone', address: '09123334444' })).status).toBe(201));
    await b.json('/api/my/login/verify', { channel: 'phone', address: '09123334444', code: sms.sent.at(-1)!.code });
    const userId = (await paychi.portal.userForSession(b.jar.get('paychi_session')!))!.id;
    const { token } = await (await fetch(base + '/api/requests', { method: 'POST', body: JSON.stringify({ text: 'Claude Pro', link: 'https://claude.ai', amountMinor: 2000, currency: 'USD' }) })).json();
    const { ref } = await b.json('/api/my/requests/claim', { token });
    await paychi.orders.setQuote(ref, operator.id, { itemAmountMinor: 1000, itemCurrency: 'USD', feeMinor: 0 });
    await paychi.wallet.refund(userId, { amountMinor: 50_000_000, product: 'paychi', idemKey: 'test-credit', actor: 'test' });
    const pay = await fetch(base + `/api/requests/${token}/pay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method: 'wallet' }) });
    expect(pay.status).toBe(401);
    expect((await paychi.orders.get(ref)).status).toBe('quoted');
    expect((await paychi.wallet.balance(userId)).balanceMinor).toBe(50_000_000);
  });
});
