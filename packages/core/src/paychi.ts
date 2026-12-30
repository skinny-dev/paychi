import type { PaychiConfig } from './config.ts';
import { SecretBox } from './crypto.ts';
import type { Db } from './db/db.ts';
import { CatalogService } from './services/catalog.ts';
import { OrderService } from './services/orders.ts';
import { RateService } from './services/rates.ts';
import { UserService } from './services/users.ts';
import { PricingService } from './services/pricing.ts';
import { WebRequestService } from './services/web.ts';
import { GatewayService } from './gateway/service.ts';
import { OutboxService, PortalService } from './services/portal.ts';
import { FinanceService } from './services/finance.ts';
import { WalletService } from './wallet/service.ts';
import { ZarinpalProvider } from './gateway/zarinpal.ts';
import type { OnlineProvider } from './gateway/provider.ts';
import { PriceDetector, type PageFetch } from './pricing/detector.ts';
import type { AiPriceReader, AiRequestReader } from './pricing/ai.ts';

export interface Paychi {
  config: PaychiConfig;
  db: Db;
  users: UserService;
  catalog: CatalogService;
  rates: RateService;
  orders: OrderService;
  pricing: PricingService;
  /** Requests started on the website and finished in the bot. */
  web: WebRequestService;
  /** Payment Gateway: rial collection (card-to-card now, IPG later) and the treasury ledger. */
  gateway: GatewayService;
  /** Paychi Wallet: one balance per customer, shared by every Paychi product and client. */
  wallet: WalletService;
  /** The books: real purchases, rates, income, profit and partners' shares. */
  finance: FinanceService;
  /** Client portal logins and sessions (my.<domain>). */
  portal: PortalService;
  /** Website-to-bot hand-off for Telegram messages. */
  outbox: OutboxService;
  /** Null when no encryption key is configured; then credentials are refused. */
  secrets: SecretBox | null;
}

/** Wires the platform-independent services together. Every client (bot, mini app, web) uses this. */
export function createPaychi(opts: {
  db: Db;
  config: PaychiConfig;
  encryptionKey?: string | null;
  /** Reads prices from page text and invoice images; null turns AI off. */
  aiPriceReader?: AiPriceReader | null;
  /** Understands free-text requests the name list can't; null means names only. */
  aiRequestReader?: AiRequestReader | null;
  pageFetch?: PageFetch;
  /** Online payment provider; by default Zarinpal when gateway.ipg.merchantId is set. */
  onlineProvider?: OnlineProvider | null;
}): Paychi {
  const secrets = opts.encryptionKey ? new SecretBox(opts.encryptionKey) : null;
  const users = new UserService(opts.db);
  const catalog = new CatalogService(opts.db, opts.config);
  const rates = new RateService(opts.db);
  const orders = new OrderService(opts.db, opts.config, users, catalog, rates, secrets);
  const pricing = new PricingService(opts.db, orders, catalog, new PriceDetector(opts.aiPriceReader ?? null, opts.pageFetch), opts.aiRequestReader ?? null);
  const web = new WebRequestService(opts.db, orders);
  const gateway = new GatewayService(opts.db, opts.config, orders, users);
  gateway.attachOnline(opts.onlineProvider !== undefined ? opts.onlineProvider : createOnlineProvider(opts.config));
  const wallet = new WalletService(opts.db, opts.config, users, orders, gateway);
  const finance = new FinanceService(opts.db, orders, users, rates, gateway);
  const portal = new PortalService(opts.db, users);
  const outbox = new OutboxService(opts.db);
  return { config: opts.config, db: opts.db, users, catalog, rates, orders, pricing, web, gateway, wallet, finance, portal, outbox, secrets };
}

/** The configured online payment provider, or null when no merchant account is set. */
export function createOnlineProvider(config: PaychiConfig, fetchImpl?: typeof fetch): OnlineProvider | null {
  const { merchantId, sandbox } = config.gateway.ipg;
  if (!merchantId) return null;
  try {
    return new ZarinpalProvider({ merchantId, sandbox, fetch: fetchImpl });
  } catch (err) {
    // A typo in .env must not stop the bot: online payment just stays off.
    console.error(`online payment off: ${(err as Error).message}`);
    return null;
  }
}
