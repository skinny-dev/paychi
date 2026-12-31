import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bot } from 'grammy';
type UserFromGetMe = Bot['botInfo'];
import type { Update } from 'grammy/types';
import { configSchema, createPaychi, defaultConfig, migrate, seedBrands, SecretBox, type Paychi } from '@paychi/core';
import { createPgliteDb } from '../../../packages/core/src/db/pglite.ts';
import { createBot } from '../src/bot.ts';
import { attachNotifications } from '../src/notify.ts';
import { dictionaries } from '../src/i18n.ts';
import { computeInvoice, maskSecret, parseInvoice } from '../src/invoice.ts';

const botInfo: UserFromGetMe = {
  id: 1, is_bot: true, first_name: 'Paychi', username: 'paychi_test_bot', can_join_groups: false,
  can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false,
  has_main_web_app: false,
} as UserFromGetMe;

type Call = { method: string; payload: any };

type PageFetch = (url: string) => Promise<{ html: string; contentType: string } | null>;
const jsonLdPage: PageFetch = async () => ({ html: '<script type="application/ld+json">{"@type":"Offer","price":"25.00","priceCurrency":"USD"}</script>', contentType: 'text/html' });

async function harness(pageFetch: PageFetch = jsonLdPage) {
  const db = await createPgliteDb();
  await migrate(db);
  await seedBrands(db); // as main.ts does
  const paychi: Paychi = createPaychi({ db, pageFetch, config: configSchema.parse({ ...defaultConfig, paymentMethods: defaultConfig.paymentMethods.map(m => ({ ...m, enabled: true })), gateway: { ...defaultConfig.gateway, cards: [{ id: 'mellat1', bank: { en: 'Mellat', fa: 'ملت' }, number: '6104337711112222', holder: 'Paychi', enabled: true, smsHints: [] }] } }), encryptionKey: SecretBox.generateKey() });
  await paychi.users.syncStaff('telegram', ['900']);
  await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
  const bot = createBot('test-token', paychi, { botInfo });
  const calls: Call[] = [];
  let msgId = 1000;
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload });
    const result = method.startsWith('send') || method === 'editMessageText'
      ? { message_id: ++msgId, date: 0, chat: { id: (payload as any).chat_id, type: 'private' } }
      : true;
    return { ok: true, result } as any;
  });
  attachNotifications(paychi, bot.api, {});
  await bot.init();

  let updateId = 1;
  let messageId = 1;
  const from = (id: number) => ({ id, is_bot: false, first_name: 'User' + id, language_code: 'en' });
  const text = (userId: number, body: string) => bot.handleUpdate({
    update_id: updateId++,
    message: {
      message_id: messageId++, date: 0, chat: { id: userId, type: 'private', first_name: 'x' }, from: from(userId), text: body,
      ...(body.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: body.split(' ')[0]!.length }] } : {}),
    },
  } as Update);
  const press = (userId: number, data: string) => bot.handleUpdate({
    update_id: updateId++,
    callback_query: {
      id: String(updateId), chat_instance: 'x', from: from(userId), data,
      message: { message_id: 1, date: 0, chat: { id: userId, type: 'private', first_name: 'x' }, text: 'old' },
    },
  } as Update);
  const contact = (userId: number, phone: string, ownerId = userId) => bot.handleUpdate({
    update_id: updateId++,
    message: { message_id: messageId++, date: 0, chat: { id: userId, type: 'private', first_name: 'x' }, from: from(userId), contact: { phone_number: phone, first_name: 'x', user_id: ownerId } },
  } as Update);
  const lastText = () => [...calls].reverse().find(c => c.payload?.text)?.payload.text as string;
  return { paychi, bot, calls, text, press, contact, lastText };
}

describe('i18n', () => {
  it('has every key in both languages', () => {
    expect(Object.keys(dictionaries.fa).sort()).toEqual(Object.keys(dictionaries.en).sort());
  });
});

