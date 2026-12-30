import type { Db } from './db.ts';

// Append-only. Never edit a migration that has shipped; add a new one.
export const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
CREATE TABLE users (
  id               SERIAL PRIMARY KEY,
  platform         TEXT NOT NULL,              -- telegram | web | miniapp
  platform_user_id TEXT NOT NULL,
  display_name     TEXT,
  username         TEXT,
  language         TEXT NOT NULL DEFAULT 'fa',
  role             TEXT NOT NULL DEFAULT 'customer', -- customer | operator | admin
  blocked          BOOLEAN NOT NULL DEFAULT false,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (platform, platform_user_id)
);

CREATE TABLE categories (
  id      TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_fa TEXT NOT NULL,
  sort    INT NOT NULL DEFAULT 0
);

CREATE TABLE products (
  id             SERIAL PRIMARY KEY,
  slug           TEXT NOT NULL UNIQUE,
  category_id    TEXT NOT NULL REFERENCES categories(id),
  name_en        TEXT NOT NULL,
  name_fa        TEXT NOT NULL,
  description_en TEXT NOT NULL DEFAULT '',
  description_fa TEXT NOT NULL DEFAULT '',
  merchant_hosts TEXT[] NOT NULL DEFAULT '{}',
  source         TEXT NOT NULL DEFAULT 'admin', -- seed | admin | promoted
  active         BOOLEAN NOT NULL DEFAULT true,
  times_ordered  INT NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE product_variants (
  id           SERIAL PRIMARY KEY,
  product_id   INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  label_en     TEXT NOT NULL,
  label_fa     TEXT NOT NULL,
  amount_minor BIGINT,          -- null = price quoted per order
  currency     TEXT,
  active       BOOLEAN NOT NULL DEFAULT true,
  sort         INT NOT NULL DEFAULT 0
);

CREATE TABLE orders (
  id                SERIAL PRIMARY KEY,
  ref               TEXT NOT NULL UNIQUE,
  user_id           INT NOT NULL REFERENCES users(id),
  kind              TEXT NOT NULL,             -- custom | catalog
  status            TEXT NOT NULL,
  product_id        INT REFERENCES products(id),
  variant_id        INT REFERENCES product_variants(id),
  title             TEXT NOT NULL,
  link              TEXT,
  details           TEXT NOT NULL DEFAULT '',
  merchant_host     TEXT,
  has_credentials   BOOLEAN NOT NULL DEFAULT false,
  item_amount_minor BIGINT,
  item_currency     TEXT,
  fee_minor         BIGINT,
  total_minor       BIGINT,
  payment_method_id TEXT,
  pay_amount_minor  BIGINT,
  pay_currency      TEXT,
  fx_rate           NUMERIC,
  pay_deadline      TIMESTAMPTZ,
  quote_note        TEXT,
  delivery_note     TEXT,
  reject_reason     TEXT,
  promoted_product_id INT REFERENCES products(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX orders_user_idx ON orders(user_id, created_at DESC);
CREATE INDEX orders_status_idx ON orders(status, updated_at);

CREATE TABLE order_attachments (
  id         SERIAL PRIMARY KEY,
  order_id   INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,     -- invoice | receipt | delivery
  platform   TEXT NOT NULL,     -- where file_ref is valid (telegram file_id, storage key, ...)
  file_ref   TEXT NOT NULL,
  text       TEXT,              -- e.g. a tx hash sent as text
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Customer credentials, encrypted with a key that lives outside the database.
CREATE TABLE order_secrets (
  order_id   INT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  payload    TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE order_events (
  id          SERIAL PRIMARY KEY,
  order_id    INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status   TEXT NOT NULL,
  actor_type  TEXT NOT NULL,   -- user | operator | system
  actor_id    TEXT,
  note        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE fx_rates (
  base       TEXT NOT NULL,
  quote      TEXT NOT NULL,
  rate       NUMERIC NOT NULL,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (base, quote)
);

CREATE TABLE audit_log (
  id         SERIAL PRIMARY KEY,
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  order_id   INT REFERENCES orders(id) ON DELETE SET NULL,
  meta       JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Generic key/value store for chat-session state (bot conversations).
CREATE TABLE kv_sessions (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO categories (id, name_en, name_fa, sort) VALUES ('other', 'Other', 'سایر', 100);
`,
  },
  {
    version: 2,
    sql: `
ALTER TABLE orders ADD COLUMN detected_amount_minor BIGINT;
ALTER TABLE orders ADD COLUMN detected_currency TEXT;
ALTER TABLE orders ADD COLUMN detected_source TEXT;
ALTER TABLE orders ADD COLUMN detected_confidence TEXT;
ALTER TABLE orders ADD COLUMN detected_note TEXT;
ALTER TABLE orders ADD COLUMN detected_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN phone TEXT;

-- Conversation between operators and the customer about one order.
CREATE TABLE order_messages (
  id         SERIAL PRIMARY KEY,
  order_id   INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  sender     TEXT NOT NULL,   -- customer | operator
  user_id    INT REFERENCES users(id),
  text       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX order_messages_order_idx ON order_messages(order_id, id);
`,
  },
  {
    version: 3,
    sql: `
-- The catalog is built only from paid orders; admins pin the ones shown first.
ALTER TABLE products ADD COLUMN featured BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN sort INT NOT NULL DEFAULT 0;
UPDATE categories SET name_en = 'Services', name_fa = 'سرویس‌ها' WHERE id = 'other';
`,
  },
  {
    version: 4,
    sql: `
-- The plan a customer picked (e.g. "Plus · monthly"); saved to the catalog once paid.
ALTER TABLE orders ADD COLUMN plan_name TEXT;
-- Plans an operator approved or that came from a paid order.
ALTER TABLE product_variants ADD COLUMN verified_at TIMESTAMPTZ;
`,
  },
  {
    version: 5,
    sql: `
-- Requests started on the website. The customer finishes them in the bot
-- (t.me/<bot>?start=web_<token>), which turns the draft into an order.
-- Never holds login details: customers add those in the bot.
CREATE TABLE web_requests (
  token      TEXT PRIMARY KEY,
  payload    JSONB NOT NULL,
  order_id   INT REFERENCES orders(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ
);
`,
  },
  {
    version: 6,
    sql: `
-- Payment Gateway. One row per attempt to collect money (card-to-card today, IPG later).
-- A pending card-to-card payment owns a unique (card, amount) pair until it is settled or expires.
CREATE TABLE payments (
  id                SERIAL PRIMARY KEY,
  ref               TEXT NOT NULL UNIQUE,
  purpose           TEXT NOT NULL,             -- order (later: topup, merchant)
  order_id          INT REFERENCES orders(id),
  user_id           INT REFERENCES users(id),
  provider          TEXT NOT NULL,             -- card_to_card | zibal | zarinpal | ...
  method_id         TEXT,
  status            TEXT NOT NULL,             -- pending | verified | expired | cancelled
  base_amount_minor BIGINT NOT NULL,
  amount_minor      BIGINT NOT NULL,
  currency          TEXT NOT NULL,
  card_id           TEXT,
  provider_ref      TEXT,
  expires_at        TIMESTAMPTZ NOT NULL,
  verified_at       TIMESTAMPTZ,
  verified_by       TEXT,                      -- bank:<txn id> | operator:<user id> | provider
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX payments_open_slot ON payments (card_id, amount_minor) WHERE status = 'pending' AND card_id IS NOT NULL;
CREATE INDEX payments_order ON payments (order_id);

-- Money seen arriving on a Paychi card: forwarded bank SMS, statement lines, or typed by an operator.
CREATE TABLE bank_transactions (
  id           SERIAL PRIMARY KEY,
  source       TEXT NOT NULL,                  -- sms | statement | operator
  card_id      TEXT,
  amount_minor BIGINT NOT NULL,
  currency     TEXT NOT NULL DEFAULT 'IRR',
  occurred_at  TIMESTAMPTZ NOT NULL,
  raw          TEXT,
  fingerprint  TEXT NOT NULL UNIQUE,
  status       TEXT NOT NULL,                  -- new | matched | unmatched | ignored
  payment_id   INT REFERENCES payments(id),
  note         TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX bank_transactions_status ON bank_transactions (status);

-- Double-entry ledger: the entries of one group sum to zero per currency.
-- Accounts: card:<id> (rial on a Paychi card), customers (money owed to customers' orders),
-- exchange (rial and USDT at the exchange), fx (conversion), hotlever (USDT held at the broker).
CREATE TABLE ledger_entries (
  id           SERIAL PRIMARY KEY,
  group_id     TEXT NOT NULL,
  account      TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency     TEXT NOT NULL,
  payment_id   INT REFERENCES payments(id),
  tx_hash      TEXT,
  note         TEXT,
  actor        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ledger_entries_account ON ledger_entries (account, currency);
`,
  },
  {
    version: 7,
    sql: `
-- Client portal (my.<domain>). Customers sign in with a code sent to their phone or email, with Google,
-- or with their Telegram account (the browser asks, the bot confirms). Either way the browser gets a session cookie.
-- Only hashes of tokens are stored.
CREATE TABLE portal_logins (
  id          SERIAL PRIMARY KEY,
  kind        TEXT NOT NULL,                   -- confirm (browser waits, bot approves) | link (bot-issued one-time link)
  token_hash  TEXT NOT NULL UNIQUE,            -- in the t.me start link (confirm) or the portal URL (link)
  poll_hash   TEXT,                            -- secret only the browser that asked knows (confirm)
  code        TEXT,                            -- short code shown in both places, to compare
  user_id     INT REFERENCES users(id),
  status      TEXT NOT NULL DEFAULT 'pending', -- pending | approved | denied | used
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL
);

CREATE TABLE portal_sessions (
  id          SERIAL PRIMARY KEY,
  token_hash  TEXT NOT NULL UNIQUE,
  user_id     INT NOT NULL REFERENCES users(id),
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX portal_sessions_user ON portal_sessions (user_id);

-- Verified email (emailed code or Google), for website accounts.
ALTER TABLE users ADD COLUMN email TEXT;
CREATE INDEX users_email ON users (lower(email));

-- One-time sign-in codes sent by SMS or email. Only a hash of the code is kept.
CREATE TABLE portal_codes (
  id          SERIAL PRIMARY KEY,
  channel     TEXT NOT NULL,                   -- phone | email
  address     TEXT NOT NULL,                   -- normalized: digits with country code, or lower-case email
  code_hash   TEXT NOT NULL,
  attempts    INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ
);
CREATE INDEX portal_codes_address ON portal_codes (channel, address, created_at);

-- Things the website did that the bot has to tell someone about on Telegram
-- (the bot and the website are separate processes). The bot polls and marks them sent.
CREATE TABLE outbox (
  id         SERIAL PRIMARY KEY,
  kind       TEXT NOT NULL,                    -- order_event | customer_message
  payload    JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at    TIMESTAMPTZ
);
CREATE INDEX outbox_unsent ON outbox (id) WHERE sent_at IS NULL;
`,
  },
  {
    version: 8,
    sql: `
-- Paychi Wallet: one balance per customer and currency, shared by every Paychi product
-- (Paychi, Cashchi, Waychi, Subchi, Hesabchi, Shopchi) and every client (bot, website, app).
-- balance_minor is what the customer can spend. demo_minor is the part of it that came from demo
-- (test) top-ups: it can pay test orders but is never paid out and never booked in the ledger.
-- held_minor is money waiting to be paid out (cash-out requested, not sent yet).
CREATE TABLE wallets (
  user_id        INT NOT NULL REFERENCES users(id),
  currency       TEXT NOT NULL,
  balance_minor  BIGINT NOT NULL DEFAULT 0 CHECK (balance_minor >= 0),
  demo_minor     BIGINT NOT NULL DEFAULT 0 CHECK (demo_minor >= 0 AND demo_minor <= balance_minor),
  held_minor     BIGINT NOT NULL DEFAULT 0 CHECK (held_minor >= 0),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, currency)
);

-- Every change to a wallet, as the customer sees it. Real money also has ledger entries.
CREATE TABLE wallet_txns (
  id            SERIAL PRIMARY KEY,
  ref           TEXT NOT NULL UNIQUE,            -- WL-XXXXXX
  user_id       INT NOT NULL REFERENCES users(id),
  currency      TEXT NOT NULL,
  amount_minor  BIGINT NOT NULL,                 -- positive in, negative out
  demo_minor    BIGINT NOT NULL DEFAULT 0,       -- demo part of amount_minor, same sign
  kind          TEXT NOT NULL,                   -- topup | spend | refund | payout | payout_return | demo_reset
  product       TEXT NOT NULL DEFAULT 'paychi',  -- which Paychi product moved the money
  order_id      INT REFERENCES orders(id),
  payment_id    INT REFERENCES payments(id),
  payout_id     INT,
  idem_key      TEXT UNIQUE,                     -- the same event never moves money twice
  note          TEXT,
  actor         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX wallet_txns_user ON wallet_txns (user_id, id);

-- Cash-out: money leaving a wallet to the customer's own bank card or IBAN (sheba).
CREATE TABLE payouts (
  id            SERIAL PRIMARY KEY,
  ref           TEXT NOT NULL UNIQUE,            -- CO-XXXXXX
  user_id       INT NOT NULL REFERENCES users(id),
  product       TEXT NOT NULL DEFAULT 'paychi',
  currency      TEXT NOT NULL,
  amount_minor  BIGINT NOT NULL CHECK (amount_minor > 0),
  destination   TEXT NOT NULL,                   -- 16-digit card or IR + 24 digits
  holder        TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending', -- pending | sent | rejected | cancelled
  source        TEXT,                            -- ledger account the money left from (card:mellat1, exchange, ...)
  bank_ref      TEXT,
  note          TEXT,
  operator_id   INT REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at       TIMESTAMPTZ
);
CREATE INDEX payouts_status ON payouts (status, id);
CREATE INDEX payouts_user ON payouts (user_id, id);
CREATE INDEX payments_user_purpose ON payments (user_id, purpose, status);
`,
  },
  {
    version: 9,
    sql: `
-- Brands: the identity behind a product (Spotify, ChatGPT, ...), with its colour and a .png icon.
-- A product shows in the popular section only when its brand has an icon.
CREATE TABLE brands (
  id          SERIAL PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name_en     TEXT NOT NULL,
  name_fa     TEXT NOT NULL,
  color       TEXT NOT NULL DEFAULT '#0500FF',
  icon        TEXT,                              -- path of a .png served by the website, e.g. brands/spotify.png
  hosts       TEXT[] NOT NULL DEFAULT '{}',       -- sites of the brand, to link products automatically
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE products ADD COLUMN brand_id INT REFERENCES brands(id);
`,
  },
  {
    version: 10,
    sql: `
-- The brand's real logo, fetched from a logo API by its site and kept here (refreshed monthly).
ALTER TABLE brands ADD COLUMN logo_png BYTEA, ADD COLUMN logo_source TEXT, ADD COLUMN logo_fetched_at TIMESTAMPTZ;
`,
  },
  {
    version: 11,
    sql: `
-- The books: every real purchase with its exact currency, rate, income and profit split.
CREATE TABLE finance_entries (
  id             SERIAL PRIMARY KEY,
  ref            TEXT NOT NULL UNIQUE,            -- FN-XXXXXX
  order_id       INT REFERENCES orders(id) ON DELETE SET NULL, -- null: bought outside the bot
  kind           TEXT NOT NULL,                   -- sale | expense
  occurred_on    DATE NOT NULL,
  customer       TEXT,
  title          TEXT NOT NULL,
  qty            INT NOT NULL CHECK (qty > 0),
  currency       TEXT NOT NULL,
  unit_minor     BIGINT NOT NULL,
  fee_minor      BIGINT NOT NULL DEFAULT 0,
  total_minor    BIGINT NOT NULL,                 -- qty * unit + fee
  rate           NUMERIC NOT NULL,                -- rials per 1 unit of currency
  rate_source    TEXT NOT NULL,                   -- exact | live | estimated
  cost_rials     BIGINT NOT NULL,
  received_rials BIGINT,                          -- null while the customer hasn't paid
  shares         JSONB NOT NULL,                  -- profit split as it was when recorded
  paid_from      TEXT,
  route          TEXT,
  receipt_no     TEXT,
  receive_method TEXT,
  receive_ref    TEXT,
  note           TEXT,
  created_by     INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at      TIMESTAMPTZ
);
CREATE UNIQUE INDEX finance_entries_order ON finance_entries (order_id) WHERE voided_at IS NULL;
CREATE INDEX finance_entries_day ON finance_entries (occurred_on);
CREATE TABLE finance_settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,                      -- partners, usual profit percent
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`,
  },
];

export async function migrate(db: Db): Promise<number[]> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version INT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const { rows } = await db.query<{ version: number }>('SELECT version FROM schema_migrations');
  const done = new Set(rows.map(r => Number(r.version)));
  const applied: number[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.version)) continue;
    await db.transaction(async tx => {
      for (const stmt of m.sql.split(/;\s*\n/).map(s => s.trim()).filter(Boolean)) await tx.query(stmt);
      await tx.query('INSERT INTO schema_migrations (version) VALUES ($1)', [m.version]);
    });
    applied.push(m.version);
  }
  return applied;
}
