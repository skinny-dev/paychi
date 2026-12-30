import { Composer, InlineKeyboard } from 'grammy';
import { formatMoney, hostOf, PaychiError, normalizeCurrency, normalizePlanName, parseAmount, STATUS_LABELS_EN, TERMINAL, type Brand, type Order } from '@paychi/core';
import type { BotContext } from '../context.ts';
import { escapeHtml, formatDate } from '../i18n.ts';
import { sendStoredFile, show } from '../util.ts';
import { messageCustomer } from '../notify.ts';
import { offerPurchase } from './finance.ts';

// The operator panel is English-only for now.
export const admin = new Composer<BotContext>();
const staff = admin.filter(ctx => ctx.isStaff);

const CREDENTIAL_TTL_MS = 60_000;

async function panel(ctx: BotContext) {
  ctx.session.step = undefined;
  ctx.session.pendingQuote = undefined;
  const counts = await ctx.paychi.orders.counts();
  const lines = Object.entries(counts).map(([s, n]) => `${STATUS_LABELS_EN[s as keyof typeof STATUS_LABELS_EN] ?? s}: ${n}`);
  const kb = new InlineKeyboard()
    .text('📥 Needs action', 'adm:q').row()
    .text('💬 Quoted / awaiting payment', 'adm:q2').row()
    .text('🛍 Products', 'adm:prods').row()
    .text('💱 FX rates', 'adm:rates').text('🧾 Invoice', 'adm:inv').row()
    .text('💰 Finance 🔵', 'fin:h:0').row()
    .text('🏦 Payment Gateway', 'gw:home').text('💸 Cash-outs', 'wl:payouts').row()
    .text('🏠 Main menu', 'm:home');
  await show(ctx, `<b>Admin</b>\n\n${lines.join('\n') || 'No orders yet.'}`, kb);
}

staff.command('admin', panel);
staff.callbackQuery('adm:home', async ctx => { await ctx.answerCallbackQuery(); await panel(ctx); });

async function queue(ctx: BotContext, statuses: Order['status'][]) {
  const orders = await ctx.paychi.orders.queue(statuses, 30);
  const kb = new InlineKeyboard();
  for (const o of orders) kb.text(`${o.ref} · ${STATUS_LABELS_EN[o.status]} · ${o.title.slice(0, 18)}`, `adm:o:${o.ref}`).row();
  kb.text('🔙 Admin', 'adm:home');
  await show(ctx, orders.length ? `<b>Queue</b> (oldest first)` : 'Nothing here 🎉', kb);
}
staff.callbackQuery('adm:q', async ctx => { await ctx.answerCallbackQuery(); await queue(ctx, ['submitted', 'payment_submitted', 'paid']); });
staff.callbackQuery('adm:q2', async ctx => { await ctx.answerCallbackQuery(); await queue(ctx, ['quoted', 'awaiting_payment']); });

