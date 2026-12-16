import type { Db } from './db.ts';
import type { Paychi } from '../paychi.ts';
import { newOrderRef } from '../ref.ts';
import { seedBrands } from './brands.ts';

/**
 * Demo data: about 100 completed orders from made-up customers (users.platform = 'demo')
 * for 12 popular services, each with its usual plans saved as estimates (≈, not confirmed),
 * so the bot's service grid and plan lists look like a running shop while an operator still
 * confirms every price before a real customer pays. Prices are typical US list prices.
 * Existing plans are never overwritten. removeDemoData() takes it all back out.
 */
type DemoPlan = [name: string, usd: number];
const SERVICES: { host: string; en: string; fa: string; count: number; plans: DemoPlan[] }[] = [
  { host: 'chatgpt.com', en: 'ChatGPT', fa: 'ChatGPT', count: 14, plans: [['Go · monthly', 8], ['Plus · monthly', 20], ['Pro · monthly', 200]] },
  { host: 'claude.ai', en: 'Claude', fa: 'Claude', count: 13, plans: [['Pro · monthly', 20], ['Max 5x · monthly', 100], ['Max 20x · monthly', 200]] },
  { host: 'elevenlabs.io', en: 'ElevenLabs', fa: 'ElevenLabs', count: 12, plans: [['Starter · monthly', 6], ['Creator · monthly', 22], ['Pro · monthly', 99]] },
  { host: 'spotify.com', en: 'Spotify', fa: 'Spotify', count: 11, plans: [['Individual · monthly', 12.99], ['Student · monthly', 6.99], ['Duo · monthly', 18.99], ['Family · monthly', 21.99]] },
  { host: 'soundcloud.com', en: 'SoundCloud', fa: 'SoundCloud', count: 10, plans: [['Go · monthly', 5.99], ['Go+ · monthly', 14.99], ['Artist · monthly', 7.49], ['Artist Pro · monthly', 18.99]] },
  { host: 'higgsfield.ai', en: 'Higgsfield', fa: 'Higgsfield', count: 9, plans: [['Basic · monthly', 9], ['Pro · monthly', 29], ['Ultimate · monthly', 49]] },
  { host: 'steampowered.com', en: 'Steam', fa: 'Steam', count: 8, plans: [['Wallet $10', 10], ['Wallet $25', 25], ['Wallet $50', 50], ['Wallet $100', 100]] },
  { host: 'playstation.com', en: 'PlayStation', fa: 'PlayStation', count: 7, plans: [['PS Plus Essential · monthly', 10.99], ['PSN card $25', 25], ['PSN card $50', 50]] },
  { host: 'xbox.com', en: 'Xbox', fa: 'Xbox', count: 6, plans: [['Game Pass Essential · monthly', 9.99], ['Game Pass Premium · monthly', 14.99], ['Game Pass Ultimate · monthly', 29.99]] },
  { host: 'telegram.org', en: 'Telegram Premium', fa: 'تلگرام پریمیوم', count: 5, plans: [['Premium · monthly', 4.99], ['Premium · yearly', 35.99]] },
  { host: 'discord.com', en: 'Discord Nitro', fa: 'دیسکورد نیترو', count: 4, plans: [['Nitro Basic · monthly', 2.99], ['Nitro · monthly', 9.99]] },
  { host: 'netflix.com', en: 'Netflix', fa: 'نتفلیکس', count: 3, plans: [['Standard with ads · monthly', 8.99], ['Standard · monthly', 19.99], ['Premium · monthly', 26.99]] },
];
export const DEMO_MARK = '[demo data]';
const DEMO_VARIANTS_KEY = 'demo:variants';

export async function hasDemoData(db: Db): Promise<boolean> {
  const { rows } = await db.query<{ n: string }>(`SELECT count(*) AS n FROM users WHERE platform = 'demo'`);
  return Number(rows[0]?.n ?? 0) > 0;
}

