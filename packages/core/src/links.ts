// People type "spotify.com" as often as they paste a full link. Bare domains need a
// well-known ending, so file names, versions and email addresses are left alone.
const TLD = 'com|net|org|io|ai|app|dev|co|gg|me|tv|fm|so|sh|to|xyz|info|biz|pro|shop|store|online|site|tech|cloud|design|games|live|club|academy|education|edu|eu|us|uk|ca|au|de|fr|es|it|nl|se|no|ch|at|pl|tr|ir|ru|ua|ae|in|jp|kr|cn|hk|sg|br';
const URL_RE = new RegExp(`https?:\\/\\/[^\\s<>"']+|(?<![\\w@./-])(?:[a-z0-9][a-z0-9-]*\\.)+(?:${TLD})(?![\\w@-]|\\.\\w)(?:[/?][^\\s<>"']*)?`, 'gi');

/** Links in a message, with https:// added to bare domains ("netflix.com"). */
export function extractUrls(text: string): string[] {
  const found = (text.match(URL_RE) ?? []).map(u => u.replace(/[.,;:!?)\]،؛؟]+$/, ''));
  return [...new Set(found.map(u => /^https?:\/\//i.test(u) ? u : `https://${u}`))];
}

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** true when host is `domain` or a subdomain of it. */
export function hostMatches(host: string, domain: string): boolean {
  const d = domain.toLowerCase().replace(/^www\./, '');
  return host === d || host.endsWith('.' + d);
}

/** Collapses a host to its registrable-ish domain: pay.openai.com -> openai.com. */
export function rootDomain(host: string): string {
  const parts = host.split('.');
  const twoLevel = /^(co|com|net|org|ac|gov)\.[a-z]{2}$/.test(parts.slice(-2).join('.'));
  return parts.slice(twoLevel ? -3 : -2).join('.');
}