export async function adminOrderView(ctx: BotContext, ref: string) {
  const o = await ctx.paychi.orders.get(ref);
  const user = await ctx.paychi.users.get(o.userId);
  const files = await ctx.paychi.orders.attachments(o.id);
  const demoPaid = await ctx.paychi.gateway.isDemoPaid(o.id);
  const m = (n: number | null, c: string | null) => (n !== null && c ? formatMoney(n, c) : '-');
  const lines = [
    `<b>${o.ref}</b> · ${o.kind} · ${STATUS_LABELS_EN[o.status]}`,
    demoPaid ? '🧪 <b>TEST PAYMENT: no money was received for this order.</b>' : '',
    `Customer: <a href="tg://user?id=${user.platformUserId}">${escapeHtml(user.displayName || 'open chat')}</a> ${user.username ? '@' + escapeHtml(user.username) : ''} (tg ${user.platformUserId}, ${user.language})`,
    user.phone ? `Phone: <code>${escapeHtml(user.phone)}</code>` : 'Phone: not shared',
    `Created: ${formatDate(o.createdAt, 'en')}`,
    `Title: ${escapeHtml(o.title)}`,
    o.planName ? `Plan picked: ${escapeHtml(o.planName)}${o.variantId ? ' (verified price)' : ' (price read from site, please confirm)'}` : '',
    o.link ? `Link: ${escapeHtml(o.link)}` : '',
    o.details ? `Details:\n<blockquote>${escapeHtml(o.details.slice(0, 1500))}</blockquote>` : '',
    `Item: ${m(o.itemAmountMinor, o.itemCurrency)} · Fee: ${m(o.feeMinor, o.itemCurrency)} · Total: ${m(o.totalMinor, o.itemCurrency)}`,
    o.payAmountMinor !== null ? `Pays: ${m(o.payAmountMinor, o.payCurrency)} via ${o.paymentMethodId} (rate ${o.fxRate})` : '',
    ...(await ctx.paychi.gateway.paymentsForOrder(o.id)).slice(0, 3).map(p => `🏦 ${p.ref} · ${m(p.amountMinor, p.currency)} · card ${p.cardId ?? '-'} · ${p.status}${p.verifiedBy ? ` (${p.verifiedBy})` : ''}`),
    `Files: ${files.length} · Login details: ${o.hasCredentials ? 'yes' : 'no'}`,
    o.quoteNote ? `Quote note: ${escapeHtml(o.quoteNote)}` : '',
    o.detected ? `🔎 Detected: ${formatMoney(o.detected.amountMinor, o.detected.currency)} (${o.detected.source}, ${o.detected.confidence})${o.detected.note ? ' · ' + escapeHtml(o.detected.note) : ''}` : '',
    ...(await ctx.paychi.orders.messages(o.id, 5)).map(msg => `${msg.sender === 'customer' ? '👤' : '🛠'} ${escapeHtml(msg.text.slice(0, 200))}`),
  ].filter(Boolean);

  const kb = new InlineKeyboard();
  if (['submitted', 'quoted', 'awaiting_payment'].includes(o.status)) {
    if (o.detected) kb.text(`✅ Quote ${formatMoney(o.detected.amountMinor, o.detected.currency)}`, `adm:qdet:${o.ref}`).row();
    kb.text('💲 Set quote', `adm:quote:${o.ref}`).text('🔎 Detect price', `adm:det:${o.ref}`).row();
  }
  kb.text('💬 Message customer', `adm:msg:${o.ref}`);
  if (o.link) kb.text('📋 Site plans', `adm:plans:${o.ref}`);
  kb.row();
  if (o.status === 'payment_submitted') kb.text('✅ Payment OK', `adm:paid:${o.ref}`).text('⚠️ Payment problem', `adm:pp:${o.ref}`).row();
  if (o.status === 'paid') kb.text(demoPaid ? '📦 Complete (test payment)' : '📦 Complete', demoPaid ? `adm:donetest:${o.ref}` : `adm:done:${o.ref}`).row();
  if (!demoPaid && (o.status === 'paid' || o.status === 'completed')) kb.text('💰 Purchase cost 🔵', `fin:o:${o.ref}`).row();
  if (files.length) kb.text(`📎 Files (${files.length})`, `adm:files:${o.ref}`);
  if (o.hasCredentials && !TERMINAL.includes(o.status)) kb.text('🔐 Show login', `adm:cred:${o.ref}`);
  kb.row();
  if (!TERMINAL.includes(o.status)) kb.text('⛔ Reject', `adm:rej:${o.ref}`).row();
  kb.text('🔙 Queue', 'adm:q');
  await show(ctx, lines.join('\n'), kb);
}

staff.callbackQuery(/^adm:o:(PC-\w+)$/, async ctx => { await ctx.answerCallbackQuery(); await adminOrderView(ctx, ctx.match[1]!); });

// Plans read from the order's site. Approving them makes them exact prices that auto-quote for customers.
staff.callbackQuery(/^adm:plans:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const o = await ctx.paychi.orders.get(ctx.match[1]!);
  if (!o.link) return;
  await show(ctx, `🔎 Reading plans for ${escapeHtml(o.link)}…`);
  const { verified, drafted, pageUrl } = await ctx.paychi.pricing.plansFor(o.link);
  const lines = [
    `<b>Plans for ${o.ref}</b>${pageUrl ? `\nFrom: ${escapeHtml(pageUrl)}` : ''}`,
    ...verified.map(p => `✅ ${escapeHtml(p.name)}: ${formatMoney(p.amountMinor, p.currency)}`),
    ...drafted.map(p => `≈ ${escapeHtml(p.name)}: ${formatMoney(p.amountMinor, p.currency)}`),
  ];
  if (!verified.length && !drafted.length) lines.push('No plans found on this site. Set the quote by hand.');
  const kb = new InlineKeyboard();
  if (drafted.length) kb.text(`✅ Approve ${drafted.length} plan(s) as exact prices`, `adm:plansok:${o.ref}`).row();
  kb.text('🔙 Order', `adm:o:${o.ref}`);
  if (drafted.length) lines.push('', 'Check these against the site (region and currency matter). Once approved, customers who pick them get an instant quote.');
  await show(ctx, lines.join('\n'), kb);
});

