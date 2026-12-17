import { Composer, InlineKeyboard } from 'grammy';
import { formatMoney, PaychiError, type Lang, type User } from '@paychi/core';
import type { BotContext } from '../context.ts';
import { escapeHtml, t } from '../i18n.ts';
import { show } from '../util.ts';
import { homeButton, orderKeyboard, orderText } from '../views.ts';
import { computeInvoice, INVOICE_HELP, parseInvoice, renderInvoice, type InvoiceInput } from '../invoice.ts';
import { adminOrderView } from './admin.ts';

/**
 * Operator invoice builder: /order (or /invoice) turns one line into a real, quoted order and a
 * clean invoice to forward. The invoice's Pay button is /start inv_<token>.
 */
export const invoice = new Composer<BotContext>();
const staff = invoice.filter(ctx => ctx.isStaff);

/** How long the toman price on an invoice is valid when the command doesn't say. */
const DEFAULT_VALID_MINUTES = 120;

const PAY_BUTTON: Record<Lang, string> = { fa: '💳 پرداخت', en: '💳 Pay' };

/** Standard fee in percent from config (service tier + extra components): 14 today. */
function standardFeePercent(ctx: BotContext): number {
  const rule = ctx.paychi.config.fees.default;
  return (rule.tiers[0]?.percent ?? 0) + rule.components.reduce((a, c) => a + c.percent, 0);
}

async function findCustomer(ctx: BotContext, inv: InvoiceInput): Promise<User | null | 'missing'> {
  if (inv.customerId) {
    return ctx.paychi.users.findByPlatform('telegram', inv.customerId)
      // Not in the bot yet: make the account now; it fills in when they open the bot.
      ?? ctx.paychi.users.upsert({ platform: 'telegram', platformUserId: inv.customerId });
  }
  if (inv.customerUsername) return (await ctx.paychi.users.findByUsername('telegram', inv.customerUsername)) ?? 'missing';
  return null;
}

function orderDetails(inv: InvoiceInput, operator: string): string {
  return [
    `Invoice built by operator ${operator}`,
    inv.duration ? `Duration: ${inv.duration.n}${inv.duration.unit}` : '',
    inv.qty > 1 ? `Quantity: ${inv.qty}` : '',
    inv.email ? `Account email: ${inv.email}` : '',
    inv.payMethod ? `Payment method on invoice: ${inv.payMethod}` : '',
    inv.note ? `Note: ${inv.note}` : '',
  ].filter(Boolean).join('\n');
}

