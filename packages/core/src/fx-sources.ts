// Free exchange-rate sources for the Iranian market. Both are public JSON
// endpoints without API keys; neither is an official, versioned API, so
// every fetch is validated and a bad reading is skipped, never stored.

export type FxFetch = (url: string) => Promise<unknown>;

const defaultFetch: FxFetch = async url => {
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'paychi-rates/1.0' }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
};

const toNumber = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Nobitex exchange market stats, e.g. usdt-rls. Uses the last trade price. */
export async function fetchNobitex(pair: string, get: FxFetch = defaultFetch): Promise<number | null> {
  const [src, dst] = pair.split('-');
  const data = (await get(`https://apiv2.nobitex.ir/market/stats?srcCurrency=${src}&dstCurrency=${dst}`)) as {
    status?: string; stats?: Record<string, { latest?: unknown; isClosed?: boolean }>;
  };
  const s = data?.stats?.[pair];
  if (data?.status !== 'ok' || !s || s.isClosed) return null;
  return toNumber(s.latest);
}

/**
 * tgju.org market indicators (price_dollar_rl = free-market USD in rials, price_eur, ...).
 * Resolves a source spec like "tgju:price_dollar_rl" or "nobitex:usdt-rls"
 * to a number. Returns null when the source has no usable value.
 */
export async function readSource(spec: string, get: FxFetch = defaultFetch, tgjuCache?: Map<string, Promise<Record<string, number>>>): Promise<number | null> {
  const [provider, key] = spec.split(':') as [string, string];
  if (provider === 'tgju') {
    // One request serves every tgju key in a refresh.
    const cache = tgjuCache ?? new Map();
    if (!cache.has('all')) cache.set('all', get('https://call1.tgju.org/ajax.json').then(d => {
      const cur = (d as { current?: Record<string, { p?: unknown }> })?.current ?? {};
      return Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, toNumber(v?.p)]).filter(([, v]) => v)) as Record<string, number>;
    }));
    return (await cache.get('all')!)[key] ?? null;
  }
  if (provider === 'nobitex') return fetchNobitex(key, get);
  throw new Error(`unknown FX source ${spec}`);
}
