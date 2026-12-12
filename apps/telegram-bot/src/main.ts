import { createPaychi, createPgDb, loadConfig, migrate, seedCatalog } from '@paychi/core';
import { createBot, BOT_COMMANDS } from './bot.ts';
import { attachNotifications } from './notify.ts';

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
await seedCatalog(db);

const paychi = createPaychi({ db, config, encryptionKey });
const adminIds = (process.env.ADMIN_TELEGRAM_IDS ?? '').split(',').map(s => s.trim()).filter(Boolean);
await paychi.users.syncStaff('telegram', adminIds);

const bot = createBot(token, paychi);
attachNotifications(paychi, bot.api, { operatorChatId: process.env.OPERATOR_CHAT_ID || null });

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

const stop = async () => { await bot.stop(); await db.close(); process.exit(0); };
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

await bot.start({
  allowed_updates: ['message', 'callback_query'],
  onStart: me => console.log(`Paychi bot @${me.username} running (quote mode: ${config.quoteMode}, admins: ${adminIds.length})`),
});