staff.command(['order', 'invoice'], async ctx => {
  const text = (ctx.message?.text ?? '').replace(/^\/\S+[ \t]*/, '');
  if (!text.trim()) return ctx.reply(INVOICE_HELP, { parse_mode: 'HTML' });
  // "/order PC-ABC234" on its own still opens that order.
  if (/^#?PC-\w+$/i.test(text.trim())) return adminOrderView(ctx, text.trim().replace(/^#/, ''));

  const inv = parseInvoice(text);
  const allowed = ctx.paychi.config.itemCurrencies;
  if (!inv.amountMinor) return ctx.reply(`⚠️ No amount found. Write it like <code>$20</code> or <code>20usd</code>.\n\n${INVOICE_HELP}`, { parse_mode: 'HTML' });
  if (!allowed.includes(inv.currency)) return ctx.reply(`⚠️ Orders can be priced in ${allowed.join(', ')} only (got ${inv.currency}).`);

  const customer = await findCustomer(ctx, inv);
  if (customer === 'missing') {
    return ctx.reply(`⚠️ No bot user @${escapeHtml(inv.customerUsername!)}. They have to open the bot once, or use <code>tg:THEIR_ID</code>. You can also leave the customer out: whoever opens the invoice's Pay button becomes the customer.`, { parse_mode: 'HTML' });
  }
  if (customer && customer.role !== 'customer' && customer.id !== ctx.user.id) return ctx.reply('⚠️ That user is staff, not a customer.');

  const lookup = await ctx.paychi.rates.lookup();
  const totals = computeInvoice(inv, standardFeePercent(ctx), lookup(inv.currency, 'IRR'));
  const net = totals.itemMinor - totals.discountMinor;
  if (net <= 0) return ctx.reply('⚠️ The discount takes the whole amount.');
  const credentials = inv.email || inv.password
    ? [inv.email && `Email: ${inv.email}`, inv.password && `Password: ${inv.password}`].filter(Boolean).join('\n')
    : null;
  const quoteNote = inv.note ?? null;

  let order;
  if (inv.orderRef) {
    // Re-price an existing order and keep its customer.
    order = await ctx.paychi.orders.get(inv.orderRef);
    if (credentials) await ctx.paychi.orders.addCredentials(order.ref, order.userId, credentials);
  } else {
    const owner = customer ?? ctx.user;
    order = await ctx.paychi.orders.createCustom(owner.id, {
      details: orderDetails(inv, ctx.user.username ? '@' + ctx.user.username : String(ctx.user.platformUserId)),
      link: inv.service ? (/^https?:\/\//i.test(inv.service) ? inv.service : `https://${inv.service}`) : null,
      itemAmountMinor: net,
      itemCurrency: inv.currency,
      credentials,
    });
  }
  // The operator's quote: customers named in the command get the usual quote message with pay buttons.
  order = await ctx.paychi.orders.setQuote(order.ref, ctx.user.id, { itemAmountMinor: net, itemCurrency: inv.currency, feeMinor: totals.feeMinor, note: quoteNote });

  // The toman amount the bot will actually ask for (unless the operator set a rate by hand).
  if (!inv.tomanRate && inv.currency !== 'IRR') {
    const preview = await ctx.paychi.orders.preview(net, inv.currency, null, totals.feeMinor).catch(() => null);
    const rial = preview?.methods.find(m => m.method.currency === 'IRR' && m.payAmountMinor);
    if (rial?.payAmountMinor) totals.tomanRials = rial.payAmountMinor;
  }

  const owner = await ctx.paychi.users.get(order.userId);
  const ownerIsCustomer = owner.role === 'customer';
  const lang: Lang = inv.lang ?? (ownerIsCustomer ? owner.language : 'fa');
  const token = await ctx.paychi.orders.invoiceLink(order.ref, ctx.user.id);
  const payUrl = `https://t.me/${ctx.me.username}?start=inv_${token}`;
  const invoiceText = renderInvoice(inv, totals, { number: order.ref, date: new Date(), lang, defaultValidMinutes: DEFAULT_VALID_MINUTES, payButton: true });

  // 1) The invoice itself, ready to forward (the URL button survives forwarding).
  await ctx.reply(invoiceText, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: new InlineKeyboard().url(PAY_BUTTON[lang], payUrl) });

  // 2) Operator-only notes.
  const who = ownerIsCustomer
    ? `Customer: <a href="tg://user?id=${owner.platformUserId}">${escapeHtml(owner.displayName || owner.platformUserId)}</a>${owner.username ? ' @' + escapeHtml(owner.username) : ''}. They already got the quote with pay buttons in the bot.`
    : 'No customer named: forward the invoice above. Whoever opens its Pay button first becomes the customer.';
  const lines = [
    `✅ Order <b>${order.ref}</b> created and quoted: ${formatMoney(order.totalMinor!, order.itemCurrency!)} (fee ${totals.feePercent}% = ${formatMoney(totals.feeMinor, inv.currency)}).`,
    who,
    credentials ? '🔐 Login saved encrypted on the order (🔐 Show login in the order view).' : '',
    `Pay link: ${payUrl}`,
  ].filter(Boolean);
  await ctx.reply(lines.join('\n'), { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: new InlineKeyboard().text('📦 Open order', `adm:o:${order.ref}`) });

  // The command had the password in plain text: it is stored encrypted now, so clear it from the chat.
  if (inv.password && ctx.message) await ctx.api.deleteMessage(ctx.chat!.id, ctx.message.message_id).catch(() => {});
});

staff.callbackQuery('adm:inv', async ctx => {
  await ctx.answerCallbackQuery();
  await show(ctx, INVOICE_HELP, new InlineKeyboard().text('🔙 Admin', 'adm:home'));
});

// The invoice's Pay button: t.me/<bot>?start=inv_<token>
invoice.command('start', async (ctx, next) => {
  const payload = ctx.match?.trim() ?? '';
  if (!payload.startsWith('inv_')) return next();
  ctx.session.step = undefined;
  let order;
  try {
    order = await ctx.paychi.orders.claimInvoice(payload.slice(4), ctx.user.id);
  } catch (err) {
    if (err instanceof PaychiError && ['not_found', 'forbidden', 'invalid_transition'].includes(err.code)) {
      return show(ctx, t(ctx.lang, 'invoice_gone'), homeButton(ctx.lang));
    }
    throw err;
  }
  await show(ctx, orderText(ctx.paychi, order, ctx.lang), orderKeyboard(order, ctx.lang, ctx.paychi.gateway.demoFor(ctx.isStaff)));
});
