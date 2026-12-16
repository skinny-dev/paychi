import type { IncomingMessage } from 'node:http';

const MAX_BODY = 16 * 1024;

export class HttpError extends Error { constructor(readonly status: number, readonly code: string) { super(code); } }

/** Small fixed-window counter per client and bucket. `allow` says yes/no, `limit` throws 429. */
export function limiter() {
  const hits = new Map<string, { n: number; reset: number }>();
  const allow = (key: string, max: number, windowMs = 60_000) => {
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < now) { if (hits.size > 10_000) hits.clear(); hits.set(key, { n: 1, reset: now + windowMs }); return true; }
    return ++h.n <= max;
  };
  const limit = (key: string, max: number, windowMs = 60_000) => { if (!allow(key, max, windowMs)) throw new HttpError(429, 'rate_limited'); };
  return Object.assign(limit, { allow });
}

export async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'too_large');
    chunks.push(c as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { throw new HttpError(400, 'bad_json'); }
}

export const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const int = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null);
