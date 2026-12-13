import { Composer, InlineKeyboard } from 'grammy';
import { PaychiError } from '@paychi/core';
import type { BotContext } from '../context.ts';
import { t } from '../i18n.ts';
import { homeButton, orderKeyboard, orderText } from '../views.ts';
import { show } from '../util.ts';
import { askPhone } from './customer.ts';

/** Requests started on the website arrive as /start web_<token>. Everything else goes on to the customer /start. */
export const web = new Composer<BotContext>();

web.command('start', async (ctx, next) => {
  const payload = ctx.match?.trim() ?? '';
  if (!payload.startsWith('web_')) return next();
  ctx.session.step = undefined;
  ctx.session.draft = undefined;
  let order;
  try {
    order = await ctx.paychi.web.claim(payload.slice(4), ctx.user.id);
  } catch (err) {
    if (err instanceof PaychiError && (err.code === 'not_found' || err.code === 'forbidden')) return show(ctx, t(ctx.lang, 'web_gone'), homeButton(ctx.lang));
    if (err instanceof PaychiError && err.code === 'invalid_transition') return show(ctx, t(ctx.lang, 'web_busy'));
    throw err;
  }
  if (order.status === 'quoted') {
    await show(ctx, t(ctx.lang, 'req_submitted_quoted', { ref: order.ref }) + '\n\n' + orderText(ctx.paychi, order, ctx.lang), orderKeyboard(order, ctx.lang, ctx.paychi.gateway.demoFor(ctx.isStaff)));
  } else {
    await show(ctx, t(ctx.lang, 'req_submitted', { ref: order.ref }),
      new InlineKeyboard().text(t(ctx.lang, 'btn_view_order'), `ord:v:${order.ref}`).row().text(t(ctx.lang, 'btn_home'), 'm:home'));
  }
  if (!ctx.user.phone) await askPhone(ctx);
});