export async function seedDemoData(paychi: Paychi, opts: { users?: number; daysBack?: number } = {}): Promise<{ orders: number; products: number }> {
  const db = paychi.db;
  if (await hasDemoData(db)) throw new Error('Demo data is already loaded. Remove it first.');
  await seedBrands(db); // so the demo services get their brand and icon
  const nUsers = opts.users ?? 30, days = opts.daysBack ?? 60;
  const users: number[] = [];
  for (let i = 1; i <= nUsers; i++) {
    const u = await paychi.users.upsert({ platform: 'demo', platformUserId: `demo-${i}`, displayName: `Demo customer ${i}` });
    users.push(u.id);
  }
  let orders = 0;
  const createdVariants: number[] = [];
  for (const s of SERVICES) {
    const productId = await paychi.catalog.productForHost(s.host);
    // Auto-created products are named after the domain; give the demo ones readable names, and show them.
    await db.query(`UPDATE products SET name_en = $2, name_fa = $3, active = true WHERE id = $1 AND (name_en = $4 OR source = 'promoted')`,
      [productId, s.en, s.fa, s.host]);
    const variants: { id: number; name: string; minor: number }[] = [];
    for (const [name, usd] of s.plans) {
      const minor = Math.round(usd * 100);
      // Keep any plan an operator already saved; only add the missing ones, as estimates.
      const { rows } = await db.query<{ id: number; amount_minor: number | null }>(
        'SELECT id, amount_minor FROM product_variants WHERE product_id = $1 AND lower(label_en) = lower($2)', [productId, name]);
      if (rows[0]) { variants.push({ id: rows[0].id, name, minor: rows[0].amount_minor ?? minor }); continue; }
      const id = await paychi.catalog.upsertPlan(productId, name, minor, 'USD', false);
      createdVariants.push(id);
      variants.push({ id, name, minor });
    }
    for (let i = 0; i < s.count; i++) {
      const v = variants[i % variants.length]!;
      const q = await paychi.orders.preview(v.minor, 'USD');
      const when = new Date(Date.now() - Math.floor(((i * 7919 + s.count * 104729) % (days * 24)) * 3_600_000));
      await db.query(
        `INSERT INTO orders (ref, user_id, kind, status, product_id, variant_id, plan_name, title, link, details, merchant_host,
           item_amount_minor, item_currency, fee_minor, total_minor, delivery_note, created_at, updated_at)
         VALUES ($1, $2, 'custom', 'completed', $3, $4, $5, $6, $7, $8, $9, $10, 'USD', $11, $12, $13, $14, $14)`,
        [newOrderRef(), users[(orders * 13) % users.length], productId, v.id, v.name, `${s.en} · ${v.name}`, `https://${s.host}`,
          `${DEMO_MARK} ${s.en}`, s.host, v.minor, q.feeMinor, q.totalMinor, DEMO_MARK, when],
      );
      orders++;
    }
    await db.query('UPDATE products SET times_ordered = times_ordered + $2 WHERE id = $1', [productId, s.count]);
  }
  // Remember which plans the demo added, so removal deletes only those.
  await db.query(
    `INSERT INTO kv_sessions (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [DEMO_VARIANTS_KEY, JSON.stringify(createdVariants)]);
  return { orders, products: SERVICES.length };
}

export async function removeDemoData(db: Db): Promise<{ orders: number }> {
  return db.transaction(async tx => {
    const { rows } = await tx.query<{ product_id: number; n: string }>(
      `SELECT o.product_id, count(*) AS n FROM orders o JOIN users u ON u.id = o.user_id WHERE u.platform = 'demo' AND o.status = 'completed' AND o.product_id IS NOT NULL GROUP BY o.product_id`);
    for (const r of rows) await tx.query('UPDATE products SET times_ordered = GREATEST(0, times_ordered - $2) WHERE id = $1', [r.product_id, Number(r.n)]);
    const { rows: gone } = await tx.query(`DELETE FROM orders WHERE user_id IN (SELECT id FROM users WHERE platform = 'demo') RETURNING id`);
    await tx.query(`DELETE FROM users WHERE platform = 'demo'`);
    // Plans the demo added: delete them, or hide them if a real order points at one.
    const { rows: kv } = await tx.query<{ value: number[] }>('SELECT value FROM kv_sessions WHERE key = $1', [DEMO_VARIANTS_KEY]);
    const ids = (kv[0]?.value ?? []).filter(n => Number.isSafeInteger(n));
    if (ids.length) {
      await tx.query('UPDATE product_variants SET active = false WHERE id = ANY($1::int[]) AND EXISTS (SELECT 1 FROM orders o WHERE o.variant_id = product_variants.id)', [ids]);
      await tx.query('DELETE FROM product_variants WHERE id = ANY($1::int[]) AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.variant_id = product_variants.id)', [ids]);
    }
    await tx.query('DELETE FROM kv_sessions WHERE key = $1', [DEMO_VARIANTS_KEY]);
    return { orders: gone.length };
  });
}