describe('telegram flow', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeEach(async () => { h = await harness(); });

  it('walks a customer from link to quote, payment and completion', async () => {
    const { paychi, calls, text, press, lastText } = h;
    await text(100, '/start');
    await press(100, 'lang:en');
    expect(lastText()).toContain('What would you like to do?');

    await press(100, 'req:new');
    await text(100, 'https://www.udemy.com/course/python/ yearly plan');
    expect(lastText()).toContain('Got it (1)');
    await press(100, 'req:next');
    await press(100, 'req:cur:USD');
    await text(100, '25');
    expect(lastText()).toContain('account login');
    await press(100, 'req:login:yes');
    calls.length = 0;
    await text(100, 'me@example.com / hunter2');
    expect(calls.some(c => c.method === 'deleteMessage')).toBe(true); // the user's secret message is removed
    expect(lastText()).toContain('25.00 USD');
    await press(100, 'req:submit');
    expect(calls.some(c => /Request <b>PC-\w{6}<\/b> submitted/.test(c.payload?.text ?? ''))).toBe(true);

    const customer = (await paychi.users.findByPlatform('telegram', '100'))!;
    const [order] = await paychi.orders.listForUser(customer.id);
    expect(order).toMatchObject({ status: 'submitted', itemAmountMinor: 2500, hasCredentials: true, merchantHost: 'udemy.com' });
    // The operator was told about it, with the price found on the page.
    await new Promise(r => setTimeout(r, 100));
    const alert = calls.find(c => c.method === 'sendMessage' && c.payload.chat_id === '900' && c.payload.text.includes(order!.ref));
    expect(alert?.payload.text).toContain('Detected price: 25.00 USD (jsonld, high)');
    // The customer was offered to share a phone number.
    expect(calls.some(c => c.payload?.reply_markup?.keyboard?.[0]?.[0]?.request_contact)).toBe(true);
    // Plaintext credentials are gone from the session store.
    const { rows } = await paychi.db.query<{ value: unknown }>('SELECT value FROM kv_sessions');
    expect(JSON.stringify(rows)).not.toContain('hunter2');

    // Operator quotes it from the bot.
    await press(900, `adm:quote:${order!.ref}`);
    await text(900, '25 USD fee 2\nIncludes VAT');
    expect(lastText()).toContain('Quote preview');
    expect(lastText()).toContain('2,700,000 Toman');
    calls.length = 0;
    await press(900, `adm:qok:${order!.ref}`);
    const quoteMsg = calls.find(c => c.method === 'sendMessage' && c.payload.chat_id === '100');
    expect(quoteMsg?.payload.text).toContain('27.00 USD');
    // Payment comes right after the price: the ways to pay are on the quote message itself.
    const payButtons = JSON.stringify(quoteMsg?.payload.reply_markup);
    expect(payButtons).toContain(`ord:pm:${order!.ref}:card_irr`);

    // Customer pays.
    await press(100, `ord:pay:${order!.ref}`);
    await press(100, `ord:pm:${order!.ref}:card_irr`);
    // 27,000,000 IRR plus the gateway's unique tail, on the configured card.
    expect(lastText()).toMatch(/2,70\d,\d00 Toman \(27,0\d\d,000 IRR\)/);
    expect(lastText()).toContain('6104-3377-1111-2222');
    await press(100, `ord:rcpt:${order!.ref}`);
    await text(100, 'tracking 123456');
    expect(lastText()).toContain('received your receipt');

    // Operator verifies, peeks at the login, completes.
    await press(900, `adm:paid:${order!.ref}`);
    calls.length = 0;
    await press(900, `adm:cred:${order!.ref}`);
    expect(calls.find(c => c.method === 'sendMessage')?.payload.text).toContain('hunter2');
    await press(900, `adm:done:${order!.ref}`);
    calls.length = 0;
    await text(900, 'Subscription activated until 2027-12-11');
    expect(calls.some(c => c.payload.chat_id === '100' && c.payload.text?.includes('is complete'))).toBe(true);

    const done = await paychi.orders.get(order!.ref);
    expect(done.status).toBe('completed');
    expect(done.promotedProductId).toBeTruthy();
  });

  it('relays messages between operator and customer and saves the phone', async () => {
    const { paychi, calls, text, press, contact } = h;
    await text(100, '/start');
    const customer = (await paychi.users.findByPlatform('telegram', '100'))!;
    const order = await paychi.orders.createCustom(customer.id, { details: 'https://shop.example/x' });
    await new Promise(r => setTimeout(r, 50));

    await contact(100, '+98 912 000 0000', 555); // someone else's card: ignored
    expect((await paychi.users.get(customer.id)).phone).toBeNull();
    await contact(100, '+98 912 000 0000');
    expect((await paychi.users.get(customer.id)).phone).toBe('+98 912 000 0000');

    calls.length = 0;
    await press(900, `adm:msg:${order.ref}`);
    await text(900, 'Is it the yearly plan?');
    expect(calls.find(c => c.payload.chat_id === '100')?.payload.text).toContain('Is it the yearly plan?');

    calls.length = 0;
    await press(100, `ord:msg:${order.ref}`);
    await text(100, 'Yes, yearly');
    expect(calls.find(c => c.payload.chat_id === '900')?.payload.text).toContain('Yes, yearly');

    calls.length = 0;
    await press(900, `adm:o:${order.ref}`);
    const view = calls.find(c => c.method === 'editMessageText')?.payload.text as string;
    expect(view).toContain('+98 912 000 0000');
    expect(view).toContain('Detected: 25.00 USD');
    expect(view).toContain('Yes, yearly');

    // One tap to quote at the detected price.
    calls.length = 0;
    await press(900, `adm:qdet:${order.ref}`);
    expect(calls.find(c => c.method === 'sendMessage')?.payload.text).toContain('Fee: 3.50 USD');
  });

  it('keeps customers out of admin actions and other people\'s orders', async () => {
    const { paychi, calls, text, press, lastText } = h;
    await text(100, '/start');
    const customer = (await paychi.users.findByPlatform('telegram', '100'))!;
    const order = await paychi.orders.createCustom(customer.id, { details: 'gift card' });
    await new Promise(r => setTimeout(r, 50)); // operator alert is sent in the background
    calls.length = 0;

    await press(200, `adm:o:${order.ref}`);
    expect(calls.map(c => c.method)).toEqual(['answerCallbackQuery']);
    await press(200, `ord:v:${order.ref}`);
    expect(lastText()).toBe('Order not found.');
    await text(200, '/admin');
    expect(lastText()).not.toContain('Admin');
  });

  it('builds the catalog from paid orders; admin pins one to the main menu', async () => {
    const { paychi, calls, text, press, lastText } = h;
    await text(100, '/start');
    await press(100, 'lang:fa');
    await press(100, 'cat:home');
    expect(lastText()).toContain('هنوز سرویسی ثبت نشده'); // empty until something is paid

    // An order for steampowered.com is paid and completed.
    const customer = (await paychi.users.findByPlatform('telegram', '100'))!;
    const operator = (await paychi.users.findByPlatform('telegram', '900'))!;
    const o = await paychi.orders.createCustom(customer.id, { details: 'https://store.steampowered.com/app/1' });
    await paychi.orders.setQuote(o.ref, operator.id, { itemAmountMinor: 1000, itemCurrency: 'USD' });
    await paychi.orders.choosePaymentMethod(o.ref, customer.id, 'card_irr');
    await paychi.orders.submitPayment(o.ref, customer.id, { platform: 'telegram', fileRef: 'r' });
    await paychi.orders.verifyPayment(o.ref, operator.id);
    const done = await paychi.orders.complete(o.ref, operator.id, 'done');
    const id = done.promotedProductId!;

    // Admin renames and pins it.
    await press(900, 'adm:prods');
    expect(lastText()).toContain('Products');
    await press(900, `adm:pr:${id}`);
    await text(900, 'Steam gift cards | گیفت کارت استیم');
    await press(900, `adm:pf:${id}`);
    expect(lastText()).toContain('pinned');

    // Customer sees it on the main menu and orders it.
    calls.length = 0;
    await press(100, 'm:home');
    const menu = calls.find(c => c.method === 'editMessageText')!.payload.reply_markup.inline_keyboard;
    expect(menu[0][0]).toMatchObject({ text: 'گیفت کارت استیم', callback_data: `cat:p:${id}` });
    await press(100, `cat:p:${id}`);
    await press(100, `cat:o:${id}:0`);
    await text(100, '50 USD, Turkey region');
    await press(100, 'req:login:no');
    await press(100, 'req:submit');
    const [order] = await paychi.orders.listForUser(customer.id);
    expect(order).toMatchObject({ kind: 'catalog', productId: id, details: '50 USD, Turkey region', title: 'Steam gift cards' });

    // Hidden products disappear for customers.
    await press(900, `adm:pa:${id}`);
    calls.length = 0;
    await press(100, 'm:home');
    const menu2 = calls.find(c => c.method === 'editMessageText')!.payload.reply_markup.inline_keyboard;
    expect(JSON.stringify(menu2)).not.toContain('استیم');
  });

  it('ignores group chats', async () => {
    const { bot, calls } = h;
    await bot.handleUpdate({
      update_id: 999,
      message: { message_id: 1, date: 0, chat: { id: -5, type: 'group', title: 'g' }, from: { id: 100, is_bot: false, first_name: 'a' }, text: 'hi' },
    } as Update);
    expect(calls).toHaveLength(0);
  });

  it('lists a site\'s plans with our fee included and quotes approved plans instantly', async () => {
    const pages: Record<string, string> = {
      'https://www.tunes.example/': '<a href="/premium">Premium</a>',
      'https://www.tunes.example/premium': '<h3>Individual</h3><p>$10.00 / month</p><h3>Duo</h3><p>$15.00 / month</p>',
    };
    const p = await harness(async url => pages[url] ? { html: pages[url]!, contentType: 'text/html' } : null);
    const order = async (userId: number) => {
      await p.text(userId, '/start');
      await p.press(userId, 'lang:en');
      await p.press(userId, 'req:new');
      await p.text(userId, 'https://www.tunes.example/');
      await p.press(userId, 'req:next');
    };
    await order(100);
    // 10 USD + 14% fee = 11.40 USD = 11,400,000 IRR = 1,140,000 Toman at the test rate, with the original price below.
    expect(p.lastText()).toContain('Plans on tunes.example');
    expect(p.lastText()).toMatch(/≈ <b>Individual · monthly<\/b>: <b>1,140,000 Toman<\/b>\n +<i>original price 10\.00 USD \+ fee 1\.40 USD<\/i>/);
    await p.press(100, 'req:plan:0');
    await p.press(100, 'req:login:no');
    expect(p.lastText()).toContain('Plan: Individual · monthly');
    expect(p.lastText()).toContain('Total with fee: 11.40 USD');
    await p.press(100, 'req:submit');
    const c1 = (await p.paychi.users.findByPlatform('telegram', '100'))!;
    const [first] = await p.paychi.orders.listForUser(c1.id);
    expect(first).toMatchObject({ status: 'submitted', planName: 'Individual · monthly', itemAmountMinor: 1000 });

    // The operator checks the site's plans and approves them.
    await p.press(900, `adm:plans:${first!.ref}`);
    expect(p.lastText()).toContain('≈ Duo · monthly: 15.00 USD');
    await p.press(900, `adm:plansok:${first!.ref}`);

    // The next customer sees exact prices and gets a quote straight away.
    await order(101);
    expect(p.lastText()).toContain('✅ <b>Duo · monthly</b>');
    await p.press(101, 'req:plan:1');
    await p.press(101, 'req:login:no');
    expect(JSON.stringify(p.calls.at(-1)?.payload?.reply_markup)).toContain('Submit and pay');
    await p.press(101, 'req:submit');
    const c2 = (await p.paychi.users.findByPlatform('telegram', '101'))!;
    const [second] = await p.paychi.orders.listForUser(c2.id);
    expect(second).toMatchObject({ status: 'quoted', planName: 'Duo · monthly', totalMinor: 1710 });
    expect(p.calls.some(c => c.payload?.text?.includes('ready to pay'))).toBe(true);
    expect(p.calls.some(c => c.payload?.text?.includes('ready to pay') && JSON.stringify(c.payload.reply_markup).includes(`ord:pm:${second!.ref}:`))).toBe(true);
  });

  it('lets staff teach, list and remove a plan price; the site stays out of the catalog', async () => {
    const p = await harness(async () => null);
    await p.text(100, '/start');
    await p.press(100, 'lang:en');

    // Customers can't use it.
    await p.text(100, '/plan chatgpt.com Plus monthly 20 USD');
    expect(await p.paychi.catalog.all()).toEqual([]);

    await p.text(900, '/plan chatgpt.com Plus 20');
    expect(p.lastText()).toContain('/plan spotify.com');
    await p.text(900, '/plan chatgpt.com Plus monthly 20 XYZ');
    expect(p.lastText()).toContain('Currency must be one of');
    expect(await p.paychi.catalog.all()).toEqual([]);

    await p.text(900, '/plan https://chatgpt.com/pricing Plus monthly 20 USD');
    expect(p.lastText()).toContain('✅ Plus · monthly: 20.00 USD');
    expect(await p.paychi.catalog.storefront()).toEqual([]);
    expect((await p.paychi.catalog.all())[0]).toMatchObject({ timesOrdered: 0 });

    // It also covers the site's other domain, and quotes straight away.
    const ask = async () => {
      await p.press(100, 'req:new');
      await p.text(100, 'https://openai.com/');
      await p.press(100, 'req:next');
    };
    await ask();
    expect(p.lastText()).toContain('✅ <b>Plus · monthly</b>');
    await p.press(100, 'req:plan:0');
    await p.press(100, 'req:login:no');
    await p.press(100, 'req:submit');
    const c = (await p.paychi.users.findByPlatform('telegram', '100'))!;
    expect((await p.paychi.orders.listForUser(c.id))[0]).toMatchObject({ status: 'quoted', totalMinor: 2280 });

    const [v] = await p.paychi.catalog.verifiedPlansForHost('chatgpt.com');
    await p.press(100, `adm:plrm:${v!.id}`);
    expect(await p.paychi.catalog.verifiedPlansForHost('chatgpt.com')).toHaveLength(1);
    await p.text(900, '/plans chatgpt.com');
    await p.press(900, `adm:plrm:${v!.id}`);
    expect(p.lastText()).toContain('None. Requests for this site go to an operator.');

    // With nothing known or found, the customer is told an operator will check.
    await ask();
    expect(p.lastText()).toContain('our team will check it for you');
    expect(p.lastText()).toContain('Send us the price and a note');
  });

  it('understands a site typed without https://', async () => {
    const p = await harness(async url => url === 'https://tunes.example.com' || url.startsWith('https://tunes.example.com/')
      ? { html: '<h3>Solo</h3><p>$10 / month</p><h3>Duo</h3><p>$15 / month</p>', contentType: 'text/html' } : null);
    await p.text(100, '/start');
    await p.press(100, 'lang:en');
    await p.text(100, 'tunes.example.com'); // sent outside any flow
    expect(p.lastText()).toContain('Got it (1)');
    await p.press(100, 'req:next');
    expect(p.lastText()).toContain('≈ <b>Duo · monthly</b>');
    await p.press(100, 'req:plan:1');
    await p.press(100, 'req:login:no');
    await p.press(100, 'req:submit');
    const c = (await p.paychi.users.findByPlatform('telegram', '100'))!;
    expect((await p.paychi.orders.listForUser(c.id))[0]).toMatchObject({ merchantHost: 'tunes.example.com', planName: 'Duo · monthly' });
  });

  it('shows a site offer next to the plan and sends it to an operator when picked', async () => {
    const p = await harness(async () => ({ html: '<h3>Starter</h3>$1 first month <p>Then $6 per month</p><h3>Pro</h3><p><s>$120</s> $99 / month</p>', contentType: 'text/html' }));
    await p.text(100, '/start');
    await p.press(100, 'lang:en');
    const operator = (await p.paychi.users.findByPlatform('telegram', '900'))!;
    // Even with an approved regular price, the offer itself is never quoted automatically.
    await p.paychi.pricing.approvePlans('tunes.example', operator.id, [{ name: 'Starter · monthly', amountMinor: 600, currency: 'USD', source: 'operator' }]);
    const pick = async () => {
      await p.text(100, 'https://tunes.example/');
      await p.press(100, 'req:next');
      await p.press(100, 'req:plan:0');
    };
    await p.text(100, 'https://tunes.example/');
    await p.press(100, 'req:next');
    expect(p.lastText()).toMatch(/✅ <b>Starter · monthly<\/b>: [^\n]*\n[^\n]*6\.00 USD[^\n]*\n +🎁 1\.00 USD for first month/);
    expect(p.lastText()).toContain('was 120.00 USD');
    await p.press(100, 'm:home');

    await pick();
    expect(p.lastText()).toContain('has an offer on the site');
    await p.press(100, 'req:offer:0');
    await p.press(100, 'req:login:no');
    await p.press(100, 'req:submit');
    const c = (await p.paychi.users.findByPlatform('telegram', '100'))!;
    const [offer] = await p.paychi.orders.listForUser(c.id);
    expect(offer).toMatchObject({ status: 'submitted', planName: null, itemAmountMinor: null });
    expect(offer!.details).toContain('Wants: Starter · monthly, with the offer: 1.00 USD for first month, then 6.00 USD');
    // Quoting the offer does not change the plan's remembered price.
    await p.paychi.orders.setQuote(offer!.ref, operator.id, { itemAmountMinor: 100, itemCurrency: 'USD' });
    expect((await p.paychi.catalog.verifiedPlansForHost('tunes.example')).map(v => v.amountMinor)).toEqual([600]);

    await pick();
    await p.press(100, 'req:full:0');
    await p.press(100, 'req:login:no');
    await p.press(100, 'req:submit');
    expect((await p.paychi.orders.listForUser(c.id))[0]).toMatchObject({ status: 'quoted', itemAmountMinor: 600, planName: 'Starter · monthly' });
  });

  it('takes the price and a note in one message when the engine finds nothing', async () => {
    const p = await harness(async () => null);
    await p.text(100, '/start');
    await p.press(100, 'lang:en');
    await p.press(100, 'req:new');
    await p.text(100, 'https://unknown-shop.example/membership');
    await p.press(100, 'req:next');
    expect(p.lastText()).toContain("couldn't get the price");
    await p.text(100, '20 USD, Pro yearly, account me@example.com');
    expect(p.lastText()).toContain('account login');
    await p.press(100, 'req:login:no');
    expect(p.lastText()).toContain('20.00 USD');
    await p.press(100, 'req:submit');
    const c = (await p.paychi.users.findByPlatform('telegram', '100'))!;
    const [o] = await p.paychi.orders.listForUser(c.id);
    expect(o).toMatchObject({ status: 'submitted', itemAmountMinor: 2000, itemCurrency: 'USD' });
    expect(o!.details).toContain('Pro yearly');
    expect(p.calls.some(c => c.payload?.text?.includes('please wait'))).toBe(true);
  });

  it('asks how much to add when the customer wants an account topped up, not a plan', async () => {
    let fetched = false;
    const p = await harness(async () => { fetched = true; return null; });
    await p.text(100, '/start');
    await p.press(100, 'lang:fa');
    await p.text(100, 'میخوام حساب aeza.net م رو شارژ کنی واسه خرید سرور');
    await p.press(100, 'req:next');
    expect(p.lastText()).toContain('شارژ حساب aeza.net');
    expect(fetched).toBe(false); // no plan lookup
    await p.press(100, 'req:top:25');
    await p.press(100, 'req:login:no');
    await p.press(100, 'req:submit');
    const c = (await p.paychi.users.findByPlatform('telegram', '100'))!;
    const [o] = await p.paychi.orders.listForUser(c.id);
    expect(o).toMatchObject({ itemAmountMinor: 2500, itemCurrency: 'USD' });
    expect(o!.planName ?? null).toBeNull();
    expect(o!.details).toContain('Account top-up (aeza.net)');

    // An amount in the first message skips the question.
    await p.text(101, '/start');
    await p.press(101, 'lang:en');
    await p.text(101, 'top up my hetzner.com balance 40 USD');
    await p.press(101, 'req:next');
    expect(p.lastText()).toContain('account login');
  });

  it('opens the plans of a service named in Persian, with the asked-for plan first', async () => {
    const p = await harness(async url => url.startsWith('https://claude.com/pricing')
      ? { html: '<h3>Pro</h3><p>$20 / month</p><h3>Max</h3><p>$100 / month</p>', contentType: 'text/html' } : null);
    await p.text(100, '/start');
    await p.press(100, 'lang:fa');
    await p.text(100, 'اشتراک کلاد مکس میخواستم');
    const text = p.lastText();
    expect(text).toContain('claude.ai');
    expect(text.indexOf('Max')).toBeLessThan(text.indexOf('Pro'));
    expect(text).toContain('👉');
    await p.press(100, 'req:plan:0');
    await p.press(100, 'req:login:no');
    await p.press(100, 'req:submit');
    const c = (await p.paychi.users.findByPlatform('telegram', '100'))!;
    const [o] = await p.paychi.orders.listForUser(c.id);
    expect(o).toMatchObject({ planName: 'Max · monthly', itemAmountMinor: 10000, merchantHost: 'claude.ai' });
  });
});

