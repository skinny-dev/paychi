import { ClaudePriceReader, ClaudeRequestReader, DEFAULT_AI_MODEL, createPaychi, createPgDb, formatMoney, loadConfig, migrate, seedBrands } from '@paychi/core';
import { Api, InlineKeyboard } from 'grammy';
import { telegramFileLoader } from './files.ts';
import { createBot, BOT_COMMANDS } from './bot.ts';
import { alertOperators, attachNotifications, deliverOutbox } from './notify.ts';
import { processDeposits } from './handlers/gateway.ts';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (see .env.example)`);
  return v;
}

const token = required('BOT_TOKEN');
const db = createPgDb(required('DATABASE_URL'));
const config = loadConfig();
const encryptionKey = process.env.PAYCHI_ENCRYPTION_KEY || null;
if (!encryptionKey) console.warn('PAYCHI_ENCRYPTION_KEY is not set: customers will not be able to send login details.');

await migrate(db);
// Starter brands (with their .png icons) and product links; adds only what is missing.
await seedBrands(db);

// AI price reading (unclear pages, invoice photos/PDFs) is on when an Anthropic key is configured.
const aiPriceReader = process.env.ANTHROPIC_API_KEY && process.env.PAYCHI_AI_PRICING !== 'off' ? new ClaudePriceReader() : null;
const BOT_PROFILE: [string, string, string][] = [
  ['', 'Pays foreign subscriptions, invoices & gift cards for you: ChatGPT, Claude, Spotify & more. Pay locally.',
    'Paychi pays foreign subscriptions, invoices and gift cards for you: ChatGPT, Claude, Spotify and more.\n\nSend a link or name the service, see the price with our fee included, and pay locally. Availability depends on your location and the service.'],
  ['fa', 'اشتراک، فاکتور و گیفت‌کارت خارجی را برایتان پرداخت می‌کنیم: ChatGPT، Claude، Spotify و بیشتر. پرداخت داخلی.',
    'پی‌چی اشتراک‌ها، فاکتورها و گیفت‌کارت‌های خارجی را برایتان پرداخت می‌کند: ChatGPT، Claude، Spotify و بیشتر.\n\nلینک را بفرستید یا نام سرویس را بنویسید، قیمت را با کارمزد ما ببینید و داخلی پرداخت کنید. دسترسی به موقعیت شما و سرویس بستگی دارد.'],
];
const aiRequestReader = process.env.ANTHROPIC_API_KEY && process.env.PAYCHI_AI_REQUESTS !== 'off' ? new ClaudeRequestReader() : null;
const paychi = createPaychi({ db, config, encryptionKey, aiPriceReader, aiRequestReader });
const adminIds = (process.env.ADMIN_TELEGRAM_IDS ?? '').split(',').map(s => s.trim()).filter(Boolean);
await paychi.users.syncStaff('telegram', adminIds);

const fileApi = new Api(token);
const loadFile = telegramFileLoader(fileApi, token);
const bot = createBot(token, paychi, undefined, { loadFile });
attachNotifications(paychi, bot.api, { operatorChatId: process.env.OPERATOR_CHAT_ID || null, loadFile });

// Re-check the price of quoted orders and tell operators when it moved.
const recheckMinutes = Number(process.env.PRICE_RECHECK_MINUTES ?? 60);
if (recheckMinutes > 0) {
  setInterval(async () => {
    const changes = await paychi.pricing.recheckOpenOrders().catch(err => { console.error('price recheck failed', err); return []; });
    for (const c of changes) {
      await alertOperators(paychi, bot.api,
        `📈 Price changed for <b>${c.order.ref}</b>: ${formatMoney(c.previous.amountMinor, c.previous.currency)} → ${formatMoney(c.current.amountMinor, c.current.currency)} (${c.current.source})`,
        new InlineKeyboard().text(`Re-quote at ${formatMoney(c.current.amountMinor, c.current.currency)}`, `adm:qdet:${c.order.ref}`).row().text('Open', `adm:o:${c.order.ref}`));
    }
  }, recheckMinutes * 60_000).unref();
}

// Payment Gateway: match deposits that came in through the SMS intake (apps/web) and free expired amount slots.
const depositSeconds = Number(process.env.GATEWAY_POLL_SECONDS ?? 15);
if (depositSeconds > 0) {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await processDeposits(paychi, bot.api, process.env.OPERATOR_CHAT_ID || null); }
    catch (err) { console.error('deposit matching failed', err); }
    finally { busy = false; }
  }, depositSeconds * 1000).unref();
}

// Client portal: messages and order changes customers made on the website, told on Telegram.
const outboxSeconds = Number(process.env.OUTBOX_POLL_SECONDS ?? 5);
if (outboxSeconds > 0) {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await deliverOutbox(paychi, bot.api, process.env.OPERATOR_CHAT_ID || null); }
    catch (err) { console.error('outbox delivery failed', err); }
    finally { busy = false; }
  }, outboxSeconds * 1000).unref();
}

if (config.fx.autoUpdate) {
  const refresh = async () => {
    const results = await paychi.rates.refresh(config).catch(err => { console.error('FX refresh failed', err); return []; });
    const failed = results.filter(r => r.skipped === 'all sources failed').map(r => r.pair);
    if (failed.length) console.warn(`FX: no live rate for ${failed.join(', ')}; keeping the last stored value`);
  };
  await refresh();
  setInterval(refresh, config.fx.intervalMinutes * 60_000).unref();
}

await bot.api.setMyCommands(BOT_COMMANDS.fa, { language_code: 'fa' });
await bot.api.setMyCommands(BOT_COMMANDS.en);
// Profile texts (the "About" line and the intro before /start). Failures here shouldn't stop the bot.
for (const [lang, about, intro] of BOT_PROFILE) {
  await bot.api.setMyShortDescription(about, lang ? { language_code: lang as 'fa' } : {}).catch(err => console.warn('setMyShortDescription', err.message));
  await bot.api.setMyDescription(intro, lang ? { language_code: lang as 'fa' } : {}).catch(err => console.warn('setMyDescription', err.message));
}

const stop = async () => { await bot.stop(); await db.close(); process.exit(0); };
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

await bot.start({
  allowed_updates: ['message', 'callback_query'],
  onStart: me => console.log(`Paychi bot @${me.username} running (quote mode: ${config.quoteMode}, admins: ${adminIds.length}, AI pricing: ${aiPriceReader ? 'on' : 'off'}, AI requests: ${aiRequestReader ? 'on' : 'off'}, model: ${process.env.PAYCHI_AI_MODEL || DEFAULT_AI_MODEL})`),
});
