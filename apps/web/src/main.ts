import { resolve } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { ClaudeRequestReader, createPaychi, createPgDb, forwardOrderEventsToBot, loadConfig, migrate, seedBrands, emailSenderFromEnv, smsSenderFromEnv } from '@paychi/core';
import { createWebHandler } from './api.ts';

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) throw new Error('DATABASE_URL is not set (see .env.example)');
const db = createPgDb(dbUrl);
await migrate(db);
// Starter brands (with their .png icons) and product links; adds only what is missing.
await seedBrands(db);

// The website reads prices and plans; orders are created by the bot when the customer opens the start link.
// AI understands written requests (on when an Anthropic key is set, off with PAYCHI_AI_REQUESTS=off), within a daily cap.
// AI page reading stays in the bot: the public site only reads plans from structured sources, so visitors can't run up AI costs.
const aiRequestReader = process.env.ANTHROPIC_API_KEY && process.env.PAYCHI_AI_REQUESTS !== 'off' ? new ClaudeRequestReader() : null;
// The encryption key lets customers add account login details on the website (stored encrypted, never shown back).
const paychi = createPaychi({ db, config: loadConfig(), aiRequestReader, encryptionKey: process.env.PAYCHI_ENCRYPTION_KEY || null });
// Portal sign-in codes: an SMS service (PORTAL_SMS) and/or SMTP email (SMTP_URL), see .env.example.
paychi.portal.setCodeSender('phone', smsSenderFromEnv());
paychi.portal.setCodeSender('email', emailSenderFromEnv());
const handler = createWebHandler(paychi, {
  botUsername: process.env.BOT_USERNAME || 'paychi_bot',
  // Licensed files (the YekanBakh font, real brand logos) live outside git, in WEB_PRIVATE_STATIC on the server;
  // see docs/website.md. That folder comes first, so a real logo at brands/<slug>.png there replaces the
  // placeholder icon in public/brands/.
  staticDirs: [
    resolve(process.env.WEB_PRIVATE_STATIC || fileURLToPath(new URL('../../../private-static/', import.meta.url))) + '/',
    fileURLToPath(new URL('../public/', import.meta.url)),
    fileURLToPath(new URL('../../../site/', import.meta.url)),
  ],
  trustProxy: process.env.TRUST_PROXY === '1',
  // Real brand logos from a logo API; LOGO_DEV_TOKEN (free publishable key from logo.dev) gives the best ones.
  brandLogos: {
    dir: resolve(process.env.WEB_PRIVATE_STATIC || fileURLToPath(new URL('../../../private-static/', import.meta.url)), 'brands'),
    token: process.env.LOGO_DEV_TOKEN || null,
    off: process.env.BRAND_LOGOS === 'off',
  },
  ai: !!aiRequestReader,
  aiDailyCap: Number(process.env.PAYCHI_AI_DAILY_CAP || 2000),
  aiHintsPerMinute: Number(process.env.PAYCHI_AI_HINTS_PER_MINUTE || 10),
  gatewayToken: process.env.PAYCHI_GATEWAY_TOKEN || null,
  // Client portal: /my here, and / on PORTAL_HOST (my.paychi.com once the domain points at this server).
  portal: process.env.PORTAL === 'off' ? undefined : {
    host: process.env.PORTAL_HOST || null,
    url: process.env.PORTAL_URL ? process.env.PORTAL_URL.replace(/\/*$/, '/') : null,
    botToken: process.env.BOT_TOKEN || null,
    widget: process.env.PORTAL_TELEGRAM_WIDGET === '1',
    siteUrl: process.env.SITE_URL || '/',
    google: process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
      ? { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET } : null,
  },
});
// What customers do on the portal reaches operators (and the customer) on Telegram through the bot.
forwardOrderEventsToBot(paychi.orders, paychi.outbox);

const port = Number(process.env.WEB_PORT || 8080);
const server = createServer(handler);
server.listen(port, () => console.log(`Paychi web on :${port} (AI requests: ${aiRequestReader ? 'on' : 'off'})`));

// Fetch the brand logos once in the background, so the first visitor doesn't wait for them.
if (process.env.BRAND_LOGOS !== 'off') {
  void (async () => {
    let got = 0;
    for (const b of await paychi.catalog.brands()) if (await paychi.catalog.brandLogo(b.slug, { token: process.env.LOGO_DEV_TOKEN || null }).catch(() => null)) got++;
    console.log(`Brand logos: ${got} real logos ready`);
  })();
}
const stop = () => server.close(async () => { await db.close(); process.exit(0); });
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