describe('requests from the website', () => {
  it('opens a website request as an order from the start link, once', async () => {
    const h = await harness();
    const toUser = (id: number) => [...h.calls].reverse().find(c => c.payload?.chat_id === id && /PC-|expired|منقضی/.test(String(c.payload?.text)))?.payload.text as string;
    const token = await h.paychi.web.create({ text: 'https://www.udemy.com/course/python/', note: 'yearly' });
    await h.text(100, `/start web_${token}`);
    expect(toUser(100)).toMatch(/Request <b>PC-\w+<\/b> submitted|درخواست <b>PC-\w+<\/b> ثبت شد/);
    const ref = toUser(100).match(/PC-\w+/)![0];
    // Operators were told about the new order.
    await vi.waitFor(() => expect(h.calls.some(c => String(c.payload?.chat_id) === '900' && String(c.payload.text).includes(ref))).toBe(true));
    // Same link again shows the same order; a stranger gets a polite refusal.
    h.calls.length = 0;
    await h.text(100, `/start web_${token}`);
    expect(toUser(100)).toContain(ref);
    await h.text(101, `/start web_${token}`);
    expect(toUser(101)).toMatch(/expired|منقضی/);
    // Order refs still work as before.
    h.calls.length = 0;
    await h.text(100, `/start ${ref}`);
    expect(toUser(100)).toContain(ref);
  });

  it('shows popular services as a 3-column grid and lists each one\'s plans with our fee', async () => {
    const { seedDemoData } = await import('../../../packages/core/src/db/demo-data.ts');
    const p = await harness();
    await seedDemoData(p.paychi);
    await p.text(100, '/start');
    await p.press(100, 'lang:en');
    p.calls.length = 0;
    await p.press(100, 'm:home');
    const menu = p.calls.find(c => c.method === 'editMessageText')!.payload.reply_markup.inline_keyboard as { text: string; callback_data?: string }[][];
    expect(menu.slice(0, 4).map(r => r.map(b => b.text))).toEqual([
      ['ChatGPT', 'Claude', 'ElevenLabs'], ['Spotify', 'SoundCloud', 'Higgsfield'], ['Steam', 'PlayStation', 'Xbox'], ['Telegram Premium', 'Discord Nitro', 'Netflix'],
    ]);
    expect(menu.flat().some(b => b.callback_data === 'cat:home')).toBe(false); // no separate "Popular services" button
    await p.press(100, menu[0]![1]!.callback_data!);
    // Claude Max 5x: 100 USD + 14% = 114 USD.
    expect(p.lastText()).toContain('≈ <b>Max 5x · monthly</b>: <b>11,400,000 Toman</b>');
    expect(p.lastText()).toContain('original price 100.00 USD + fee 14.00 USD');
    const kb = p.calls.filter(c => c.payload?.reply_markup?.inline_keyboard).at(-1)!.payload.reply_markup.inline_keyboard as { text: string; callback_data: string }[][];
    const max = kb.flat().find(b => b.text.startsWith('Max 5x'))!;
    await p.press(100, max.callback_data);
    expect(p.lastText()).toContain('Claude · Max 5x · monthly');
    await p.text(100, 'me@example.com');
    await p.press(100, 'req:login:no');
    await p.press(100, 'req:submit');
    const c = (await p.paychi.users.findByPlatform('telegram', '100'))!;
    const [o] = await p.paychi.orders.listForUser(c.id);
    // Demo prices are estimates, so an operator confirms before the customer pays.
    expect(o).toMatchObject({ status: 'submitted', itemAmountMinor: 10000, planName: 'Max 5x · monthly' });
  });
});

