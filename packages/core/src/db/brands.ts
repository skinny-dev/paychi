import type { Db } from './db.ts';
import { hostMatches } from '../links.ts';

/**
 * Starter brands for popular services, each with its colour and a .png icon served by the
 * website from apps/web/public/brands/. The icons are simple placeholders (the brand's first
 * letter on its colour) for the demo; swap in real artwork by replacing the files.
 */
export const BRAND_SEED: { slug: string; en: string; fa: string; color: string; hosts: string[] }[] = [
  { slug: 'chatgpt', en: 'ChatGPT', fa: 'چت‌جی‌پی‌تی', color: '#10A37F', hosts: ['chatgpt.com', 'openai.com'] },
  { slug: 'claude', en: 'Claude', fa: 'کلاد', color: '#D97757', hosts: ['claude.ai', 'claude.com', 'anthropic.com'] },
  { slug: 'elevenlabs', en: 'ElevenLabs', fa: 'الون‌لبز', color: '#111111', hosts: ['elevenlabs.io'] },
  { slug: 'spotify', en: 'Spotify', fa: 'اسپاتیفای', color: '#1DB954', hosts: ['spotify.com'] },
  { slug: 'soundcloud', en: 'SoundCloud', fa: 'ساندکلاد', color: '#FF5500', hosts: ['soundcloud.com'] },
  { slug: 'higgsfield', en: 'Higgsfield', fa: 'هیگزفیلد', color: '#1A1A1A', hosts: ['higgsfield.ai'] },
  { slug: 'steam', en: 'Steam', fa: 'استیم', color: '#1B2838', hosts: ['steampowered.com', 'steamcommunity.com'] },
  { slug: 'playstation', en: 'PlayStation', fa: 'پلی‌استیشن', color: '#003791', hosts: ['playstation.com'] },
  { slug: 'xbox', en: 'Xbox', fa: 'ایکس‌باکس', color: '#107C10', hosts: ['xbox.com'] },
  { slug: 'telegram', en: 'Telegram Premium', fa: 'تلگرام پریمیوم', color: '#229ED9', hosts: ['telegram.org'] },
  { slug: 'discord', en: 'Discord Nitro', fa: 'دیسکورد نیترو', color: '#5865F2', hosts: ['discord.com'] },
  { slug: 'netflix', en: 'Netflix', fa: 'نتفلیکس', color: '#E50914', hosts: ['netflix.com'] },
  { slug: 'youtube', en: 'YouTube Premium', fa: 'یوتیوب پریمیوم', color: '#FF0000', hosts: ['youtube.com'] },
  { slug: 'apple-music', en: 'Apple Music', fa: 'اپل موزیک', color: '#FA243C', hosts: ['music.apple.com'] },
  { slug: 'canva', en: 'Canva', fa: 'کانوا', color: '#00C4CC', hosts: ['canva.com'] },
  { slug: 'gemini', en: 'Google Gemini', fa: 'جمینای', color: '#4285F4', hosts: ['gemini.google.com', 'one.google.com', 'aistudio.google.com'] },
  { slug: 'midjourney', en: 'Midjourney', fa: 'میدجرنی', color: '#0B0B0F', hosts: ['midjourney.com'] },
  { slug: 'cursor', en: 'Cursor', fa: 'کرسر', color: '#14120B', hosts: ['cursor.com'] },
  { slug: 'notion', en: 'Notion', fa: 'نوشن', color: '#191919', hosts: ['notion.so', 'notion.com'] },
  { slug: 'figma', en: 'Figma', fa: 'فیگما', color: '#F24E1E', hosts: ['figma.com'] },
  { slug: 'github', en: 'GitHub', fa: 'گیت‌هاب', color: '#181717', hosts: ['github.com'] },
  { slug: 'perplexity', en: 'Perplexity', fa: 'پرپلکسیتی', color: '#20808D', hosts: ['perplexity.ai'] },
  { slug: 'capcut', en: 'CapCut', fa: 'کپ‌کات', color: '#000000', hosts: ['capcut.com'] },
  { slug: 'duolingo', en: 'Duolingo', fa: 'دولینگو', color: '#58CC02', hosts: ['duolingo.com'] },
];

/** Adds the starter brands that are missing (never changes existing ones) and links products to them by site. */
export async function seedBrands(db: Db): Promise<{ added: number; linked: number }> {
  let added = 0;
  for (const b of BRAND_SEED) {
    const r = await db.query(
      `INSERT INTO brands (slug, name_en, name_fa, color, icon, hosts) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (slug) DO NOTHING RETURNING id`,
      [b.slug, b.en, b.fa, b.color, `brands/${b.slug}.png`, b.hosts],
    );
    added += r.rows.length;
  }
  return { added, linked: await linkProductsToBrands(db) };
}

/** Gives every product without a brand the brand whose site it is (spotify.com -> Spotify). */
export async function linkProductsToBrands(db: Db): Promise<number> {
  const { rows: brands } = await db.query<{ id: number; hosts: string[] }>('SELECT id, hosts FROM brands');
  const { rows: products } = await db.query<{ id: number; merchant_hosts: string[] }>('SELECT id, merchant_hosts FROM products WHERE brand_id IS NULL');
  let linked = 0;
  for (const p of products) {
    const brand = brands.find(b => b.hosts.some(d => (p.merchant_hosts ?? []).some(h => hostMatches(h.toLowerCase().replace(/^www\./, ''), d))));
    if (!brand) continue;
    await db.query('UPDATE products SET brand_id = $2 WHERE id = $1', [p.id, brand.id]);
    linked++;
  }
  return linked;
}
