import { describe, expect, it } from 'vitest';
import { defaultConfig, withEnv } from '../src/config.ts';
import { ZarinpalProvider } from '../src/gateway/zarinpal.ts';
import { setup } from './helpers.ts';

const MERCHANT = '00000000-0000-0000-0000-000000000000';

/** A stand-in for Zarinpal's v4 API: request gives an authority, verify says 100 once, then 101. */
function fakeZarinpal(opts: { failRequest?: boolean; declineVerify?: boolean } = {}) {
  const calls: { path: string; body: any }[] = [];
  const verified = new Set<string>();
  let n = 0;
  const fetchImpl = (async (input: string, init: { body: string }) => {
    const path = new URL(input).pathname;
    const body = JSON.parse(init.body);
    calls.push({ path, body });
    const reply = (data: unknown, status = 200) => ({ status, json: async () => data });
    if (path.endsWith('/request.json')) {
      if (opts.failRequest) return reply({ data: [], errors: { code: -9, message: 'The input params invalid' } }, 422);
      return reply({ data: { code: 100, message: 'Success', authority: `A0000000000000000000000000000${String(++n).padStart(6, '0')}` }, errors: [] });
    }
    if (path.endsWith('/verify.json')) {
      if (opts.declineVerify) return reply({ data: [], errors: { code: -51, message: 'Session is not valid' } }, 422);
      const again = verified.has(body.authority);
      verified.add(body.authority);
      return reply({ data: { code: again ? 101 : 100, ref_id: 201, card_pan: '502229******5995', fee: 0 }, errors: [] });
    }
    return reply({}, 404);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const ipgConfig = { gateway: { ...defaultConfig.gateway, ipg: { provider: 'zarinpal', merchantId: MERCHANT, sandbox: true, publicUrl: 'https://paychi.example', windowMinutes: 30 } } } as never;

async function ipgSetup(fake = fakeZarinpal()) {
  const s = await setup(ipgConfig, { onlineProvider: new ZarinpalProvider({ merchantId: MERCHANT, sandbox: true, fetch: fake.fetchImpl }) });
  return { ...s, fake };
}

async function onlineOrder(s: Awaited<ReturnType<typeof setup>>) {
  const { paychi, customer, operator } = s;
  await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
  const o = await paychi.orders.createCustom(customer.id, { details: 'https://example.com/plan' });
  await paychi.orders.setQuote(o.ref, operator.id, { itemAmountMinor: 1000, itemCurrency: 'USD', feeMinor: 0 });
  return paychi.orders.choosePaymentMethod(o.ref, customer.id, 'ipg_irr');
}

describe('online payment (Zarinpal)', () => {
  it('is offered only once a merchant id and public URL are set', () => {
    const off = withEnv(defaultConfig, {});
    expect(off.paymentMethods.find(m => m.id === 'ipg_irr')).toMatchObject({ enabled: false, comingSoon: true });
    const on = withEnv(defaultConfig, { PAYCHI_ZARINPAL_MERCHANT: MERCHANT, PAYCHI_PUBLIC_URL: 'https://paychi.example/', PAYCHI_ZARINPAL_SANDBOX: '1' });
    expect(on.paymentMethods.find(m => m.id === 'ipg_irr')).toMatchObject({ enabled: true, comingSoon: false });
    expect(on.gateway.ipg).toMatchObject({ merchantId: MERCHANT, publicUrl: 'https://paychi.example', sandbox: true });
    // Merchant id without a public URL: the bank would have nowhere to send customers back.
    expect(withEnv(defaultConfig, { PAYCHI_ZARINPAL_MERCHANT: MERCHANT }).paymentMethods.find(m => m.id === 'ipg_irr')!.enabled).toBe(false);
  });

  it('hides online payment when no provider is connected', async () => {
    const { paychi, customer, operator } = await setup();
    await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
    const o = await paychi.orders.createCustom(customer.id, { details: 'https://example.com/plan' });
    await paychi.orders.setQuote(o.ref, operator.id, { itemAmountMinor: 1000, itemCurrency: 'USD', feeMinor: 0 });
    const ipg = (await paychi.orders.paymentOptions(o.ref, customer.id)).find(m => m.method.id === 'ipg_irr');
    expect(ipg).toMatchObject({ available: false, reason: 'no_provider' });
  });

  it('sends the customer to the bank page, verifies on return and marks the order paid', async () => {
    const s = await ipgSetup();
    const { paychi, customer, fake } = s;
    const o = await onlineOrder(s);
    expect(o).toMatchObject({ status: 'awaiting_payment', payAmountMinor: 10_000_000 });

    const link = await paychi.gateway.onlineLinkForOrder(o.ref, customer.id);
    expect(link.redirectUrl).toMatch(/^https:\/\/sandbox\.zarinpal\.com\/pg\/StartPay\/A0+1$/);
    expect(fake.calls[0]!.body).toMatchObject({ merchant_id: MERCHANT, amount: 10_000_000, callback_url: `https://paychi.example/api/gateway/ipg/callback?ref=${link.payment.ref}` });
    // Asking again reuses the same bank session instead of opening a new one.
    expect((await paychi.gateway.onlineLinkForOrder(o.ref, customer.id)).payment.ref).toBe(link.payment.ref);
    expect(fake.calls).toHaveLength(1);

    const back = { ref: link.payment.ref, Authority: link.payment.providerRef!, Status: 'OK' };
    const r = await paychi.gateway.completeOnline(back);
    expect(r).toMatchObject({ status: 'paid', trace: '201', order: { ref: o.ref, status: 'paid' }, payment: { status: 'verified' } });
    expect(fake.calls[1]).toMatchObject({ path: '/pg/v4/payment/verify.json', body: { authority: link.payment.providerRef, amount: 10_000_000 } });
    // A reload of the callback page changes nothing.
    expect(await paychi.gateway.completeOnline(back)).toMatchObject({ status: 'paid', order: { ref: o.ref } });
    const balances = await paychi.gateway.balances();
    expect(balances).toContainEqual({ account: 'ipg:zarinpal', currency: 'IRR', amountMinor: 10_000_000 });
    expect(balances).toContainEqual({ account: 'customers', currency: 'IRR', amountMinor: -10_000_000 });

    // Rial settled from Zarinpal is sold for USDT at the exchange.
    await paychi.gateway.recordConversion(s.operator.id, { cardId: 'ipg:zarinpal', rialMinor: 10_000_000, usdtMinor: 10_000_000 });
    const after = await paychi.gateway.balances();
    expect(after.find(b => b.account === 'ipg:zarinpal')).toBeUndefined();
    expect(after).toContainEqual({ account: 'exchange', currency: 'USDT', amountMinor: 10_000_000 });
  });

  it('never trusts the callback alone: cancelled, forged or declined payments leave the order unpaid', async () => {
    const s = await ipgSetup(fakeZarinpal({ declineVerify: true }));
    const { paychi, customer } = s;
    const o = await onlineOrder(s);
    const link = await paychi.gateway.onlineLinkForOrder(o.ref, customer.id);
    expect(await paychi.gateway.completeOnline({ ref: link.payment.ref, Authority: 'A-forged', Status: 'OK' })).toMatchObject({ status: 'failed' });
    expect(await paychi.gateway.completeOnline({ ref: link.payment.ref, Authority: link.payment.providerRef!, Status: 'NOK' })).toMatchObject({ status: 'failed' });
    expect(await paychi.gateway.completeOnline({ ref: link.payment.ref, Authority: link.payment.providerRef!, Status: 'OK' })).toMatchObject({ status: 'failed' });
    expect((await paychi.orders.get(o.ref)).status).toBe('awaiting_payment');
    expect(await paychi.gateway.balances()).toEqual([]);
    // The customer can try again with a fresh bank session.
    expect((await paychi.gateway.onlineLinkForOrder(o.ref, customer.id)).payment.ref).not.toBe(link.payment.ref);
  });

  it('reports a bank gateway that does not answer as unavailable', async () => {
    const s = await ipgSetup(fakeZarinpal({ failRequest: true }));
    const o = await onlineOrder(s);
    await expect(s.paychi.gateway.onlineLinkForOrder(o.ref, s.customer.id)).rejects.toMatchObject({ code: 'method_unavailable' });
  });

  it('money for an order cancelled meanwhile goes to the wallet', async () => {
    const s = await ipgSetup();
    const { paychi, customer } = s;
    const o = await onlineOrder(s);
    const link = await paychi.gateway.onlineLinkForOrder(o.ref, customer.id);
    await paychi.orders.cancel(o.ref, customer.id);
    const r = await paychi.gateway.completeOnline({ ref: link.payment.ref, Authority: link.payment.providerRef!, Status: 'OK' });
    expect(r).toMatchObject({ status: 'paid', orphaned: true });
    expect(r.walletRef).toBeTruthy();
    expect((await paychi.wallet.balance(customer.id, 'IRR')).balanceMinor).toBe(10_000_000);
  });

  it('tops up the wallet online', async () => {
    const s = await ipgSetup();
    const { paychi, customer } = s;
    const methods = await paychi.wallet.topUpMethods(customer.id);
    expect(methods.find(m => m.method.id === 'ipg_irr')).toMatchObject({ available: true, demoOnly: false });
    const tu = await paychi.wallet.startTopUp(customer.id, { methodId: 'ipg_irr', amountMinor: 5_000_000 });
    expect(tu.payUrl).toMatch(/StartPay/);
    expect(tu.demoOnly).toBe(false);
    const r = await paychi.gateway.completeOnline({ ref: tu.payment.ref, Authority: tu.payment.providerRef!, Status: 'OK' });
    expect(r).toMatchObject({ status: 'paid', order: null });
    expect((await paychi.wallet.balance(customer.id, 'IRR')).balanceMinor).toBe(5_000_000);
  });
});