describe('Paychi Wallet in the bot', () => {
  it('tops up by card-to-card, pays an order from the wallet at the payment step, and cashes out', async () => {
    const h = await harness();
    const { paychi, calls, text, press, lastText } = h;
    await text(100, '/start');
    await press(100, 'lang:en');
    const user = (await paychi.users.findByPlatform('telegram', '100'))!;
    const operator = (await paychi.users.findByPlatform('telegram', '900'))!;

    // An order priced at 10 USD = 10,000,000 IRR (1,000,000 toman); the wallet is empty, so it offers a top-up.
    const o = await paychi.orders.createCustom(user.id, { details: 'https://example.com/x' });
    await paychi.orders.setQuote(o.ref, operator.id, { itemAmountMinor: 1000, itemCurrency: 'USD', feeMinor: 0 });
    calls.length = 0;
    await press(100, `ord:pay:${o.ref}`);
    const kb = () => JSON.stringify([...calls].reverse().find(c => c.payload?.reply_markup)?.payload.reply_markup);
    expect(kb()).toContain(`wl:for:${o.ref}`);

    await press(100, `wl:for:${o.ref}`);
    expect(kb()).toContain(`wl:amt:10000000:${o.ref}`);
    await press(100, `wl:amt:10000000:${o.ref}`);
    expect(lastText()).toContain('Top up 1,000,000 Toman');
    await press(100, `wl:m:card_irr:10000000:${o.ref}`);
    expect(lastText()).toContain('6104-3377-1111-2222');
    const open = (await paychi.wallet.openTopUp(user.id))!;

    // The bank SMS arrives: the wallet fills and the customer hears about it.
    await paychi.gateway.recordDeposit({ source: 'operator', amountMinor: open.payment.amountMinor, cardId: 'mellat1' });
    const { processDeposits } = await import('../src/handlers/gateway.ts');
    calls.length = 0;
    await processDeposits(paychi, h.bot.api, null);
    expect(calls.some(c => c.payload?.chat_id === '100' && String(c.payload.text).includes('added to your wallet'))).toBe(true);

    calls.length = 0;
    await press(100, `ord:pay:${o.ref}`);
    expect(kb()).toContain(`ord:pm:${o.ref}:wallet`);
    await press(100, `ord:pm:${o.ref}:wallet`);
    expect(lastText()).toContain('Paid from your wallet');
    expect((await paychi.orders.get(o.ref)).status).toBe('paid');

    // Cash out what's left (top-up slot leftover is too small), after another top-up.
    await paychi.wallet.startTopUp(user.id, { amountMinor: 10_000_000, methodId: 'card_irr' });
    const t2 = (await paychi.wallet.openTopUp(user.id))!;
    await paychi.gateway.recordDeposit({ source: 'operator', amountMinor: t2.payment.amountMinor, cardId: 'mellat1' });
    await processDeposits(paychi, h.bot.api, null);
    await press(100, 'wl:out');
    await text(100, '500,000');
    expect(lastText()).toContain('16-digit card');
    await text(100, '6037 9911 2233 4455');
    await text(100, 'Ali Rezaei');
    expect(lastText()).toContain('Cash out');
    calls.length = 0;
    await press(100, 'wl:outok');
    expect(calls.some(c => c.payload?.chat_id === '900' && String(c.payload.text).includes('Cash-out CO-'))).toBe(true);
    const [payout] = await paychi.wallet.payouts(user.id);
    expect(payout).toMatchObject({ status: 'pending', amountMinor: 5_000_000, destination: '6037991122334455' });

    await press(900, `wl:ps:${payout!.ref}`);
    calls.length = 0;
    await text(900, 'card:mellat1 TRK99');
    expect(calls.some(c => c.payload?.chat_id === '100' && String(c.payload.text).includes('sent'))).toBe(true);
    expect((await paychi.wallet.payout(payout!.ref)).status).toBe('sent');

    await text(100, '/wallet');
    expect(lastText()).toContain('Paychi Wallet');
  });
});

