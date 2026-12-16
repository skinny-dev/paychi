import { describe, expect, it } from 'vitest';
import { parseBankSms } from '../src/gateway/sms.ts';
import { defaultConfig } from '../src/config.ts';
import { setup } from './helpers.ts';

const cards = [
  { id: 'mellat1', bank: { en: 'Mellat', fa: 'ملت' }, number: '6104-3377-1111-2222', holder: 'Paychi', smsHints: ['5678'] },
  { id: 'saman1', bank: { en: 'Saman', fa: 'سامان' }, number: '6219861033334444', holder: 'Paychi' },
];
const gateway = (extra: Record<string, unknown> = {}) => ({ gateway: { ...defaultConfig.gateway, cards: cards.map(c => ({ enabled: true, smsHints: [], ...c })), ...extra } }) as never;

async function awaitingOrder(s: Awaited<ReturnType<typeof setup>>, usd = 1000) {
  const { paychi, customer, operator } = s;
  if ((await paychi.rates.lookup())('USD', 'IRR') === undefined) await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
  const o = await paychi.orders.createCustom(customer.id, { details: 'https://example.com/plan' });
  await paychi.orders.setQuote(o.ref, operator.id, { itemAmountMinor: usd, itemCurrency: 'USD', feeMinor: 0 });
  return paychi.orders.choosePaymentMethod(o.ref, customer.id, 'card_irr');
}

describe('bank SMS parser', () => {
  it('reads deposits in common shapes and ignores balances', () => {
    expect(parseBankSms('بانك ملت\nواريز: ۱۲,۳۴۵,۰۰۰\nحساب: 1234***5678\nمانده: 98,000,000\n1405/09/23-14:22')).toEqual({ amountMinor: 12_345_000, hints: ['5678'] });
    expect(parseBankSms('سامان\n+10,001,000\n0101.1234.5\nمانده:50,000,000')).toMatchObject({ amountMinor: 10_001_000 });
    expect(parseBankSms('واریز\n5000000\nموجودی 7000000')).toMatchObject({ amountMinor: 5_000_000 });
    expect(parseBankSms('انتقال به حساب 9999 مبلغ 2,500,000 ریال')).toMatchObject({ amountMinor: 2_500_000, hints: ['9999'] });
  });

  it('refuses withdrawals, purchases and unclear messages', () => {
    expect(parseBankSms('برداشت: 1,000,000\nمانده: 5,000,000')).toBeNull();
    expect(parseBankSms('خرید 350,000 ریال')).toBeNull();
    expect(parseBankSms('رمز پویا شما 123456 است')).toBeNull();
    expect(parseBankSms('واریز 1,000,000\nواریز 2,000,000')).toBeNull(); // two different deposits: let a person look
  });
});

