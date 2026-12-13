import type { Db } from './db.ts';
import type { Paychi } from '../paychi.ts';
import { newOrderRef } from '../ref.ts';

/**
 * Demo data: about 100 completed orders from made-up customers (users.platform = 'demo'),
 * so the bot menu and website show popular services before real orders exist.
 * Orders carry no plan name, so no prices become "confirmed" for real customers.
 * removeDemoData() takes it all back out.
 */
const SERVICES: { host: string; en: string; fa: string; count: number; prices: number[] }[] = [
  { host: 'chatgpt.com', en: 'ChatGPT', fa: 'چت‌جی‌پی‌تی', count: 28, prices: [2000] },
  { host: 'claude.ai', en: 'Claude', fa: 'کلاد', count: 24, prices: [2000, 10000] },
  { host: 'spotify.com', en: 'Spotify', fa: 'اسپاتیفای', count: 16, prices: [1199, 1999] },
  { host: 'netflix.com', en: 'Netflix', fa: 'نتفلیکس', count: 9, prices: [1549, 2299] },
  { host: 'midjourney.com', en: 'Midjourney', fa: 'میدجرنی', count: 7, prices: [1000, 3000] },
  { host: 'cursor.com', en: 'Cursor', fa: 'کرسر', count: 6, prices: [2000] },
  { host: 'canva.com', en: 'Canva', fa: 'کانوا', count: 5, prices: [1500] },
  { host: 'github.com', en: 'GitHub Copilot', fa: 'گیت‌هاب کوپایلت', count: 5, prices: [1000] },
];
export const DEMO_MARK = '[demo data]';

export async function hasDemoData(db: Db): Promise<boolean> {
  const { rows } = await db.query<{ n: string }>(`SELECT count(*) AS n FROM users WHERE platform = 'demo'`);
  return Number(rows[0]?.n ?? 0) > 0;
}

export async function seedDemoData(paychi: Paychi, opts: { users?: number; daysBack?: number } = {}): Promise<{ orders: number; products: number }> {
  const db = paychi.db;
  if (await hasDemoData(db)) throw new Error('Demo data is already loaded. Remove it first.');
  const nUsers = opts.users ?? 30, days = opts.daysBack ?? 60;
  const users: number[] = [];
  for (let i = 1; i <= nUsers; i++) {
    const u = await paychi.users.upsert({ platform: 'demo', platformUserId: `demo-${i}`, displayName: `Demo customer ${i}` });
    users.push(u.id);
  }
  let orders = 0;
  for (const s of SERVICES) {
    const productId = await paychi.catalog.productForHost(s.host);
    // Auto-created products are named after the domain; give the demo ones readable names, and show them.
    await db.query(`UPDATE products SET name_en = $2, name_fa = $3, active = true WHERE id = $1 AND (name_en = $4 OR source = 'promoted')`,
      [productId, s.en, s.fa, s.host]);
    for (let i = 0; i < s.count; i++) {
      const price = s.prices[i % s.prices.length]!;
      const q = await paychi.orders.preview(price, 'USD');
      const when = new Date(Date.now() - Math.floor(((i * 7919 + s.count * 104729) % (days * 24)) * 3_600_000));
      await db.query(
        `INSERT INTO orders (ref, user_id, kind, status, product_id, title, link, details, merchant_host,
           item_amount_minor, item_currency, fee_minor, total_minor, delivery_note, created_at, updated_at)
         VALUES ($1, $2, 'custom', 'completed', $3, $4, $5, $6, $7, $8, 'USD', $9, $10, $11, $12, $12)`,
        [newOrderRef(), users[(orders * 13) % users.length], productId, s.en, `https://${s.host}`, `${DEMO_MARK} ${s.en}`, s.host,
          price, q.feeMinor, q.totalMinor, DEMO_MARK, when],
      );
      orders++;
    }
    await db.query('UPDATE products SET times_ordered = times_ordered + $2 WHERE id = $1', [productId, s.count]);
  }
  return { orders, products: SERVICES.length };
}

export async function removeDemoData(db: Db): Promise<{ orders: number }> {
  return db.transaction(async tx => {
    const { rows } = await tx.query<{ product_id: number; n: string }>(
      `SELECT o.product_id, count(*) AS n FROM orders o JOIN users u ON u.id = o.user_id WHERE u.platform = 'demo' AND o.status = 'completed' AND o.product_id IS NOT NULL GROUP BY o.product_id`);
    for (const r of rows) await tx.query('UPDATE products SET times_ordered = GREATEST(0, times_ordered - $2) WHERE id = $1', [r.product_id, Number(r.n)]);
    const { rows: gone } = await tx.query(`DELETE FROM orders WHERE user_id IN (SELECT id FROM users WHERE platform = 'demo') RETURNING id`);
    await tx.query(`DELETE FROM users WHERE platform = 'demo'`);
    return { orders: gone.length };
  });
}