describe('invoice builder (/order)', () => {
  it('reads the one-line command by shape', () => {
    const inv = parseInvoice('$20 14% console.x.ai client@gmail.com s3cret!pass 1m x2 @ali_reza pay:card off:10% exp:30m please top up fast\nsecond line');
    expect(inv).toMatchObject({
      amountMinor: 2000, currency: 'USD', feePercent: 14, service: 'console.x.ai', email: 'client@gmail.com', password: 's3cret!pass',
      duration: { n: 1, unit: 'm' }, qty: 2, customerUsername: 'ali_reza', payMethod: 'card', discount: { percent: 10 }, validMinutes: 30,
      note: 'please top up fast\nsecond line',
    });
    expect(parseInvoice('20 eur ۱۰٪').amountMinor).toBe(2000);
    expect(parseInvoice('20 eur ۱۰٪')).toMatchObject({ currency: 'EUR', feePercent: 10 });
    expect(parseInvoice('usdt15.5 tg:12345678 en').customerId).toBe('12345678');
    const totals = computeInvoice(parseInvoice('$20 14%'), 14, 1_000_000);
    expect(totals).toMatchObject({ feeMinor: 280, totalMinor: 2280, tomanRials: 22_800_000, tomanRate: 100_000 });
    expect(maskSecret('s3cret!pass')).toBe('s•••••••••s');
  });

  it('creates a real quoted order, gives an invoice to forward, and the Pay link hands it to the customer', async () => {
    const { paychi, calls, text, press, lastText } = await harness();
    await text(900, '/order $20 14% console.x.ai client@gmail.com s3cret!pass 1m top up the API credits');
    const invoiceMsg = calls.find(c => c.method === 'sendMessage' && String(c.payload.text).includes('فاکتور پی‌چی'))!;
    expect(invoiceMsg).toBeTruthy();
    const body = String(invoiceMsg.payload.text);
    expect(body).toContain('console.x.ai');
    expect(body).toContain('client@gmail.com');
    expect(body).not.toContain('s3cret!pass'); // masked on the customer copy
    expect(body).toContain('۲۲٫۸۰ USD');
    const url: string = invoiceMsg.payload.reply_markup.inline_keyboard[0][0].url;
    expect(url).toMatch(/^https:\/\/t\.me\/paychi_test_bot\?start=inv_/);
    expect(calls.some(c => c.method === 'deleteMessage')).toBe(true); // command with the password removed

    const ref = body.match(/PC-\w+/)![0];
    const order = await paychi.orders.get(ref);
    expect(order).toMatchObject({ status: 'quoted', itemAmountMinor: 2000, feeMinor: 280, totalMinor: 2280, hasCredentials: true });
    expect(await paychi.orders.revealCredentials(ref, (await paychi.users.findByPlatform('telegram', '900'))!.id)).toContain('s3cret!pass');

    // A customer opens the Pay button: the order becomes theirs and they can pay.
    await text(100, '/start');
    await press(100, 'lang:en');
    await text(100, `/start inv_${url.split('inv_')[1]}`);
    expect(lastText()).toContain(ref);
    const customer = (await paychi.users.findByPlatform('telegram', '100'))!;
    expect((await paychi.orders.get(ref)).userId).toBe(customer.id);
    // Nobody else can take it afterwards.
    await text(101, `/start inv_${url.split('inv_')[1]}`);
    expect(lastText()).toMatch(/no longer valid|معتبر نیست/);
    expect((await paychi.orders.get(ref)).userId).toBe(customer.id);
  });

  it('quotes a named customer straight away and keeps /order PC-… for opening orders', async () => {
    const { paychi, calls, text } = await harness();
    await text(100, '/start');
    await paychi.users.upsert({ platform: 'telegram', platformUserId: '100', username: 'ali_reza' });
    calls.length = 0;
    await text(900, '/order 10usd @ali_reza');
    expect(calls.some(c => c.payload?.chat_id === '100' && /PC-\w+/.test(String(c.payload.text)))).toBe(true);
    // In the customer's language (English here).
    const ref = String(calls.find(c => c.payload?.chat_id === 900 && String(c.payload?.text).includes('Paychi invoice'))!.payload.text).match(/PC-\w+/)![0];
    expect((await paychi.orders.get(ref)).totalMinor).toBe(1140); // standard 14% fee

    calls.length = 0;
    await text(900, `/order ${ref}`);
    expect(calls.some(c => String(c.payload?.text).includes('Customer:'))).toBe(true);
    // Customers can't use it.
    calls.length = 0;
    await text(100, '/order $5');
    expect(calls.some(c => /فاکتور پی‌چی|Paychi invoice/.test(String(c.payload?.text)))).toBe(false);
  });
});

