import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config.ts';
import { normalizePayoutDestination } from '../src/wallet/service.ts';
import { setup } from './helpers.ts';

const card = { id: 'mellat1', bank: { en: 'Mellat', fa: 'ملت' }, number: '6104337711112222', holder: 'Paychi', enabled: true, smsHints: [] };
const withCard = (extra: Record<string, unknown> = {}) => ({ gateway: { ...defaultConfig.gateway, cards: [card], ...extra } }) as never;

async function quoted(s: Awaited<ReturnType<typeof setup>>, usd = 1000) {
  const { paychi, customer, operator } = s;
  if ((await paychi.rates.lookup())('USD', 'IRR') === undefined) await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
  const o = await paychi.orders.createCustom(customer.id, { details: 'https://example.com/plan' });
  return paychi.orders.setQuote(o.ref, operator.id, { itemAmountMinor: usd, itemCurrency: 'USD', feeMinor: 0 });
}

async function topUpBySms(s: Awaited<ReturnType<typeof setup>>, rials: number) {
  const { paychi, customer } = s;
  const t = await paychi.wallet.startTopUp(customer.id, { amountMinor: rials, methodId: 'card_irr' });
  expect(t.card?.id).toBe('mellat1');
  expect(t.demoOnly).toBe(false);
  await paychi.gateway.recordDeposit({ source: 'sms', text: `واریز: ${t.payment.amountMinor.toLocaleString('en-US')}\nمانده: 1`, cardId: 'mellat1' });
  const [outcome] = await paychi.gateway.processNew();
  expect(outcome?.kind).toBe('matched');
  return t.payment.amountMinor;
}