staff.callbackQuery(/^adm:plansok:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const o = await ctx.paychi.orders.get(ctx.match[1]!);
  if (!o.link || !o.merchantHost) return;
  const { drafted } = await ctx.paychi.pricing.plansFor(o.link);
  await ctx.paychi.pricing.approvePlans(o.merchantHost, ctx.user.id, drafted);
  await ctx.reply(`✅ ${drafted.length} plan(s) for ${escapeHtml(o.merchantHost)} approved.`, { parse_mode: 'HTML' });
  await adminOrderView(ctx, o.ref);
});

/** "spotify.com", "www.spotify.com/premium" or a full link -> "spotify.com". */
function siteHost(input: string): string | null {
  const host = hostOf(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  return host && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+$/.test(host) ? host : null;
}

const PLAN_USAGE = 'Teach an exact price:\n<code>/plan spotify.com Duo monthly 18.99 USD</code>\n\nSee and remove taught prices:\n<code>/plans spotify.com</code>';

// Teaches a price before the first order. The site stays out of the customer catalog until an order for it is paid.
staff.command('plan', async ctx => {
  const m = ctx.match.trim().match(/^(\S+)\s+([\s\S]+?)\s+(\S+)\s+([A-Za-z]{3,4})$/);
  const host = m && siteHost(m[1]!);
  const currency = m ? normalizeCurrency(m[4]!) : '';
  const amountMinor = m ? parseAmount(m[3]!, currency) : null;
  if (!m || !host || !amountMinor) return ctx.reply(PLAN_USAGE, { parse_mode: 'HTML' });
  const allowed = ctx.paychi.config.itemCurrencies;
  if (!allowed.includes(currency)) return ctx.reply(`Currency must be one of: ${allowed.join(', ')}.`);
  const name = normalizePlanName(m[2]!);
  if (name.length > 60) return ctx.reply('The plan name is too long (60 characters at most).');
  await ctx.paychi.pricing.approvePlans(host, ctx.user.id, [{ name, amountMinor, currency, source: 'operator' }]);
  await ctx.reply(`✅ Saved. Customers who pick this plan get an instant quote.`);
  await sitePlansView(ctx, host);
});

async function sitePlansView(ctx: BotContext, host: string) {
  const taught = await ctx.paychi.catalog.verifiedPlansForHost(host);
  const { drafted, pageUrl } = await ctx.paychi.pricing.plansFor(`https://${host}/`);
  const lines = [
    `<b>Plans for ${escapeHtml(host)}</b>`,
    ...taught.map(v => `✅ ${escapeHtml(v.labelEn)}: ${formatMoney(v.amountMinor!, v.currency!)}`),
    ...drafted.map(p => `≈ ${escapeHtml(p.name)}: ${formatMoney(p.amountMinor, p.currency)}`),
  ];
  if (!taught.length && !drafted.length) lines.push('None. Requests for this site go to an operator.');
  if (drafted.length) lines.push('', `≈ read from ${escapeHtml(pageUrl ?? host)}. Check the price, then approve a plan by sending:`,
    ...drafted.map(p => `<code>/plan ${escapeHtml(host)} ${escapeHtml(p.name)} ${formatMoney(p.amountMinor, p.currency)}</code>`));
  const kb = new InlineKeyboard();
  for (const v of taught) kb.text(`🗑 Remove ${v.labelEn}`.slice(0, 60), `adm:plrm:${v.id}`).row();
  kb.text('🔙 Admin', 'adm:home');
  await show(ctx, lines.join('\n'), kb);
}

staff.command('plans', async ctx => {
  const host = siteHost(ctx.match.trim());
  if (!host) return ctx.reply(PLAN_USAGE, { parse_mode: 'HTML' });
  await sitePlansView(ctx, host);
});

staff.callbackQuery(/^adm:plrm:(\d+)$/, async ctx => {
  await ctx.answerCallbackQuery({ text: 'Removed' });
  const v = await ctx.paychi.catalog.variant(Number(ctx.match[1]));
  await ctx.paychi.pricing.removePlan(v.id, ctx.user.id);
  const product = await ctx.paychi.catalog.product(v.productId);
  if (product.merchantHosts[0]) await sitePlansView(ctx, product.merchantHosts[0]);
});

staff.callbackQuery(/^adm:files:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const o = await ctx.paychi.orders.get(ctx.match[1]!);
  for (const f of await ctx.paychi.orders.attachments(o.id)) {
    const caption = `${o.ref} · ${f.kind}${f.text ? ': ' + f.text.slice(0, 900) : ''}`;
    if (f.fileRef === 'text') await ctx.reply(caption);
    else await sendStoredFile(ctx, ctx.chat!.id, f.fileRef, caption);
  }
});

