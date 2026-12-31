import type { Db, Queryable } from '../db/db.ts';
import { toBrand, toCategory, toProduct, toVariant } from '../mappers.ts';
import type { Brand, Category, Order, Product, Variant } from '../types.ts';
import { hostMatches, rootDomain } from '../links.ts';
import { planSourceFor } from '../pricing/sources.ts';
import { PaychiError } from '../errors.ts';
import { fetchBrandLogo, type LogoFetch } from '../brand-logos.ts';
import type { PaychiConfig } from '../config.ts';

/** Joins the product's brand and keeps only those with a .png icon. */
const WITH_ICON = "JOIN brands b ON b.id = p.brand_id AND b.icon LIKE '%.png'";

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
    const { rows } = await this.db.query('SELECT * FROM products WHERE active AND times_ordered > 0 ORDER BY times_ordered DESC, id LIMIT $1', [limit]);
    return rows.map(toProduct);
  }

  /**
   * The popular section customers see: pinned products first (in admin order), then the rest by
   * popularity. Only products whose brand has a .png icon are listed.
   */
  async storefront(limit = 50): Promise<Product[]> {
    const { rows } = await this.db.query(
      `SELECT p.* FROM products p ${WITH_ICON}
       WHERE p.active AND p.times_ordered > 0 ORDER BY p.featured DESC, CASE WHEN p.featured THEN p.sort END, p.times_ordered DESC, p.id LIMIT $1`,
      [limit],
    );
    return rows.map(toProduct);
  }

  /** Pinned products only, for the first screen. */
  async featured(limit = 8): Promise<Product[]> {
    const { rows } = await this.db.query(`SELECT p.* FROM products p ${WITH_ICON} WHERE p.active AND p.featured AND p.times_ordered > 0 ORDER BY p.sort, p.id LIMIT $1`, [limit]);
    return rows.map(toProduct);
  }

  /** Every product, hidden ones included, for the admin list. */
  async all(): Promise<Product[]> {
    const { rows } = await this.db.query('SELECT * FROM products ORDER BY featured DESC, CASE WHEN featured THEN sort END, times_ordered DESC, id');
    return rows.map(toProduct);
  }

  async setFeatured(productId: number, featured: boolean): Promise<void> {
    // The popular section always shows the brand's icon, so a product needs one to be pinned.
    if (featured && !(await this.brandOf(productId))?.icon?.endsWith('.png')) throw new PaychiError('brand_icon_required', String(productId));
    await this.db.query(
      `UPDATE products SET featured = $2,
         sort = CASE WHEN $2 THEN (SELECT COALESCE(MAX(sort), 0) + 1 FROM products WHERE featured) ELSE 0 END
       WHERE id = $1`,
      [productId, featured],
    );
  }

  /** Moves a pinned product one place up (-1) or down (+1). */
  async move(productId: number, direction: -1 | 1): Promise<void> {
    const list = await this.featured(1000);
    const i = list.findIndex(p => p.id === productId);
    const j = i + direction;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j]!, list[i]!];
    for (const [k, p] of list.entries()) await this.db.query('UPDATE products SET sort = $2 WHERE id = $1', [p.id, k + 1]);
  }

  async brands(): Promise<Brand[]> {
    const { rows } = await this.db.query('SELECT * FROM brands ORDER BY name_en');
    return rows.map(toBrand);
  }

  /** Brands by id, for showing icons next to a list of products. */
  async brandMap(): Promise<Map<number, Brand>> {
    return new Map((await this.brands()).map(b => [b.id, b]));
  }

  async brandOf(productId: number): Promise<Brand | null> {
    const { rows } = await this.db.query('SELECT b.* FROM brands b JOIN products p ON p.brand_id = b.id WHERE p.id = $1', [productId]);
    return rows[0] ? toBrand(rows[0]) : null;
  }

  /**
   * The brand's real logo: from the database, or fetched from a logo API (see brand-logos.ts)
   * and stored. Null when no API has one; a miss is retried after a day, a logo refreshed after 30.
   */
  async brandLogo(slug: string, opts: { token?: string | null; fetch?: LogoFetch } = {}): Promise<{ png: Uint8Array; source: string } | null> {
    const { rows } = await this.db.query<{ hosts: string[]; logo_png: Uint8Array | null; logo_source: string | null; age_days: number | null }>(
      `SELECT hosts, logo_png, logo_source, EXTRACT(EPOCH FROM now() - logo_fetched_at) / 86400 AS age_days FROM brands WHERE slug = $1`, [slug]);
    const b = rows[0];
    if (!b) return null;
    const age = b.age_days === null ? null : Number(b.age_days);
    if (age !== null && (b.logo_png ? age < 30 : age < 1)) return b.logo_png ? { png: new Uint8Array(b.logo_png), source: b.logo_source ?? '' } : null;
    const got = await fetchBrandLogo(b.hosts, opts);
    if (got || !b.logo_png) {
      await this.db.query('UPDATE brands SET logo_png = $2, logo_source = $3, logo_fetched_at = now() WHERE slug = $1', [slug, got?.png ?? null, got?.source ?? null]);
    } else {
      // Refresh failed: keep the old logo and try again in a day.
      await this.db.query(`UPDATE brands SET logo_fetched_at = now() - interval '29 days' WHERE slug = $1`, [slug]);
    }
    return got ?? (b.logo_png ? { png: new Uint8Array(b.logo_png), source: b.logo_source ?? '' } : null);
  }

  async setBrand(productId: number, brandSlug: string | null): Promise<void> {
    const { rows } = brandSlug ? await this.db.query<{ id: number }>('SELECT id FROM brands WHERE slug = $1', [brandSlug]) : { rows: [] };
    if (brandSlug && !rows[0]) throw new PaychiError('not_found', brandSlug);
    await this.db.query('UPDATE products SET brand_id = $2 WHERE id = $1', [productId, rows[0]?.id ?? null]);
  }

  async rename(productId: number, nameEn: string, nameFa: string): Promise<void> {
    if (!nameEn.trim() || !nameFa.trim()) throw new PaychiError('invalid_input', 'both names required');
    await this.db.query('UPDATE products SET name_en = $2, name_fa = $3 WHERE id = $1', [productId, nameEn.trim().slice(0, 80), nameFa.trim().slice(0, 80)]);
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

  /** Saves a plan price for a product; verified plans are quoted to customers without waiting for an operator. */
  async upsertPlan(productId: number, name: string, amountMinor: number, currency: string, verified: boolean, q: Queryable = this.db): Promise<number> {
    const { rows } = await q.query<{ id: number }>('SELECT id FROM product_variants WHERE product_id = $1 AND lower(label_en) = lower($2)', [productId, name]);
    if (rows[0]) {
      await q.query(
        `UPDATE product_variants SET amount_minor = $2, currency = $3, active = true,
           verified_at = CASE WHEN $4::boolean THEN now() ELSE verified_at END WHERE id = $1`,
        [rows[0].id, amountMinor, currency, verified],
      );
      return rows[0].id;
    }
    const ins = await q.query<{ id: number }>(
      `INSERT INTO product_variants (product_id, label_en, label_fa, amount_minor, currency, verified_at)
       VALUES ($1, $2, $2, $3, $4, CASE WHEN $5::boolean THEN now() END) RETURNING id`,
      [productId, name.slice(0, 60), amountMinor, currency, verified],
    );
    return ins.rows[0]!.id;
  }

  async deactivatePlan(variantId: number): Promise<void> {
    await this.db.query('UPDATE product_variants SET active = false, verified_at = NULL WHERE id = $1', [variantId]);
  }

  /** Verified plans for the site a link points to. */
  async verifiedPlansForHost(host: string): Promise<Variant[]> {
    const p = await this.matchHost(host);
    if (!p) return [];
    return (await this.variants(p.id)).filter(v => v.verified && v.amountMinor && v.currency);
  }

  /**
   * Called when an order completes. The product's popularity goes up (it is
   * created for a new site), and the plan and price we actually paid become a
   * verified plan for the next customer.
   */
  async recordCompletion(order: Order, q: Queryable): Promise<number | null> {
    const productId = await this.bumpForCompletion(order, q);
    if (productId && order.planName && order.itemAmountMinor && order.itemCurrency) {
      await this.upsertPlan(productId, order.planName, order.itemAmountMinor, order.itemCurrency, true, q);
    }
    return productId;
  }

  private async bumpForCompletion(order: Order, q: Queryable): Promise<number | null> {
    if (order.productId) {
      await q.query('UPDATE products SET times_ordered = times_ordered + 1 WHERE id = $1', [order.productId]);
      return order.productId;
    }
    if (order.kind !== 'custom' || !this.config.catalog.autoPromote || !order.merchantHost) return null;
    const id = await this.productForHost(order.merchantHost, q);
    await q.query('UPDATE products SET times_ordered = times_ordered + 1 WHERE id = $1', [id]);
    return id;
  }

  /**
   * The product for a site, created if needed. A new product stays out of the
   * customer list until an order for it has been paid (times_ordered > 0).
   */
  async productForHost(host: string, q: Queryable = this.db): Promise<number> {
    const existing = await this.matchHost(host, q);
    if (existing) return existing.id;
    // Sites with several domains (chatgpt.com, openai.com) share one product, so an approved price covers them all.
    const domains = planSourceFor(host)?.domains ?? [rootDomain(host)];
    const domain = domains[0]!;
    const category = this.config.catalog.promotedCategory;
    await q.query(
      `INSERT INTO categories (id, name_en, name_fa, sort) VALUES ($1, $1, $1, 100) ON CONFLICT (id) DO NOTHING`,
      [category],
    );
    const { rows } = await q.query(
      `INSERT INTO products (slug, category_id, name_en, name_fa, description_en, description_fa, merchant_hosts, source, active, times_ordered)
       VALUES ($1, $2, $3, $3, $4, $5, $6, 'promoted', $7, 0)
       ON CONFLICT (slug) DO UPDATE SET slug = EXCLUDED.slug
       RETURNING id`,
      [
        'auto-' + domain.replace(/[^a-z0-9]+/g, '-'),
        category,
        domain,
        `Payments on ${domain}. Pick a plan or send the link to what you want.`,
        `پرداخت در ${domain}. یک پلن را انتخاب کنید یا لینک موردنظرتان را بفرستید.`,
        domains,
        this.config.catalog.autoPublish,
      ],
    );
    const id = rows[0]!.id as number;
    // Known brand for this site (spotify.com -> Spotify): link it, so the product can show its icon.
    await q.query(
      `UPDATE products SET brand_id = (
         SELECT b.id FROM brands b WHERE EXISTS (
           SELECT 1 FROM unnest(b.hosts) d, unnest($2::text[]) h WHERE h = d OR h LIKE '%.' || d)
         ORDER BY b.id LIMIT 1)
       WHERE id = $1 AND brand_id IS NULL`,
      [id, domains],
    );
    return id;
  }
}
