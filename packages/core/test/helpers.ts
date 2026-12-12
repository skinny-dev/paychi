import { createPgliteDb } from '../src/db/pglite.ts';
import { migrate } from '../src/db/migrations.ts';
import { seedCatalog } from '../src/db/seed.ts';
import { configSchema, defaultConfig, type PaychiConfig } from '../src/config.ts';
import { SecretBox } from '../src/crypto.ts';
import { createPaychi } from '../src/paychi.ts';

export async function setup(overrides: Partial<PaychiConfig> = {}, extra: Partial<Parameters<typeof createPaychi>[0]> = {}) {
  const db = await createPgliteDb();
  await migrate(db);
  await seedCatalog(db);
  // Tests exercise every rail, including the ones switched off in production defaults.
  const config = configSchema.parse({ ...defaultConfig, paymentMethods: defaultConfig.paymentMethods.map(m => ({ ...m, enabled: true })), ...overrides });
  const paychi = createPaychi({ db, config, encryptionKey: SecretBox.generateKey(), pageFetch: async () => null, ...extra });
  const customer = await paychi.users.upsert({ platform: 'telegram', platformUserId: '100', displayName: 'Customer' });
  await paychi.users.syncStaff('telegram', ['900']);
  const operator = (await paychi.users.findByPlatform('telegram', '900'))!;
  return { db, paychi, customer, operator };
}