staff.callbackQuery(/^adm:cred:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const secret = await ctx.paychi.orders.revealCredentials(ctx.match[1]!, ctx.user.id);
  if (!secret) return ctx.reply('No login details stored (they are deleted when an order closes).');
  const msg = await ctx.reply(`🔐 ${ctx.match[1]} login (deleted in 60s):\n<tg-spoiler>${escapeHtml(secret)}</tg-spoiler>`, { parse_mode: 'HTML', protect_content: true });
  setTimeout(() => { ctx.api.deleteMessage(msg.chat.id, msg.message_id).catch(() => {}); }, CREDENTIAL_TTL_MS).unref?.();
});

// ---------- quoting ----------

staff.callbackQuery(/^adm:quote:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  ctx.session.step = { name: 'admin_quote', ref: ctx.match[1]! };
  await show(ctx,
    `Send the price for <b>${ctx.match[1]}</b> as\n<code>AMOUNT CURRENCY [fee FEE] </code>\noptionally followed by a note on the next line.\n\nExamples:\n<code>20 USD</code>\n<code>19.99 EUR fee 3</code>`,
    new InlineKeyboard().text('✖️ Cancel', `adm:o:${ctx.match[1]}`));
});

staff.callbackQuery(/^adm:qok:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const q = ctx.session.pendingQuote;
  if (!q || q.ref !== ctx.match[1]) return panel(ctx);
  ctx.session.pendingQuote = undefined;
  await ctx.paychi.orders.setQuote(q.ref, ctx.user.id, q);
  await ctx.reply(`Quote sent for ${q.ref}.`);
  await adminOrderView(ctx, q.ref);
});

async function quotePreview(ctx: BotContext, ref: string, amount: number, currency: string, fee?: number, note?: string) {
  const order = await ctx.paychi.orders.get(ref);
  const categoryId = order.productId ? (await ctx.paychi.catalog.product(order.productId)).categoryId : null;
  let preview;
  try {
    preview = await ctx.paychi.orders.preview(amount, currency, categoryId, fee);
  } catch {
    return ctx.reply(`No FX rate between ${currency} and ${ctx.paychi.config.baseCurrency}. Set one with /rate first.`);
  }
  ctx.session.pendingQuote = { ref, itemAmountMinor: amount, itemCurrency: currency, feeMinor: fee, note };
  const methods = preview.methods.map(q => q.available
    ? `• ${q.method.label.en}: ${formatMoney(q.payAmountMinor!, q.method.currency)}`
    : `• ${q.method.label.en}: unavailable (${q.reason})`);
  const kb = new InlineKeyboard().text('✅ Send quote to customer', `adm:qok:${ref}`).row().text('✏️ Change', `adm:quote:${ref}`).text('✖️ Cancel', `adm:o:${ref}`);
  return ctx.reply([
    `<b>Quote preview ${ref}</b>`,
    `Item: ${formatMoney(amount, currency)}`,
    `Fee: ${formatMoney(preview.feeMinor, currency)}${fee === undefined ? ' (from fee rules)' : ' (manual)'}`,
    ...(fee === undefined ? preview.feeBreakdown.map(b => `   ${b.id}: ${formatMoney(b.minor, currency)}`) : []),
    `Total: ${formatMoney(preview.totalMinor, currency)}`,
    '', ...methods,
    note ? `\nNote: ${escapeHtml(note)}` : '',
  ].join('\n'), { parse_mode: 'HTML', reply_markup: kb });
}