describe('Paychi Wallet', () => {
  it('tops up by card-to-card through the gateway, credits what arrived and books it', async () => {
    const s = await setup(withCard());
    const got = await topUpBySms(s, 20_000_000);
    expect(got).toBeGreaterThan(20_000_000);
    const b = await s.paychi.wallet.balance(s.customer.id);
    expect(b).toMatchObject({ currency: 'IRR', balanceMinor: got, demoMinor: 0, payoutAvailableMinor: got });
    const [h] = await s.paychi.wallet.history(s.customer.id);
    expect(h).toMatchObject({ kind: 'topup', amountMinor: got });
    const bal = await s.paychi.gateway.balances();
    expect(bal).toEqual(expect.arrayContaining([
      { account: 'card:mellat1', currency: 'IRR', amountMinor: got },
      { account: 'wallets', currency: 'IRR', amountMinor: -got },
    ]));
    // The same SMS twice never credits twice.
    expect(await s.paychi.gateway.processNew()).toHaveLength(0);
  });

  it('pays an order from the wallet at the payment step, in one go', async () => {
    const s = await setup(withCard());
    const { paychi, customer } = s;
    const o = await quoted(s); // 10 USD = 10,000,000 IRR
    let wallet = (await paychi.orders.paymentOptions(o.ref, customer.id)).find(m => m.method.id === 'wallet')!;
    expect(wallet).toMatchObject({ available: false, reason: 'insufficient_balance', payAmountMinor: 10_000_000, balanceMinor: 0 });
    await expect(paychi.orders.choosePaymentMethod(o.ref, customer.id, 'wallet')).rejects.toMatchObject({ code: 'insufficient_balance' });

    const got = await topUpBySms(s, 15_000_000);
    wallet = (await paychi.orders.paymentOptions(o.ref, customer.id)).find(m => m.method.id === 'wallet')!;
    expect(wallet.available).toBe(true);
    const paid = await paychi.orders.choosePaymentMethod(o.ref, customer.id, 'wallet');
    expect(paid).toMatchObject({ status: 'paid', paymentMethodId: 'wallet', payAmountMinor: 10_000_000, payCurrency: 'IRR' });
    expect((await paychi.wallet.balance(customer.id)).balanceMinor).toBe(got - 10_000_000);
    expect(await paychi.gateway.isDemoPaid(o.id)).toBe(false);
    const bal = await paychi.gateway.balances();
    expect(bal).toEqual(expect.arrayContaining([
      { account: 'wallets', currency: 'IRR', amountMinor: -(got - 10_000_000) },
      { account: 'customers', currency: 'IRR', amountMinor: -10_000_000 },
    ]));
  });

  it('frees the card amount reserved for an order that was then paid from the wallet', async () => {
    const s = await setup(withCard());
    const { paychi, customer } = s;
    await topUpBySms(s, 15_000_000);
    const o = await quoted(s);
    await paychi.orders.choosePaymentMethod(o.ref, customer.id, 'card_irr');
    expect(await paychi.gateway.openForOrder(o.id)).not.toBeNull();
    await paychi.orders.choosePaymentMethod(o.ref, customer.id, 'wallet');
    expect(await paychi.gateway.openForOrder(o.id)).toBeNull();
  });

  it('refunds a rejected paid order to the wallet once', async () => {
    const s = await setup(withCard());
    const { paychi, customer, operator } = s;
    const got = await topUpBySms(s, 15_000_000);
    const o = await quoted(s);
    await paychi.orders.choosePaymentMethod(o.ref, customer.id, 'wallet');
    await paychi.orders.reject(o.ref, operator.id, 'out of stock');
    expect((await paychi.wallet.balance(customer.id)).balanceMinor).toBe(got);
    expect(await paychi.wallet.refundOrder(o.id, 'again')).toBeNull();
    expect((await paychi.wallet.balance(customer.id)).balanceMinor).toBe(got);
    // Card-paid orders come back to the wallet too.
    const o2 = await quoted(s);
    const a = await paychi.orders.choosePaymentMethod(o2.ref, customer.id, 'card_irr');
    await paychi.gateway.recordDeposit({ source: 'operator', amountMinor: a.payAmountMinor!, cardId: 'mellat1' });
    await paychi.gateway.processNew();
    await paychi.orders.reject(o2.ref, operator.id, 'cannot deliver');
    expect((await paychi.wallet.balance(customer.id)).balanceMinor).toBe(got + a.payAmountMinor!);
  });

  it('puts money that arrives for a cancelled order in the wallet', async () => {
    const s = await setup(withCard());
    const { paychi, customer } = s;
    const o = await quoted(s);
    const a = await paychi.orders.choosePaymentMethod(o.ref, customer.id, 'card_irr');
    const open = (await paychi.gateway.openForOrder(o.id))!;
    await paychi.orders.cancel(o.ref, customer.id);
    await paychi.gateway.recordDeposit({ source: 'operator', amountMinor: a.payAmountMinor!, cardId: 'mellat1' });
    const [unmatched] = await paychi.gateway.processNew();
    expect(unmatched?.kind).toBe('unmatched'); // the slot was cancelled with the order
    const out = await paychi.gateway.assign(unmatched!.txn.id, open.payment.ref, s.operator.id);
    expect(out.kind).toBe('orphaned');
    expect(out.kind === 'orphaned' && out.walletRef).toMatch(/^WL-/);
    expect((await paychi.wallet.balance(customer.id)).balanceMinor).toBe(a.payAmountMinor);
  });

  it('demo top-ups pay test orders only and can never be cashed out', async () => {
    const s = await setup({ gateway: { ...defaultConfig.gateway, demo: true, demoFor: 'everyone' } } as never);
    const { paychi, customer } = s;
    const methods = await paychi.wallet.topUpMethods(customer.id);
    expect(methods.map(m => m.method.id)).toEqual(expect.arrayContaining(['card_irr', 'ipg_irr']));
    const t = await paychi.wallet.startTopUp(customer.id, { amountMinor: 50_000_000, methodId: 'ipg_irr' });
    expect(t.demoOnly).toBe(true);
    const b = await paychi.wallet.demoPayTopUp(customer.id, t.payment.ref);
    expect(b).toMatchObject({ balanceMinor: 50_000_000, demoMinor: 50_000_000, payoutAvailableMinor: 0 });
    expect(await paychi.gateway.balances()).toEqual([]); // nothing booked
    await expect(paychi.wallet.requestPayout(customer.id, { amountMinor: 10_000_000, destination: '6104337799998888', holder: 'Test' }))
      .rejects.toMatchObject({ code: 'insufficient_balance' });
    const o = await quoted(s);
    await paychi.orders.choosePaymentMethod(o.ref, customer.id, 'wallet');
    expect(await paychi.gateway.isDemoPaid(o.id)).toBe(true);
    expect(await paychi.wallet.resetDemo(s.operator.id)).toBe(1);
    expect((await paychi.wallet.balance(customer.id)).balanceMinor).toBe(0);
  });

  it('refuses demo top-ups when demo payments are off', async () => {
    const s = await setup(withCard());
    const t = await s.paychi.wallet.startTopUp(s.customer.id, { amountMinor: 20_000_000, methodId: 'card_irr' });
    await expect(s.paychi.wallet.demoPayTopUp(s.customer.id, t.payment.ref)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(s.paychi.wallet.startTopUp(s.customer.id, { amountMinor: 20_000_000, methodId: 'ipg_irr' })).rejects.toMatchObject({ code: 'method_unavailable' });
    await expect(s.paychi.wallet.startTopUp(s.customer.id, { amountMinor: 100, methodId: 'card_irr' })).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('cashes out real money: held, then sent or returned', async () => {
    const s = await setup(withCard());
    const { paychi, customer, operator } = s;
    const got = await topUpBySms(s, 30_000_000);
    await expect(paychi.wallet.requestPayout(customer.id, { amountMinor: 10_000_000, destination: '1234', holder: 'Ali' })).rejects.toMatchObject({ code: 'invalid_input' });
    const p = await paychi.wallet.requestPayout(customer.id, { amountMinor: 10_000_000, destination: '6037-9911-2233-4455', holder: 'Ali Rezaei' });
    expect(p).toMatchObject({ status: 'pending', destination: '6037991122334455', product: 'cashchi' });
    expect(await paychi.wallet.balance(customer.id)).toMatchObject({ balanceMinor: got - 10_000_000, heldMinor: 10_000_000 });
    await paychi.wallet.markPayoutSent(p.ref, operator.id, { source: 'card:mellat1', bankRef: 'TRK123' });
    expect(await paychi.wallet.balance(customer.id)).toMatchObject({ balanceMinor: got - 10_000_000, heldMinor: 0 });
    expect(await paychi.gateway.balances()).toEqual(expect.arrayContaining([
      { account: 'card:mellat1', currency: 'IRR', amountMinor: got - 10_000_000 },
      { account: 'wallets', currency: 'IRR', amountMinor: -(got - 10_000_000) },
    ]));
    const q = await paychi.wallet.requestPayout(customer.id, { amountMinor: 5_000_000, destination: '6037991122334455', holder: 'Ali Rezaei' });
    await paychi.wallet.rejectPayout(q.ref, operator.id, 'name does not match');
    expect(await paychi.wallet.balance(customer.id)).toMatchObject({ balanceMinor: got - 10_000_000, heldMinor: 0 });
    await expect(paychi.wallet.rejectPayout(q.ref, operator.id, 'again')).rejects.toMatchObject({ code: 'invalid_transition' });
  });

  it('lets other products spend and refund, and never charges an idempotent spend twice', async () => {
    const s = await setup(withCard());
    const { paychi, customer } = s;
    const got = await topUpBySms(s, 20_000_000);
    const t = await paychi.wallet.spend(customer.id, { amountMinor: 3_000_000, product: 'subchi', idemKey: 'sub:1:2026-12' });
    expect(t).toMatchObject({ kind: 'spend', product: 'subchi', amountMinor: -3_000_000 });
    await expect(paychi.wallet.spend(customer.id, { amountMinor: 3_000_000, product: 'subchi', idemKey: 'sub:1:2026-12' })).rejects.toMatchObject({ code: 'invalid_transition' });
    await expect(paychi.wallet.spend(customer.id, { amountMinor: 999_000_000, product: 'shopchi' })).rejects.toMatchObject({ code: 'insufficient_balance' });
    await paychi.wallet.refund(customer.id, { amountMinor: 3_000_000, product: 'subchi', idemKey: 'sub:1:2026-12:refund', actor: 'system' });
    expect((await paychi.wallet.balance(customer.id)).balanceMinor).toBe(got);
  });

  it('checks cash-out destinations', () => {
    expect(normalizePayoutDestination('۶۰۳۷-۹۹۱۱-۲۲۳۳-۴۴۵۵')).toBe('6037991122334455');
    expect(normalizePayoutDestination('IR06 2960 0000 0010 0324 2000 01')).toBe('IR062960000000100324200001');
    expect(normalizePayoutDestination('IR062960000000100324200002')).toBeNull();
    expect(normalizePayoutDestination('12345')).toBeNull();
  });
});
