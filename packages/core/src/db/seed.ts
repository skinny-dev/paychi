import type { Db } from './db.ts';

// Mirrors the services on the website (src/data.mjs), with Persian names and
// the merchant domains used to recognise links. No prices: every catalog
// order is quoted until variants with fixed prices are added.
export const SEED_CATEGORIES = [
  { id: 'subscriptions', en: 'Subscriptions', fa: 'اشتراک‌ها', sort: 1 },
  { id: 'gift-cards', en: 'Gift cards', fa: 'گیفت کارت', sort: 2 },
  { id: 'in-game', en: 'In-game purchases', fa: 'خرید درون‌بازی', sort: 3 },
];

export const SEED_PRODUCTS = [
  { slug: 'chatgpt', cat: 'subscriptions', en: 'ChatGPT', fa: 'چت‌جی‌پی‌تی (ChatGPT)', hosts: ['chatgpt.com', 'openai.com'],
    den: 'Paid ChatGPT plans for your OpenAI account. Send the upgrade or checkout link and the plan you want.',
    dfa: 'اشتراک‌های پولی ChatGPT برای حساب OpenAI شما. لینک ارتقا یا پرداخت و پلن موردنظر را بفرستید.' },
  { slug: 'claude', cat: 'subscriptions', en: 'Claude & Claude Code', fa: 'Claude و Claude Code', hosts: ['claude.ai', 'claude.com', 'anthropic.com'],
    den: 'Paid Claude plans, including Claude Code. Send the upgrade or checkout link and the plan you want.',
    dfa: 'اشتراک‌های پولی Claude به همراه Claude Code. لینک ارتقا یا پرداخت و پلن موردنظر را بفرستید.' },
  { slug: 'cursor', cat: 'subscriptions', en: 'Cursor', fa: 'Cursor', hosts: ['cursor.com', 'cursor.sh'],
    den: 'Cursor paid plans. Send the checkout link or tell us the plan and billing period.',
    dfa: 'اشتراک‌های Cursor. لینک پرداخت یا پلن و دوره موردنظر را بفرستید.' },
  { slug: 'spotify', cat: 'subscriptions', en: 'Spotify Premium', fa: 'اسپاتیفای پریمیوم', hosts: ['spotify.com'],
    den: 'Spotify Premium: Individual, Duo, Family or Student. Tell us the plan you want.',
    dfa: 'اسپاتیفای پریمیوم: تکی، دونفره، خانوادگی یا دانشجویی. پلن موردنظر را بگویید.' },
  { slug: 'apple-music', cat: 'subscriptions', en: 'Apple Music', fa: 'اپل موزیک', hosts: ['music.apple.com'],
    den: 'Apple Music is tied to your Apple Account region. Tell us the plan you need.',
    dfa: 'اپل موزیک به ریجن اپل‌آیدی شما وابسته است. پلن موردنظر را بگویید.' },
  { slug: 'google', cat: 'subscriptions', en: 'Google One & Play', fa: 'گوگل وان و گوگل پلی', hosts: ['one.google.com', 'play.google.com'],
    den: 'Google One storage or Google Play purchases. Send the link and your account region.',
    dfa: 'فضای گوگل وان یا خرید از گوگل پلی. لینک و ریجن حساب خود را بفرستید.' },
  { slug: 'steam', cat: 'gift-cards', en: 'Steam gift cards', fa: 'گیفت کارت استیم', hosts: ['steampowered.com', 'steamcommunity.com'],
    den: 'Steam Wallet gift cards. Tell us the amount and your Steam account region.',
    dfa: 'گیفت کارت کیف پول استیم. مبلغ و ریجن حساب استیم خود را بگویید.' },
  { slug: 'gift-cards', cat: 'gift-cards', en: 'Other gift cards', fa: 'سایر گیفت کارت‌ها', hosts: [],
    den: 'Any other gift card: send a link, the amount and the region it must work in.',
    dfa: 'هر گیفت کارت دیگر: لینک، مبلغ و ریجن موردنیاز را بفرستید.' },
  { slug: 'in-game', cat: 'in-game', en: 'In-game purchases', fa: 'خرید درون‌بازی', hosts: [],
    den: 'Currency, items and passes. Send the item link, the game, platform and your player ID.',
    dfa: 'سکه، آیتم و بتل‌پس. لینک آیتم، نام بازی، پلتفرم و آیدی بازیکن را بفرستید.' },
];

/** Idempotent: inserts missing categories/products, leaves edited ones alone. */
export async function seedCatalog(db: Db): Promise<void> {
  for (const c of SEED_CATEGORIES) {
    await db.query('INSERT INTO categories (id, name_en, name_fa, sort) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING', [c.id, c.en, c.fa, c.sort]);
  }
  for (const p of SEED_PRODUCTS) {
    await db.query(
      `INSERT INTO products (slug, category_id, name_en, name_fa, description_en, description_fa, merchant_hosts, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'seed') ON CONFLICT (slug) DO NOTHING`,
      [p.slug, p.cat, p.en, p.fa, p.den, p.dfa, p.hosts],
    );
  }
}