staff.callbackQuery(/^adm:qdet:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const o = await ctx.paychi.orders.get(ctx.match[1]!);
  if (!o.detected) return adminOrderView(ctx, o.ref);
  await quotePreview(ctx, o.ref, o.detected.amountMinor, o.detected.currency);
});

staff.callbackQuery(/^adm:det:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery({ text: 'Looking for the price…' });
  const found = await ctx.paychi.pricing.detectForOrder(ctx.match[1]!, ctx.loadFile);
  if (!found) await ctx.reply(`No price found for ${ctx.match[1]}.${ctx.paychi.pricing.detector.aiEnabled ? '' : ' (AI reading is off: set ANTHROPIC_API_KEY to read invoices and unclear pages.)'}`);
  await adminOrderView(ctx, ctx.match[1]!);
});

staff.callbackQuery(/^adm:msg:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  ctx.session.step = { name: 'admin_msg', ref: ctx.match[1]! };
  await ctx.reply(`Type your message to the customer of <b>${ctx.match[1]}</b>:`, { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('✖️ Cancel', `adm:o:${ctx.match[1]}`) });
});

// ---------- payment and closing ----------

staff.callbackQuery(/^adm:paid:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  await ctx.paychi.orders.verifyPayment(ctx.match[1]!, ctx.user.id);
  await adminOrderView(ctx, ctx.match[1]!);
});

// A test-paid order: make the operator say yes before delivering anything.
staff.callbackQuery(/^adm:donetest:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const ref = ctx.match[1]!;
  await show(ctx, `<b>${ref}</b>\n🧪 This order was paid with a <b>TEST payment</b>. No money was received.\nComplete it anyway?`,
    new InlineKeyboard().text('Yes, complete it', `adm:done:${ref}`).row().text('✖️ Cancel', `adm:o:${ref}`));
});

for (const [cb, step, prompt] of [
  ['pp', 'admin_payment_problem', 'What is wrong with the payment? This is sent to the customer.'],
  ['rej', 'admin_reject', 'Why can this order not be done? This is sent to the customer.'],
  ['done', 'admin_complete', 'Send the delivery for the customer: a note, a gift code, or a photo/file with a caption.'],
] as const) {
  staff.callbackQuery(new RegExp(`^adm:${cb}:(PC-\\w+)$`), async ctx => {
    await ctx.answerCallbackQuery();
    const ref = ctx.match![1]!;
    ctx.session.step = { name: step, ref };
    await show(ctx, `<b>${ref}</b>\n${prompt}`, new InlineKeyboard().text('✖️ Cancel', `adm:o:${ref}`));
  });
}

// ---------- products (built from paid orders) ----------

async function productsView(ctx: BotContext) {
  ctx.session.step = undefined;
  const products = await ctx.paychi.catalog.all();
  const kb = new InlineKeyboard();
  for (const p of products) {
    kb.text(`${p.featured ? '⭐ ' : ''}${p.active ? '' : '🚫 '}${p.nameEn} · ${p.timesOrdered}×`, `adm:p:${p.id}`).row();
  }
  kb.text('🔙 Admin', 'adm:home');
  await show(ctx, products.length
    ? '<b>Products</b>\nEvery site you have completed an order for lands here automatically. ⭐ = pinned to the customers\' main menu, 🚫 = hidden.'
    : 'No products yet. They appear here automatically when you complete an order with a link.', kb);
}

