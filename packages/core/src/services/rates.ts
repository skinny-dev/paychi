import type { Db } from '../db/db.ts';
import type { RateLookup } from '../fees.ts';
import { normalizeCurrency } from '../money.ts';
import { PaychiError } from '../errors.ts';
import type { PaychiConfig } from '../config.ts';
import { readSource, type FxFetch } from '../fx-sources.ts';

export interface RefreshResult { pair: string; rate?: number; source?: string; skipped?: string }

export interface FxRate { base: string; quote: string; rate: number; updatedAt: Date; updatedBy: string | null }

export class RateService {
  constructor(private db: Db) {}

  /** rate = how many `quote` per 1 `base`, e.g. USD/IRR = 1,000,000. */
  async set(base: string, quote: string, rate: number, updatedBy: string): Promise<void> {
    if (!(rate > 0) || !Number.isFinite(rate)) throw new PaychiError('invalid_input', 'rate must be positive');
    await this.db.query(
      `INSERT INTO fx_rates (base, quote, rate, updated_by, updated_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (base, quote) DO UPDATE SET rate = EXCLUDED.rate, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [normalizeCurrency(base), normalizeCurrency(quote), rate, updatedBy],
    );
  }

  async list(): Promise<FxRate[]> {
    const { rows } = await this.db.query<any>('SELECT * FROM fx_rates ORDER BY base, quote');
    return rows.map(r => ({ base: r.base, quote: r.quote, rate: Number(r.rate), updatedAt: new Date(r.updated_at), updatedBy: r.updated_by }));
  }

  /** Snapshot of all rates as a synchronous lookup. Falls back to the inverse pair. */
  async lookup(): Promise<RateLookup> {
    const map = new Map((await this.list()).map(r => [`${r.base}/${r.quote}`, r.rate]));
    return (from, to) => {
      if (from === to) return 1;
      const direct = map.get(`${from}/${to}`);
      if (direct !== undefined) return direct;
      const inverse = map.get(`${to}/${from}`);
      if (inverse !== undefined) return 1 / inverse;
      // Cross through rial, e.g. EUR->USD = EUR/IRR / USD/IRR.
      const a = map.get(`${from}/IRR`), b = map.get(`${to}/IRR`);
      return a !== undefined && b !== undefined ? a / b : undefined;
    };
  }

  /** Pulls fresh rates from the configured free sources. Safe to call on a timer. */
  async refresh(config: PaychiConfig, get?: FxFetch): Promise<RefreshResult[]> {
    const current = new Map((await this.list()).map(r => [`${r.base}/${r.quote}`, r.rate]));
    const tgjuCache = new Map();
    const results: RefreshResult[] = [];
    for (const p of config.fx.pairs) {
      const pair = `${p.base}/${p.quote}`;
      let done = false;
      for (const source of p.sources) {
        let rate: number | null = null;
        try { rate = await readSource(source, get, tgjuCache); } catch (err) {
          results.push({ pair, source, skipped: String((err as Error).message ?? err) });
          continue;
        }
        if (!rate) { results.push({ pair, source, skipped: 'no value' }); continue; }
        const prev = current.get(pair);
        if (prev && Math.abs(rate - prev) / prev * 100 > config.fx.maxJumpPercent) {
          results.push({ pair, source, rate, skipped: `jump from ${prev} too large` });
          continue;
        }
        await this.set(p.base, p.quote, rate, `auto:${source}`);
        results.push({ pair, source, rate });
        done = true;
        break;
      }
      if (!done) results.push({ pair, skipped: 'all sources failed' });
    }
    return results;
  }
}
