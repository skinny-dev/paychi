import type { PaychiConfig } from './config.ts';
import { SecretBox } from './crypto.ts';
import type { Db } from './db/db.ts';
import { CatalogService } from './services/catalog.ts';
import { OrderService } from './services/orders.ts';
import { RateService } from './services/rates.ts';
import { UserService } from './services/users.ts';

export interface Paychi {
  config: PaychiConfig;
  db: Db;
  users: UserService;
  catalog: CatalogService;
  rates: RateService;
  orders: OrderService;
  /** Null when no encryption key is configured; then credentials are refused. */
  secrets: SecretBox | null;
}

/** Wires the platform-independent services together. Every client (bot, mini app, web) uses this. */
export function createPaychi(opts: { db: Db; config: PaychiConfig; encryptionKey?: string | null }): Paychi {
  const secrets = opts.encryptionKey ? new SecretBox(opts.encryptionKey) : null;
  const users = new UserService(opts.db);
  const catalog = new CatalogService(opts.db, opts.config);
  const rates = new RateService(opts.db);
  const orders = new OrderService(opts.db, opts.config, users, catalog, rates, secrets);
  return { config: opts.config, db: opts.db, users, catalog, rates, orders, secrets };
}