async function productView(ctx: BotContext, id: number) {
  ctx.session.step = undefined;
  const p = await ctx.paychi.catalog.product(id);
  const kb = new InlineKeyboard()
    .text(p.featured ? '☆ Unpin' : '⭐ Pin to main menu', `adm:pf:${p.id}`);
  if (p.featured) kb.text('⬆️', `adm:pu:${p.id}`).text('⬇️', `adm:pd:${p.id}`);
  kb.row()
    .text(p.active ? '🚫 Hide' : '👁 Show', `adm:pa:${p.id}`)
    .text('✏️ Rename', `adm:pr:${p.id}`).row()
    .text('🔙 Products', 'adm:prods');
  await show(ctx, [
    `<b>${escapeHtml(p.nameEn)}</b> / ${escapeHtml(p.nameFa)}`,
    `Sites: ${p.merchantHosts.map(escapeHtml).join(', ') || '-'}`,
    `Completed orders: ${p.timesOrdered}`,
    `Status: ${p.active ? 'visible' : 'hidden'}${p.featured ? ', pinned' : ''}`,
    brandLine(await ctx.paychi.catalog.brandOf(p.id), p.id),
  ].join('\n'), kb);
}

function brandLine(b: Brand | null, productId: number) {
  if (!b) return `Brand: none. Set one with /brand ${productId} &lt;slug&gt; (see /brands). The popular section only shows products with a brand icon.`;
  return `Brand: ${escapeHtml(b.nameEn)} (${b.slug}) · icon ${b.icon ? escapeHtml(b.icon) : 'missing'}`;
}

/** /brands lists the brands; /brand <product id> <slug|none> links a product to one. */
staff.command('brands', async ctx => {
  const list = await ctx.paychi.catalog.brands();
  await ctx.reply(['<b>Brands</b>', ...list.map(b => `${b.icon ? '🖼' : '▫️'} <code>${b.slug}</code> ${escapeHtml(b.nameEn)}`)].join('\n'), { parse_mode: 'HTML' });
});
staff.command('brand', async ctx => {
  const [id, slug] = (ctx.match ?? '').trim().split(/\s+/);
  if (!id || !/^\d+$/.test(id) || !slug) return ctx.reply('Usage: /brand <product id> <brand slug | none>');
  try {
    await ctx.paychi.catalog.setBrand(Number(id), slug === 'none' ? null : slug);
  } catch (err) {
    if (err instanceof PaychiError && err.code === 'not_found') return ctx.reply(`No brand "${slug}". See /brands.`);
    throw err;
  }
  await productView(ctx, Number(id));
});

staff.command('products', productsView);
staff.callbackQuery('adm:prods', async ctx => { await ctx.answerCallbackQuery(); await productsView(ctx); });
staff.callbackQuery(/^adm:p:(\d+)$/, async ctx => { await ctx.answerCallbackQuery(); await productView(ctx, Number(ctx.match[1])); });
staff.callbackQuery(/^adm:p([fuda]):(\d+)$/, async ctx => {
  const [action, id] = [ctx.match[1], Number(ctx.match[2])];
  const p = await ctx.paychi.catalog.product(id);
  if (action === 'f') {
    try { await ctx.paychi.catalog.setFeatured(id, !p.featured); } catch (err) {
      if (err instanceof PaychiError && err.code === 'brand_icon_required') {
        return ctx.answerCallbackQuery({ text: 'Needs a brand with a .png icon first: /brand ' + id + ' <slug>', show_alert: true });
      }
      throw err;
    }
  }
  await ctx.answerCallbackQuery();
  if (action === 'u') await ctx.paychi.catalog.move(id, -1);
  if (action === 'd') await ctx.paychi.catalog.move(id, 1);
  if (action === 'a') await ctx.paychi.catalog.setActive(id, !p.active);
  await productView(ctx, id);
});
staff.callbackQuery(/^adm:pr:(\d+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  ctx.session.step = { name: 'admin_rename', productId: Number(ctx.match[1]) };
  await ctx.reply('Send the new name as <code>English name | نام فارسی</code>', { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('✖️ Cancel', `adm:p:${ctx.match[1]}`) });
});

// ---------- FX rates ----------

