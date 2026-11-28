// Downloads service logos from svgl (https://svgl.app) into site/assets/logos
// and writes src/logos.json, which build.mjs reads. Run: npm run logos
// Then rebuild with: npm run build
//
// The svgl API is tried first. If it can't be reached, the same files are read
// from svgl's GitHub repository. Behind a proxy on Node 22, run with
// NODE_USE_ENV_PROXY=1 so fetch uses HTTPS_PROXY.
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';

// Our key -> svgl title. Keys that match a service slug in src/data.mjs are
// used for that service everywhere; the rest are used by the landing page.
const LOGOS = {
  spotify: 'Spotify',
  'apple-music': 'Apple Music',
  chatgpt: 'OpenAI',
  claude: 'Claude AI',
  cursor: 'Cursor',
  google: 'Google',
  steam: 'Steam',
  netflix: 'Netflix',
  playstation: 'PlayStation',
  xbox: 'Xbox',
  youtube: 'YouTube',
  midjourney: 'Midjourney',
  'epic-games': 'Epic Games',
  'github-copilot': 'GitHub Copilot',
  discord: 'Discord',
  canva: 'Canva',
};

const API = 'https://api.svgl.app';
const SITE = 'https://svgl.app';
const REPO = 'https://raw.githubusercontent.com/pheralb/svgl/main';
const OUT = 'site/assets/logos';

async function get(url, as = 'text') {
  const res = await fetch(url, { headers: { 'user-agent': 'paychi-logo-sync' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return as === 'json' ? res.json() : res.text();
}

// Returns [{ title, route }] where route is a path or { light, dark }.
async function loadIndex() {
  try {
    const list = await get(API, 'json');
    if (!Array.isArray(list) || !list.length) throw new Error('empty index');
    return { list, base: SITE, from: 'api.svgl.app' };
  } catch (e) {
    console.warn(`svgl API unavailable (${e.message}); using GitHub.`);
  }
  const ts = await get(`${REPO}/src/data/svgs.ts`);
  const list = [];
  for (const block of ts.split(/\n\s{2}\{/).slice(1)) {
    const title = block.match(/title:\s*"([^"]+)"/)?.[1];
    const m = block.match(/route:\s*(?:"([^"]+)"|\{\s*light:\s*"([^"]+)",\s*dark:\s*"([^"]+)")/);
    if (title && m) list.push({ title, route: m[1] || { light: m[2], dark: m[3] } });
  }
  return { list, base: `${REPO}/static`, from: 'github.com/pheralb/svgl' };
}

// Logos are shown with <img>, so scripts can't run, but strip anything active anyway.
function clean(svg) {
  if (!/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(svg)) throw new Error('not an SVG');
  return svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, '')
    .replace(/(href\s*=\s*["'])\s*javascript:[^"']*/gi, '$1#')
    .trim() + '\n';
}

const { list, base, from } = await loadIndex();
console.log(`Index: ${list.length} logos from ${from}`);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const manifest = {};
const missing = [];
for (const [key, title] of Object.entries(LOGOS)) {
  const entry = list.find(x => x.title.toLowerCase() === title.toLowerCase());
  if (!entry) { missing.push(`${key} (${title}: not in svgl)`); continue; }
  const routes = typeof entry.route === 'string' ? { light: entry.route } : entry.route;
  try {
    manifest[key] = { title: entry.title };
    for (const mode of ['light', 'dark']) {
      if (!routes[mode]) continue;
      const file = `${key}${mode === 'dark' ? '-dark' : ''}.svg`;
      writeFileSync(`${OUT}/${file}`, clean(await get(base + routes[mode])));
      manifest[key][mode] = `assets/logos/${file}`;
    }
    console.log(`  ${key.padEnd(16)} ${entry.title}`);
  } catch (e) {
    delete manifest[key];
    missing.push(`${key} (${e.message})`);
  }
}

writeFileSync('src/logos.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(`Wrote ${Object.keys(manifest).length} logos to ${OUT} and src/logos.json`);
if (missing.length) { console.warn('Missing:\n  ' + missing.join('\n  ')); process.exitCode = 1; }
if (!existsSync('src/logos.json')) process.exitCode = 1;
