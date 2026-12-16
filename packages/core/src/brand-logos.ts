/**
 * Real brand logos from a logo API, by the brand's site (spotify.com -> Spotify's logo).
 * logo.dev when LOGO_DEV_TOKEN is set (best quality), else Google's favicon service at 256 px.
 * Only real PNGs of at least 32 px are accepted, so a "no logo" placeholder never counts.
 */
export type LogoFetch = (url: string) => Promise<{ status: number; body: Uint8Array }>;

const defaultFetch: LogoFetch = async url => {
  const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; PaychiBot/1.0)' } });
  return { status: r.status, body: new Uint8Array(await r.arrayBuffer()) };
};

export function logoSources(domain: string, token?: string | null): { name: string; url: string }[] {
  const d = encodeURIComponent(domain.toLowerCase().replace(/^www\./, ''));
  return [
    ...(token ? [{ name: 'logo.dev', url: `https://img.logo.dev/${d}?token=${encodeURIComponent(token)}&size=256&format=png&retina=true` }] : []),
    { name: 'google', url: `https://www.google.com/s2/favicons?domain=${d}&sz=256` },
  ];
}

/** Width and height of a PNG, or null when the bytes are not a PNG. */
export function pngSize(b: Uint8Array): { width: number; height: number } | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 24 || sig.some((v, i) => b[i] !== v)) return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** The first good logo for any of the brand's sites, or null. */
export async function fetchBrandLogo(domains: string[], opts: { token?: string | null; fetch?: LogoFetch } = {}): Promise<{ png: Uint8Array; source: string } | null> {
  const get = opts.fetch ?? defaultFetch;
  for (const domain of domains) {
    for (const src of logoSources(domain, opts.token)) {
      const r = await get(src.url).catch(() => null);
      if (!r || r.status !== 200 || r.body.length > 2_000_000) continue;
      const size = pngSize(r.body);
      if (!size || size.width < 32 || size.height < 32) continue;
      return { png: r.body, source: `${src.name}:${domain}` };
    }
  }
  return null;
}
