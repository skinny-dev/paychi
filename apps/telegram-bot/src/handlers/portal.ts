import { Composer, GrammyError, InlineKeyboard } from 'grammy';
import type { BotContext } from '../context.ts';
import { t } from '../i18n.ts';
import { homeButton } from '../views.ts';
import { show } from '../util.ts';

/** Public address of the client portal, e.g. https://my.paychi.com (empty = no portal button). */
export const PORTAL_URL = (process.env.PORTAL_URL || '').replace(/\/+$/, '');

/**
 * Client portal logins through the bot:
 *  - the website shows "Log in with Telegram" → /start login_<token> → the customer approves here;
 *  - the Web panel button / /panel command → a one-time link that logs this customer straight in.
 */
export const portal = new Composer<BotContext>();

portal.command('start', async (ctx, next) => {
  const payload = ctx.match?.trim() ?? '';
  if (!payload.startsWith('login_')) return next();
  ctx.session.step = undefined;
  const token = payload.slice(6);
  const req = await ctx.paychi.portal.loginRequest(token);
  if (!req || req.expired || req.status !== 'pending') return show(ctx, t(ctx.lang, 'portal_gone'), homeButton(ctx.lang));
  await show(ctx, t(ctx.lang, 'portal_confirm', { code: req.code }), new InlineKeyboard()
    .text(t(ctx.lang, 'btn_portal_approve'), `pl:ok:${token}`).row()
    .text(t(ctx.lang, 'btn_portal_deny'), `pl:no:${token}`));
});

portal.callbackQuery(/^pl:(ok|no):([A-Za-z0-9_-]{20,64})$/, async ctx => {
  const approve = ctx.match[1] === 'ok';
  const done = await ctx.paychi.portal.answerLogin(ctx.match[2]!, ctx.user.id, approve);
  await ctx.answerCallbackQuery();
  await show(ctx, t(ctx.lang, !done ? 'portal_gone' : approve ? 'portal_approved' : 'portal_denied'), homeButton(ctx.lang));
});

async function sendPanelLink(ctx: BotContext) {
  if (!PORTAL_URL) return show(ctx, t(ctx.lang, 'portal_off'), homeButton(ctx.lang));
  const url = `${PORTAL_URL}/#login=${await ctx.paychi.portal.createLoginLink(ctx.user.id)}`;
  const text = t(ctx.lang, 'portal_link', { url });
  const kb = new InlineKeyboard().url(t(ctx.lang, 'btn_portal_open'), url).row().text(t(ctx.lang, 'btn_home'), 'm:home');
  // A fresh message, so the link isn't left in an edited menu. Telegram refuses some URLs as buttons
  // (e.g. a bare IP over http on some clients): then the link in the text is enough.
  await ctx.reply(text, { link_preview_options: { is_disabled: true }, reply_markup: kb, protect_content: true }).catch(async err => {
    if (!(err instanceof GrammyError)) throw err;
    await ctx.reply(text, { link_preview_options: { is_disabled: true }, reply_markup: homeButton(ctx.lang), protect_content: true });
  });
}

portal.command(['panel', 'web'], sendPanelLink);
portal.callbackQuery('m:portal', async ctx => { await ctx.answerCallbackQuery(); await sendPanelLink(ctx); });
