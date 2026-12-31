import { Bot, session, type BotConfig } from 'grammy';
import type { FileLoader, Paychi } from '@paychi/core';
import { dbSessionStorage, type BotContext, type SessionData } from './context.ts';
import { t } from './i18n.ts';
import { customer } from './handlers/customer.ts';
import { web } from './handlers/web.ts';
import { invoice } from './handlers/invoice.ts';
import { finance } from './handlers/finance.ts';
import { admin } from './handlers/admin.ts';
import { gateway } from './handlers/gateway.ts';
import { portal } from './handlers/portal.ts';
import { wallet } from './handlers/wallet.ts';
import { errorKey, show } from './util.ts';
import { homeButton } from './views.ts';
import { menuKeyboard } from './handlers/customer.ts';

export function createBot(token: string, paychi: Paychi, config?: BotConfig<BotContext>, opts: { loadFile?: FileLoader } = {}) {
  const bot = new Bot<BotContext>(token, config);

  // Private chats only: credentials and receipts must never land in a group.
  // Operators' group (if any) only receives notifications.
  bot.use(async (ctx, next) => {
    if (ctx.chat && ctx.chat.type !== 'private') {
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: 'Open the bot in a private chat.' });
      return;
    }
    if (!ctx.from || ctx.from.is_bot) return;
    return next();
  });

  bot.use(async (ctx, next) => {
    const from = ctx.from!;
    const existing = await paychi.users.findByPlatform('telegram', String(from.id));
    const user = await paychi.users.upsert({
      platform: 'telegram',
      platformUserId: String(from.id),
      displayName: [from.first_name, from.last_name].filter(Boolean).join(' '),
      username: from.username ?? null,
      language: existing ? undefined : from.language_code === 'en' ? 'en' : 'fa',
    });
    if (user.blocked) return;
    ctx.paychi = paychi;
    ctx.user = user;
    ctx.lang = user.language;
    ctx.t = (key, params) => t(ctx.lang, key, params);
    ctx.isStaff = user.role === 'operator' || user.role === 'admin';
    ctx.loadFile = opts.loadFile;
    return next();
  });

  bot.use(session<SessionData, BotContext>({ initial: () => ({}), storage: dbSessionStorage(paychi) }));

  bot.use(web);
  bot.use(invoice);
  bot.use(finance);
  bot.use(portal);
  bot.use(wallet);
  bot.use(customer);
  bot.use(admin);
  bot.use(gateway);

  // Anything unhandled: show the menu.
  bot.on('message', async ctx => ctx.reply(t(ctx.lang, 'menu_title'), { reply_markup: await menuKeyboard(ctx) }));
  bot.on('callback_query', ctx => ctx.answerCallbackQuery());

  bot.catch(async ({ ctx, error }) => {
    const key = errorKey(error);
    if (!key) console.error(`update ${ctx.update.update_id} failed`, error);
    try {
      if (ctx.callbackQuery) await ctx.answerCallbackQuery().catch(() => {});
      await show(ctx, t(ctx.lang ?? 'fa', key ?? 'error'), homeButton(ctx.lang ?? 'fa'));
    } catch { /* nothing more we can do */ }
  });

  return bot;
}

export const BOT_COMMANDS = {
  fa: [
    { command: 'start', description: 'شروع' },
    { command: 'menu', description: 'منوی اصلی' },
    { command: 'orders', description: 'سفارش‌های من' },
    { command: 'wallet', description: 'کیف پول' },
    { command: 'panel', description: 'پنل وب' },
    { command: 'help', description: 'راهنما' },
  ],
  en: [
    { command: 'start', description: 'Start' },
    { command: 'menu', description: 'Main menu' },
    { command: 'orders', description: 'My orders' },
    { command: 'wallet', description: 'Wallet' },
    { command: 'panel', description: 'Web panel' },
    { command: 'help', description: 'Help' },
  ],
};