describe('finance (/finance, /buy)', () => {
  const button = (calls: Call[], label: string) => {
    for (const c of [...calls].reverse()) for (const row of c.payload?.reply_markup?.inline_keyboard ?? []) for (const b of row) if (String(b.text).includes(label)) return b.callback_data as string;
    throw new Error('no button ' + label);
  };

  it('defines partners, records several purchases, corrects one and exports', async () => {
    const { paychi, calls, text, press, lastText } = await harness();
    await text(900, '/buy $20 Test');
    expect(lastText()).toContain('شریک');
    await press(900, 'fin:sp');
    await text(900, 'شریک یک 60\nشریک دو 40');
    expect(lastText()).toContain('شریک یک: ۶۰٪');

    await text(900, '/buy $20 ChatGPT\nنرخ: 100000\nدریافتی: 2280000\n\n10usd Claude <b>\nنرخ: ~100000\nسود: 14%');
    expect(await paychi.finance.list()).toHaveLength(0); // nothing is saved before the OK
    const ok = button(calls, 'ثبت ۲ خرید');
    await press(900, ok);
    await press(900, ok); // a second tap saves nothing more
    const list = await paychi.finance.list();
    expect(list).toHaveLength(2);
    expect((await paychi.finance.summary()).partners.map(p => p.rials)).toEqual([1_680_000, 1_120_000]);

    const guess = list.find(e => e.status === 'needs_rate')!;
    await press(900, `fin:e:${guess.id}`);
    await press(900, button(calls, 'اصلاح'));
    await text(900, 'نرخ:110000 دریافتی:1254000');
    await press(900, button(calls, '✅ ثبت'));
    expect(await paychi.finance.get(guess.id)).toMatchObject({ status: 'complete', profitRials: 1_540_000, note: null });

    await press(900, 'fin:h:all');
    expect(lastText()).toContain('سود خالص');
    await press(900, 'fin:csv:all');
    expect(calls.some(c => c.method === 'sendDocument')).toBe(true);
  });

  it('offers the purchase, filled in, right after an order is completed', async () => {
    const { paychi, calls, text, press } = await harness();
    const op = (await paychi.users.findByPlatform('telegram', '900'))!;
    await paychi.finance.setPartners(op.id, [{ name: 'A', percent: 100 }]);
    await text(100, '/start');
    const c = (await paychi.users.findByPlatform('telegram', '100'))!;
    const o = await paychi.orders.createCustom(c.id, { details: 'https://shop.example.com' });
    await paychi.orders.setQuote(o.ref, op.id, { itemAmountMinor: 2000, itemCurrency: 'USD' });
    await paychi.orders.choosePaymentMethod(o.ref, c.id, 'card_irr');
    await paychi.orders.submitPayment(o.ref, c.id, { platform: 'telegram', fileRef: 'r' });
    await paychi.orders.verifyPayment(o.ref, op.id);
    await press(900, `adm:done:${o.ref}`);
    await text(900, 'here you go');
    await press(900, button(calls, '✅ ثبت'));
    expect(await paychi.finance.forOrder(o.ref)).toMatchObject({ costRials: 20_000_000, status: 'complete' });
  });

  it('is closed to customers', async () => {
    const { paychi, calls, text, press } = await harness();
    await text(100, '/finance');
    await text(100, '/buy $20 x');
    await press(100, 'fin:h:all');
    expect(calls.some(c => /سود/.test(String(c.payload?.text)))).toBe(false);
    expect(await paychi.finance.list()).toHaveLength(0);
  });
});
