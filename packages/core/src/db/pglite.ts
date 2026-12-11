import type { Db } from './db.ts';

/** In-process Postgres (WASM) for tests and local experiments. */
export async function createPgliteDb(dataDir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite(dataDir);
  const fix = <T>(r: { rows: T[] }) => ({
    rows: r.rows.map(row => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row as Record<string, unknown>)) out[k] = typeof v === 'bigint' ? Number(v) : v;
      return out as T;
    }),
  });
  return {
    query: async (sql, params) => fix(await pg.query(sql, params as unknown[])) as never,
    transaction: fn => pg.transaction(tx => fn({ query: async (sql, params) => fix(await tx.query(sql, params as unknown[])) as never })),
    close: () => pg.close(),
  };
}
