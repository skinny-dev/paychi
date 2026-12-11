import type { Db, Queryable } from '../db/db.ts';
import { toCategory, toProduct, toVariant } from '../mappers.ts';
import type { Category, Order, Product, Variant } from '../types.ts';
import { hostMatches, rootDomain } from '../links.ts';
import { PaychiError } from '../errors.ts';
import type { PaychiConfig } from '../config.ts';

export class CatalogService {
  constructor(private db: Db, private config: PaychiConfig) {}

  async categories(): Promise<Category[]> {
    const { rows } = await this.db.query(
      `SELECT c.* FROM categories c
       WHERE EXISTS (SELECT 1 FROM products p WHERE p.category_id = c.id AND p.active)
       ORDER BY c.sort, c.id`,
    );
    return rows.map(toCategory);
  }

  async products(categoryId?: string, opts: { includeInactive?: boolean } = {}): Promise<Product[]> {
    const { rows } = await this.db.query(
      `SELECT * FROM products
       WHERE ($1::text IS NULL OR category_id = $1) AND ($2 OR active)
       ORDER BY times_ordered DESC, id`,
      [categoryId ?? null, !!opts.includeInactive],
    );
    return rows.map(toProduct);
  }

  async popular(limit = 8): Promise<Product[]> {
    const { rows } = await this.db.query('SELECT * FROM products WHERE active ORDER BY times_ordered DESC, id LIMIT $1', [limit]);
    return rows.map(toProduct);
  }

  async product(id: number): Promise<Product> {
    const { rows } = await this.db.query('SELECT * FROM products WHERE id = $1', [id]);
    if (!rows[0]) throw new PaychiError('not_found', `product ${id}`);
    return toProduct(rows[0]);
  }

  async variants(productId: number): Promise<Variant[]> {
    const { rows } = await this.db.query('SELECT * FROM product_variants WHERE product_id = $1 AND active ORDER BY sort, id', [productId]);
    return rows.map(toVariant);
  }

  async variant(id: number): Promise<Variant> {
    const { rows } = await this.db.query('SELECT * FROM product_variants WHERE id = $1', [id]);
    if (!rows[0]) throw new PaychiError('not_found', `variant ${id}`);
    return toVariant(rows[0]);
  }

  async setActive(productId: number, active: boolean): Promise<void> {
    await this.db.query('UPDATE products SET active = $2 WHERE id = $1', [productId, active]);
  }

  /** Product whose merchant domains cover this host, if any. */
  async matchHost(host: string, q: Queryable = this.db): Promise<Product | null> {
    const { rows } = await q.query('SELECT * FROM products ORDER BY active DESC, times_ordered DESC');
    const hit = rows.map(toProduct).find(p => p.merchantHosts.some(d => hostMatches(host, d)));
    return hit ?? null;
  }

  /**
   * Called when an order completes. Catalog orders bump their product's
   * popularity; custom orders become (or bump) a catalog entry for the merchant.
   */
  async recordCompletion(order: Order, q: Queryable): Promise<number | null> {
    if (order.productId) {
      await q.query('UPDATE products SET times_ordered = times_ordered + 1 WHERE id = $1', [order.productId]);
      return order.kind === 'custom' ? order.productId : null;
    }
    if (order.kind !== 'custom' || !this.config.catalog.autoPromote || !order.merchantHost) return null;

    const domain = rootDomain(order.merchantHost);
    const existing = await this.matchHost(order.merchantHost, q);
    if (existing) {
      await q.query('UPDATE products SET times_ordered = times_ordered + 1 WHERE id = $1', [existing.id]);
      return existing.id;
    }
    const category = this.config.catalog.promotedCategory;
    await q.query(
      `INSERT INTO categories (id, name_en, name_fa, sort) VALUES ($1, $1, $1, 100) ON CONFLICT (id) DO NOTHING`,
      [category],
    );
    const { rows } = await q.query(
      `INSERT INTO products (slug, category_id, name_en, name_fa, description_en, description_fa, merchant_hosts, source, active, times_ordered)
       VALUES ($1, $2, $3, $3, $4, $5, $6, 'promoted', $7, 1)
       ON CONFLICT (slug) DO UPDATE SET times_ordered = products.times_ordered + 1
       RETURNING id`,
      [
        'auto-' + domain.replace(/[^a-z0-9]+/g, '-'),
        category,
        domain,
        `Payments on ${domain}. Send the link to what you want and we will quote it.`,
        `پرداخت در ${domain}. لینک موردنظرتان را بفرستید تا قیمت را اعلام کنیم.`,
        [domain],
        this.config.catalog.autoPublish,
      ],
    );
    return rows[0]!.id as number;
  }
}
