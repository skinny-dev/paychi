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