async function ratesView(ctx: BotContext) {
  const rates = await ctx.paychi.rates.list();
  const lines = rates.map(r => `${r.base}/${r.quote} = ${r.rate.toLocaleString('en-US')} · ${r.updatedBy ?? ''} · ${formatDate(r.updatedAt, 'en')}`);
  const auto = ctx.paychi.config.fx.autoUpdate ? `Updated automatically every ${ctx.paychi.config.fx.intervalMinutes} min (tgju, Nobitex).` : 'Automatic updates are off.';
  await show(ctx, `<b>FX rates</b>\n${lines.join('\n') || 'None set.'}\n\n${auto}\nOverride with <code>/rate USD IRR 1000000</code> (IRR per 1 USD); the next automatic update replaces it.`,
    new InlineKeyboard().text('🔄 Refresh now', 'adm:fx').row().text('🔙 Admin', 'adm:home'));
}
staff.callbackQuery('adm:rates', async ctx => { await ctx.answerCallbackQuery(); await ratesView(ctx); });
staff.command('rates', ratesView);
staff.callbackQuery('adm:fx', async ctx => {
  const results = await ctx.paychi.rates.refresh(ctx.paychi.config);
  const failed = results.filter(r => r.skipped === 'all sources failed').map(r => r.pair);
  await ctx.answerCallbackQuery({ text: failed.length ? `No live rate for ${failed.join(', ')}` : 'Rates updated' });
  await ratesView(ctx);
});
staff.command('rate', async ctx => {
  const [base, quote, value] = (ctx.match ?? '').trim().split(/\s+/);
  const rate = Number(value?.replace(/,/g, ''));
  if (!base || !quote || !(rate > 0)) return ctx.reply('Usage: /rate USD IRR 1000000');
  await ctx.paychi.rates.set(base, quote, rate, `tg:${ctx.from!.id}`);
  await ratesView(ctx);
});

// ---------- free-form input for admin steps ----------

staff.on('message', async (ctx, next) => {
  const step = ctx.session.step;
  if (!step) return next();
  const text = (ctx.message.text ?? ctx.message.caption ?? '').trim();

  switch (step.name) {
    case 'admin_quote': {
      const [first = '', ...rest] = text.split('\n');
      const m = first.match(/^([\d.,]+)\s+([A-Za-z]{3,4})(?:\s+fee\s+([\d.,]+))?$/i);
      const currency = m ? normalizeCurrency(m[2]!) : '';
      const amount = m ? parseAmount(m[1]!, currency) : null;
      const fee = m?.[3] !== undefined ? parseAmount(m[3], currency) ?? 0 : undefined;
      if (!m || !amount) return ctx.reply('Could not read that. Example: 20 USD  or  20 USD fee 3');
      ctx.session.step = undefined;
      return quotePreview(ctx, step.ref, amount, currency, fee, rest.join('\n').trim() || undefined);
    }
    case 'admin_rename': {
      const [en, fa] = text.split('|').map(x => x.trim());
      if (!en || !fa) return ctx.reply('Please send both names: English name | نام فارسی');
      await ctx.paychi.catalog.rename(step.productId, en, fa);
      return productView(ctx, step.productId);
    }
    case 'admin_msg': {
      if (!text) return ctx.reply('Type the message for the customer.');
      ctx.session.step = undefined;
      const { order } = await ctx.paychi.orders.operatorMessage(step.ref, ctx.user.id, text);
      await messageCustomer(ctx.paychi, ctx.api, order, text);
      return ctx.reply(`Sent to the customer of ${order.ref}.`, { reply_markup: new InlineKeyboard().text('Open order', `adm:o:${order.ref}`) });
    }
    case 'admin_payment_problem': {
      if (!text) return ctx.reply('Please type the problem.');
      ctx.session.step = undefined;
      await ctx.paychi.orders.rejectPayment(step.ref, ctx.user.id, text);
      return adminOrderView(ctx, step.ref);
    }
    case 'admin_reject': {
      if (!text) return ctx.reply('Please type a reason.');
      ctx.session.step = undefined;
      await ctx.paychi.orders.reject(step.ref, ctx.user.id, text);
      return adminOrderView(ctx, step.ref);
    }
    case 'admin_complete': {
      const m = ctx.message;
      const file = m.photo?.length
        ? { platform: 'telegram' as const, fileRef: 'photo:' + m.photo[m.photo.length - 1]!.file_id }
        : m.document ? { platform: 'telegram' as const, fileRef: 'document:' + m.document.file_id } : undefined;
      if (!text && !file) return ctx.reply('Send a note or a file.');
      ctx.session.step = undefined;
      await ctx.paychi.orders.complete(step.ref, ctx.user.id, text, file);
      await adminOrderView(ctx, step.ref);
      return offerPurchase(ctx, step.ref);
    }
  }
  return next();
});