describe('card-to-card gateway', () => {
  it('gives each payment a unique amount on a card and matches the SMS automatically', async () => {
    const s = await setup(gateway());
    const { paychi } = s;
    const a = await awaitingOrder(s);
    const b = await awaitingOrder(s);
    // 10 USD × 1,000,000 = 10,000,000 IRR, plus a 1,000-rial step slot.
    for (const o of [a, b]) {
      expect(o.payAmountMinor! - 10_000_000).toBeGreaterThan(0);
      expect((o.payAmountMinor! - 10_000_000) % 1000).toBe(0);
    }
    const openA = (await paychi.gateway.openForOrder(a.id))!;
    const openB = (await paychi.gateway.openForOrder(b.id))!;
    // Spread across cards, and never the same amount on one card.
    expect(`${openA.payment.cardId}:${openA.payment.amountMinor}`).not.toBe(`${openB.payment.cardId}:${openB.payment.amountMinor}`);
    expect(openA.card?.number).toMatch(/^\d{16}$/);

    const sms = `بانک ${openA.card!.bank.fa}\nواریز: ${openA.payment.amountMinor.toLocaleString('en-US')}\nمانده: 1,000,000,000`;
    const first = await paychi.gateway.recordDeposit({ source: 'sms', text: sms, cardId: openA.payment.cardId });
    const again = await paychi.gateway.recordDeposit({ source: 'sms', text: sms, cardId: openA.payment.cardId });
    expect(again.duplicate).toBe(true);
    expect(again.txn.id).toBe(first.txn.id);

    const [outcome, ...rest] = await paychi.gateway.processNew();
    expect(rest).toHaveLength(0);
    expect(outcome).toMatchObject({ kind: 'matched', payment: { status: 'verified' }, order: { ref: a.ref, status: 'paid' } });
    expect(await paychi.gateway.isDemoPaid(a.id)).toBe(false);
    expect((await paychi.orders.get(b.ref)).status).toBe('awaiting_payment');

    const balances = await paychi.gateway.balances();
    expect(balances).toContainEqual({ account: `card:${openA.payment.cardId}`, currency: 'IRR', amountMinor: openA.payment.amountMinor });
    expect(balances).toContainEqual({ account: 'customers', currency: 'IRR', amountMinor: -openA.payment.amountMinor });
  });

  it('sends unknown amounts to operators, who can match them by order ref', async () => {
    const s = await setup(gateway());
    const { paychi, operator, customer } = s;
    const o = await awaitingOrder(s);
    await paychi.gateway.recordDeposit({ source: 'operator', amountMinor: 10_000_000, cardId: 'mellat1' }); // customer dropped the tail
    const [outcome] = await paychi.gateway.processNew();
    expect(outcome).toMatchObject({ kind: 'unmatched', reason: 'no_payment' });
    expect(await paychi.gateway.unmatched()).toHaveLength(1);

    await expect(paychi.gateway.assign(outcome!.txn.id, o.ref, customer.id)).rejects.toMatchObject({ code: 'forbidden' });
    const assigned = await paychi.gateway.assign(outcome!.txn.id, o.ref, operator.id);
    expect(assigned).toMatchObject({ kind: 'matched', order: { status: 'paid' } });
    expect(await paychi.gateway.unmatched()).toHaveLength(0);
    // Booked at what actually arrived.
    expect(await paychi.gateway.balances()).toContainEqual({ account: 'card:mellat1', currency: 'IRR', amountMinor: 10_000_000 });
  });

  it('keeps unreadable messages for operators and lets them be ignored', async () => {
    const s = await setup(gateway());
    const { txn } = await s.paychi.gateway.recordDeposit({ source: 'sms', text: 'رمز پویا: 552211' });
    expect((await s.paychi.gateway.processNew())[0]).toMatchObject({ kind: 'unmatched', reason: 'unreadable' });
    const ignored = await s.paychi.gateway.ignore(txn.id, s.operator.id, 'OTP');
    expect(ignored.status).toBe('ignored');
  });

  it('frees the amount when the order is cancelled and flags money that arrives after', async () => {
    const s = await setup(gateway());
    const { paychi, customer } = s;
    const o = await awaitingOrder(s);
    const open = (await paychi.gateway.openForOrder(o.id))!;
    await paychi.orders.cancel(o.ref, customer.id);
    expect(await paychi.gateway.openForOrder(o.id)).toBeNull();
    await paychi.gateway.recordDeposit({ source: 'operator', amountMinor: open.payment.amountMinor, cardId: open.payment.cardId });
    expect((await paychi.gateway.processNew())[0]).toMatchObject({ kind: 'unmatched' });
  });

  it('closes the payment when an operator confirms the receipt by hand', async () => {
    const s = await setup(gateway());
    const { paychi, customer, operator } = s;
    const o = await awaitingOrder(s);
    const open = (await paychi.gateway.openForOrder(o.id))!;
    await paychi.orders.submitPayment(o.ref, customer.id, { platform: 'telegram', fileRef: 'r' });
    await paychi.orders.verifyPayment(o.ref, operator.id);
    expect((await paychi.gateway.payment(open.payment.ref)).status).toBe('verified');
    expect(await paychi.gateway.balances()).toContainEqual({ account: `card:${open.payment.cardId}`, currency: 'IRR', amountMinor: open.payment.amountMinor });
  });

  it('stops offering a card past its daily limit and falls back to receipts with no cards', async () => {
    const limited = await setup(gateway({ cards: [{ ...cards[0], enabled: true, smsHints: [], dailyLimit: 5_000_000 }] }));
    await expect(awaitingOrder(limited)).rejects.toMatchObject({ code: 'method_unavailable' });

    const none = await setup(); // receipt-only mode switched on by the test helper
    const o = await awaitingOrder(none);
    expect(o.payAmountMinor).toBe(10_000_000);
    expect(await none.paychi.gateway.openForOrder(o.id)).toBeNull();
  });

  it('hides card-to-card until a card is configured', async () => {
    const s = await setup({ gateway: { ...defaultConfig.gateway } } as never);
    await s.paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
    const p = await s.paychi.orders.preview(1000, 'USD');
    expect(p.methods.find(m => m.method.id === 'card_irr')).toMatchObject({ available: false, reason: 'no_card', payAmountMinor: 11_400_000 });
  });

  it('demo mode: every option works and a demo button pays without money', async () => {
    const s = await setup({ gateway: { ...defaultConfig.gateway, demo: true, demoFor: 'everyone' }, paymentMethods: defaultConfig.paymentMethods } as never);
    const { paychi, customer, operator } = s;
    await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
    const make = async () => {
      const o = await paychi.orders.createCustom(customer.id, { details: 'https://example.com/x' });
      return paychi.orders.setQuote(o.ref, operator.id, { itemAmountMinor: 1000, itemCurrency: 'USD', feeMinor: 0 });
    };
    const ids = (await paychi.orders.paymentOptions((await make()).ref, customer.id)).filter(m => m.available).map(m => m.method.id);
    expect(ids).toEqual(expect.arrayContaining(['ipg_irr', 'card_irr']));

    const card = await make();
    await paychi.orders.choosePaymentMethod(card.ref, customer.id, 'card_irr');
    expect((await paychi.gateway.openForOrder(card.id))!.card).toMatchObject({ id: 'demo' });
    expect(await paychi.gateway.demoPay(card.ref, customer.id)).toMatchObject({ status: 'paid' });
    expect(await paychi.gateway.balances()).toEqual([]); // demo money stays out of the ledger

    const online = await make();
    await paychi.orders.choosePaymentMethod(online.ref, customer.id, 'ipg_irr');
    expect(await paychi.gateway.demoPay(online.ref, customer.id)).toMatchObject({ status: 'paid' });
    expect((await paychi.gateway.paymentsForOrder(online.id))[0]).toMatchObject({ verifiedBy: 'demo', provider: 'demo_online' });

    const off = await setup();
    const o = await awaitingOrder(off);
    await expect(off.paychi.gateway.demoPay(o.ref, off.customer.id)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('staff-only demo: customers see the real options and cannot demo-pay; staff can', async () => {
    const s = await setup({ gateway: { ...defaultConfig.gateway, demo: true }, paymentMethods: defaultConfig.paymentMethods } as never);
    const { paychi, customer, operator } = s;
    await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
    const quote = async (userId: number) => {
      const o = await paychi.orders.createCustom(userId, { details: 'https://example.com/x' });
      return paychi.orders.setQuote(o.ref, operator.id, { itemAmountMinor: 1000, itemCurrency: 'USD', feeMinor: 0 });
    };
    const mine = await quote(customer.id);
    expect((await paychi.orders.paymentOptions(mine.ref, customer.id)).filter(m => m.available)).toHaveLength(0); // no real card yet
    await expect(paychi.gateway.demoPay(mine.ref, customer.id)).rejects.toMatchObject({ code: 'forbidden' });

    const staffOrder = await quote(operator.id);
    await paychi.orders.choosePaymentMethod(staffOrder.ref, operator.id, 'card_irr');
    expect(await paychi.gateway.demoPay(staffOrder.ref, operator.id)).toMatchObject({ status: 'paid' });
    expect(await paychi.gateway.balances()).toEqual([]);
  });

  it('demo payments on a real card stay out of the ledger and daily limit', async () => {
    const s = await setup(gateway({ demo: true, demoFor: 'everyone' }));
    const o = await awaitingOrder(s);
    expect((await s.paychi.gateway.openForOrder(o.id))!.card?.id).not.toBe('demo');
    expect(await s.paychi.gateway.demoPay(o.ref, s.customer.id)).toMatchObject({ status: 'paid' });
    expect(await s.paychi.gateway.balances()).toEqual([]);
    expect((await s.paychi.gateway.paymentsForOrder(o.id))[0]).toMatchObject({ status: 'verified', verifiedBy: 'demo' });
    expect(await s.paychi.gateway.isDemoPaid(o.id)).toBe(true);
  });

  it('records conversion to USDT and the transfer to the broker', async () => {
    const s = await setup(gateway());
    const { paychi, operator } = s;
    await paychi.gateway.recordConversion(operator.id, { cardId: 'mellat1', rialMinor: 9_000_000, usdtMinor: 900 });
    await paychi.gateway.recordTransfer(operator.id, { from: 'exchange', to: 'hotlever', usdtMinor: 900, txHash: '0xabc' });
    const b = await paychi.gateway.balances();
    expect(b).toContainEqual({ account: 'hotlever', currency: 'USDT', amountMinor: 900 });
    expect(b.find(x => x.account === 'exchange')).toBeUndefined();
    expect(b).toContainEqual({ account: 'card:mellat1', currency: 'IRR', amountMinor: -9_000_000 });
  });
});
