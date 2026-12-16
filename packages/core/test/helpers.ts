import { createPgliteDb } from '../src/db/pglite.ts';
import { migrate } from '../src/db/migrations.ts';
import { configSchema, defaultConfig, type PaychiConfig } from '../src/config.ts';
import { SecretBox } from '../src/crypto.ts';
import { createPaychi } from '../src/paychi.ts';

export async function setup(overrides: Partial<PaychiConfig> = {}, extra: Partial<Parameters<typeof createPaychi>[0]> = {}) {
  const db = await createPgliteDb();
  await migrate(db);
  // Tests exercise every rail, including the ones switched off in production defaults.
  // No cards here: card-to-card runs in its receipt-only mode unless a test adds cards.
  const config = configSchema.parse({
    ...defaultConfig, paymentMethods: defaultConfig.paymentMethods.map(m => ({ ...m, enabled: true })),
    ...overrides, gateway: { offerWithoutCards: true, ...(overrides.gateway ?? {}) },
  });
  const paychi = createPaychi({ db, config, encryptionKey: SecretBox.generateKey(), pageFetch: async () => null, ...extra });
  const customer = await paychi.users.upsert({ platform: 'telegram', platformUserId: '100', displayName: 'Customer' });
  await paychi.users.syncStaff('telegram', ['900']);
  const operator = (await paychi.users.findByPlatform('telegram', '900'))!;
  return { db, paychi, customer, operator };
}

/** Runs a custom order for `url` all the way to completed, which puts its site in the catalog. */
export async function paidOrder(paychi: Awaited<ReturnType<typeof setup>>['paychi'], customerId: number, operatorId: number, url: string) {
  const lookup = await paychi.rates.lookup();
  if (lookup('USD', 'IRR') === undefined) await paychi.rates.set('USD', 'IRR', 1_000_000, 'test');
  const o = await paychi.orders.createCustom(customerId, { details: url });
  await paychi.orders.setQuote(o.ref, operatorId, { itemAmountMinor: 1000, itemCurrency: 'USD' });
  await paychi.orders.choosePaymentMethod(o.ref, customerId, 'card_irr');
  await paychi.orders.submitPayment(o.ref, customerId, { platform: 'telegram', fileRef: 'r' });
  await paychi.orders.verifyPayment(o.ref, operatorId);
  return paychi.orders.complete(o.ref, operatorId, 'done');
}
