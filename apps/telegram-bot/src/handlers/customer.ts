import { Composer, InlineKeyboard, Keyboard } from 'grammy';
import { extractUrls, formatMoney, hostOf, isTopUp, planScore, planWordsIn, fromText, isInvoiceLink, normalizePersianPrice, normalizeRef, parseAmount, PaychiError } from '@paychi/core';
import type { Order, PlanOffer } from '@paychi/core';
import type { BotContext, Draft } from '../context.ts';
import { escapeHtml, t } from '../i18n.ts';
import { homeButton, languageKeyboard, mainMenu, orderKeyboard, orderText, payMethodsKeyboard, paymentInstructions } from '../views.ts';
import { errorKey, fileFromMessage, show } from '../util.ts';
import { alertOperators, operatorTargets } from '../notify.ts';

export const customer = new Composer<BotContext>();

const draftAad = (ctx: BotContext) => `draft:${ctx.user.id}`;

const REF_RE = /\bPC-?[2-9A-Z]{6}\b/i;

export async function menuKeyboard(ctx: BotContext) {
  // Top 3 services: pinned ones first, then the most ordered.
  return mainMenu(ctx.lang, ctx.isStaff, await ctx.paychi.catalog.storefront(12));
}

async function home(ctx: BotContext) {
  ctx.session.step = undefined;
  ctx.session.draft = undefined;
  await show(ctx, t(ctx.lang, 'menu_title'), await menuKeyboard(ctx));
}

customer.command('start', async ctx => {
  ctx.session.step = undefined;
  ctx.session.draft = undefined;
  const payload = ctx.match?.trim();
  if (payload && REF_RE.test(payload)) return viewOrder(ctx, payload);
  await ctx.reply(t(ctx.lang, 'choose_language'), { reply_markup: languageKeyboard() });
});
customer.command('menu', home);
customer.command('help', ctx => ctx.reply(t(ctx.lang, 'help'), { parse_mode: 'HTML', reply_markup: homeButton(ctx.lang) }));
customer.command('orders', ctx => listOrders(ctx));
customer.command('cancel', home);

customer.callbackQuery('m:home', async ctx => { await ctx.answerCallbackQuery(); await home(ctx); });
customer.callbackQuery('m:help', async ctx => { await ctx.answerCallbackQuery(); await show(ctx, t(ctx.lang, 'help'), homeButton(ctx.lang)); });
customer.callbackQuery('m:lang', async ctx => { await ctx.answerCallbackQuery(); await show(ctx, t(ctx.lang, 'choose_language'), languageKeyboard()); });
customer.callbackQuery(/^lang:(fa|en)$/, async ctx => {
  const lang = ctx.match[1] as 'fa' | 'en';
  await ctx.paychi.users.setLanguage(ctx.user.id, lang);
  ctx.lang = lang;
  await ctx.answerCallbackQuery();
  await show(ctx, t(lang, 'welcome'));
  await ctx.reply(t(lang, 'menu_title'), { reply_markup: await menuKeyboard(ctx) });
});

// ---------- custom payment request ----------

const draftKb = (ctx: BotContext) => new InlineKeyboard().text(t(ctx.lang, 'btn_continue'), 'req:next').text(t(ctx.lang, 'btn_cancel'), 'm:home');

customer.callbackQuery('req:new', async ctx => {
  await ctx.answerCallbackQuery();
  ctx.session.draft = { details: [], files: [] };
  ctx.session.step = { name: 'req_details' };
  await show(ctx, t(ctx.lang, 'req_intro'), new InlineKeyboard().text(t(ctx.lang, 'btn_cancel'), 'm:home'));
});

customer.callbackQuery('req:next', async ctx => {
  await ctx.answerCallbackQuery();
  const d = ctx.session.draft;
  if (!d) return home(ctx);
  if (!d.details.length && !d.files.length) return show(ctx, t(ctx.lang, 'req_need_details'), draftKb(ctx));
  ctx.session.step = undefined;
  const all = d.details.join('\n');
  const url = extractUrls(all)[0];
  // «حساب aeza.net م رو شارژ کن»: they want money added to an account, not a plan.
  if (isTopUp(all) && !(url && isInvoiceLink(url))) {
    const site = url ?? (await ctx.paychi.pricing.understand(all))?.url;
    return showTopUp(ctx, site ? hostOf(site)?.replace(/^www\./, '') ?? site : null);
  }
  if (url && await showPlans(ctx, url, planWordsIn(d.details.join('\n')))) return;
  if (!url) {
    // No link: maybe they named the service, e.g. «اشتراک کلاد مکس میخواستم».
    const intent = await ctx.paychi.pricing.understand(d.details.join('\n'));
    if (intent) {
      d.details.push(intent.url); // so the order knows the site, like a pasted link
      if (await showPlans(ctx, intent.url, intent.planWords)) return;
    }
  }
  await askPriceNote(ctx, url ? t(ctx.lang, isInvoiceLink(url) ? 'req_invoice_link' : 'plans_none') + '\n\n' : '');
});

/**
 * When we can't price it ourselves: the customer sends the price they see and
 * what exactly to pay, in their own words, and an operator checks it.
 */
async function askPriceNote(ctx: BotContext, intro = '') {
  ctx.session.step = { name: 'req_note' };
  const kb = new InlineKeyboard().text(t(ctx.lang, 'btn_check_for_me'), 'req:cur:none').row().text(t(ctx.lang, 'btn_cancel'), 'm:home');
  await show(ctx, intro + t(ctx.lang, 'req_note_q'), kb);
}

const TOP_UP_USD = [10, 25, 50, 100];

/** Asks how much to add to their account, unless the message already says. */
async function showTopUp(ctx: BotContext, site: string | null) {
  const d = ctx.session.draft!;
  d.planName = undefined; // a top-up is not a plan: never remember it as one
  d.offer = `Account top-up${site ? ` (${site})` : ''}`;
  const typed = fromText(normalizePersianPrice(d.details.join('\n')));
  if (typed && !typed.note) {
    d.amountMinor = typed.amountMinor; d.currency = typed.currency;
    return askLogin(ctx);
  }
  const kb = new InlineKeyboard();
  for (const [i, usd] of TOP_UP_USD.entries()) {
    const { short } = await planLine(ctx, '', '', usd * 100, 'USD');
    const total = ` → ${short}`;
    kb.text(`$${usd}${total}`, `req:top:${usd}`);
    if (i % 2) kb.row();
  }
  kb.text(t(ctx.lang, 'btn_topup_other'), 'req:other').row().text(t(ctx.lang, 'btn_cancel'), 'm:home');
  // A typed amount ("70 USD", «۵۰ دلار») works too.
  ctx.session.step = { name: 'req_note' };
  await show(ctx, t(ctx.lang, 'topup_q', { site: escapeHtml(site ?? t(ctx.lang, 'topup_your_account')) }), kb);
}

customer.callbackQuery(/^req:top:(\d{1,4})$/, async ctx => {
  await ctx.answerCallbackQuery();
  const d = ctx.session.draft;
  if (!d) return home(ctx);
  d.amountMinor = Number(ctx.match[1]) * 100;
  d.currency = 'USD';
  await askLogin(ctx);
});

/** Total the customer pays for a price, in the first payment method that can take it. */
async function priceWithFee(ctx: BotContext, amountMinor: number, currency: string, categoryId?: string | null) {
  const q = await ctx.paychi.orders.preview(amountMinor, currency, categoryId).catch(() => null);
  if (!q) return null;
  // The rial estimate: from a method customers can use, else from card-to-card before a card is set up.
  const method = q.methods.find(m => m.available) ?? q.methods.find(m => m.reason === 'no_card');
  return { q, method };
}

/**
 * One plan line, toman first with the site's own price beside it:
 * "✅ Pro · monthly: 6,578,000 Toman / original 20.00 USD + fee 2.80 USD".
 * Falls back to the foreign total when there is no rate. `short` is for buttons.
 */
async function planLine(ctx: BotContext, mark: string, name: string, amountMinor: number, currency: string, categoryId?: string | null) {
  const priced = await priceWithFee(ctx, amountMinor, currency, categoryId);
  const price = formatMoney(amountMinor, currency, ctx.lang);
  const total = priced ? formatMoney(priced.q.totalMinor, priced.q.itemCurrency, ctx.lang) : price;
  const fee = priced ? formatMoney(priced.q.feeMinor, priced.q.itemCurrency, ctx.lang) : '?';
  const local = priced?.method?.payAmountMinor !== undefined && currency !== priced.method.method.currency
    ? formatMoney(priced.method.payAmountMinor, priced.method.method.currency, ctx.lang) : null;
  const line = local
    ? t(ctx.lang, 'plan_line_local', { mark, name: escapeHtml(name), local, price, fee })
    : t(ctx.lang, 'plan_line', { mark, name: escapeHtml(name), price, fee, total, pay: '' });
  return { line, short: local ?? total, price };
}

/** "1.00 USD" / "free", and the offer's length in the customer's language. */
function offerText(ctx: BotContext, o: PlanOffer) {
  const price = o.amountMinor ? formatMoney(o.amountMinor, o.currency, ctx.lang) : t(ctx.lang, 'offer_free');
  if (ctx.lang !== 'fa') return { price, length: o.length };
  const n = o.length.match(/\d+/)?.[0];
  const unit = /year/.test(o.length) ? 'سال' : /week/.test(o.length) ? 'هفته' : /day/.test(o.length) ? 'روز' : 'ماه';
  return { price, length: n ? `${n} ${unit}${/first/.test(o.length) ? ' اول' : ''}` : `${unit} اول` };
}

/** Lists the site's plans with our fee included. Returns false when none were found. */
async function showPlans(ctx: BotContext, url: string, planWords: string[] = []): Promise<boolean> {
  await show(ctx, t(ctx.lang, 'plans_looking'));
  const { verified, drafted } = await ctx.paychi.pricing.plansFor(url).catch(() => ({ verified: [], drafted: [] }));
  const plans = [
    ...verified.map(p => ({ name: p.name, amountMinor: p.amountMinor, currency: p.currency, verified: true, offer: p.offer, wasMinor: p.wasMinor })),
    ...drafted.map(p => ({ name: p.name, amountMinor: p.amountMinor, currency: p.currency, verified: false, offer: p.offer, wasMinor: p.wasMinor })),
  ].slice(0, 10);
  if (!plans.length) return false;
  // Put the plan the customer asked for ("کلاد مکس" -> Max) first and point at it.
  const best = planWords.length ? Math.max(0, ...plans.map(p => planScore(p.name, planWords))) : 0;
  if (best > 0) plans.sort((a, b) => planScore(b.name, planWords) - planScore(a.name, planWords));
  const d = ctx.session.draft!;
  d.plans = plans;
  const lines: string[] = [];
  const kb = new InlineKeyboard();
  for (const [i, p] of plans.entries()) {
    const mark = p.verified ? '✅' : '≈';
    const { line, short } = await planLine(ctx, mark, p.name, p.amountMinor, p.currency);
    const picked = best > 0 && planScore(p.name, planWords) === best;
    lines.push((picked ? '👉 ' : '') + line);
    if (p.wasMinor) lines.push(t(ctx.lang, 'plan_was', { price: formatMoney(p.wasMinor, p.currency, ctx.lang) }));
    if (p.offer) lines.push(t(ctx.lang, 'plan_offer', offerText(ctx, p.offer)));
    kb.text(`${picked ? '👉 ' : ''}${mark} ${p.name} · ${short}`.slice(0, 60), `req:plan:${i}`).row();
  }
  if (plans.some(p => p.offer)) lines.push('', t(ctx.lang, 'plans_offer_note'));
  kb.text(t(ctx.lang, 'btn_plan_other'), 'req:other').row().text(t(ctx.lang, 'btn_cancel'), 'm:home');
  let site = url;
  try { site = new URL(url).hostname.replace(/^www\./, ''); } catch { /* keep the raw link */ }
  await show(ctx, t(ctx.lang, 'plans_title', { site: escapeHtml(site), lines: lines.join('\n') }), kb);
  return true;
}

customer.callbackQuery('req:other', async ctx => {
  await ctx.answerCallbackQuery();
  const d = ctx.session.draft;
  if (!d) return home(ctx);
  d.planName = undefined;
  if (!d.offer?.startsWith('Account top-up')) d.offer = undefined;
  await askPriceNote(ctx);
});

customer.callbackQuery(/^req:plan:(\d)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const d = ctx.session.draft;
  const plan = d?.plans?.[Number(ctx.match[1])];
  if (!d || !plan) return home(ctx);
  if (plan.offer) {
    const kb = new InlineKeyboard()
      .text(t(ctx.lang, 'btn_offer', offerText(ctx, plan.offer)), `req:offer:${ctx.match[1]}`).row()
      .text(t(ctx.lang, 'btn_regular', { price: formatMoney(plan.amountMinor, plan.currency, ctx.lang) }), `req:full:${ctx.match[1]}`).row()
      .text(t(ctx.lang, 'btn_cancel'), 'm:home');
    return show(ctx, t(ctx.lang, 'offer_q', { name: escapeHtml(plan.name), ...offerText(ctx, plan.offer) }), kb);
  }
  await pickPlan(ctx, d, plan);
});

async function pickPlan(ctx: BotContext, d: Draft, plan: NonNullable<Draft['plans']>[number]) {
  d.offer = undefined;
  d.planName = plan.name;
  d.amountMinor = plan.amountMinor;
  d.currency = plan.currency;
  await askLogin(ctx);
}

customer.callbackQuery(/^req:(offer|full):(\d)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const d = ctx.session.draft;
  const plan = d?.plans?.[Number(ctx.match[2])];
  if (!d || !plan) return home(ctx);
  if (ctx.match[1] === 'full' || !plan.offer) return pickPlan(ctx, d, plan);
  // No plan name or amount on the order: an operator has to check the customer qualifies, and the
  // offer price must not be remembered as this plan's price for the next customer.
  d.planName = undefined;
  d.amountMinor = undefined;
  d.currency = undefined;
  const o = plan.offer;
  d.offer = `${plan.name}, with the offer: ${o.amountMinor ? formatMoney(o.amountMinor, o.currency) : 'free'} for ${o.length}, then ${formatMoney(plan.amountMinor, plan.currency)}`;
  await askLogin(ctx);
});

customer.callbackQuery(/^req:cur:(\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const d = ctx.session.draft;
  if (!d) return home(ctx);
  if (ctx.match[1] === 'none') {
    d.currency = undefined; d.amountMinor = undefined;
    return askLogin(ctx);
  }
  d.currency = ctx.match[1];
  ctx.session.step = { name: 'req_amount' };
  await show(ctx, t(ctx.lang, 'req_amount_q', { currency: d.currency! }), new InlineKeyboard().text(t(ctx.lang, 'btn_cancel'), 'm:home'));
});

async function askLogin(ctx: BotContext) {
  ctx.session.step = undefined;
  const kb = new InlineKeyboard().text(t(ctx.lang, 'btn_yes_login'), 'req:login:yes').row().text(t(ctx.lang, 'btn_no_login'), 'req:login:no');
  await show(ctx, t(ctx.lang, 'req_login_q'), kb);
}

customer.callbackQuery(/^req:login:(yes|no)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const d = ctx.session.draft;
  if (!d) return home(ctx);
  if (ctx.match[1] === 'yes') {
    if (!ctx.paychi.secrets) return show(ctx, t(ctx.lang, 'credentials_unavailable'), new InlineKeyboard().text(t(ctx.lang, 'btn_no_login'), 'req:login:no'));
    ctx.session.step = { name: 'req_login' };
    return show(ctx, t(ctx.lang, 'req_login_prompt'), new InlineKeyboard().text(t(ctx.lang, 'btn_no_login'), 'req:login:no'));
  }
  d.credentials = undefined;
  await showSummary(ctx);
});

async function showSummary(ctx: BotContext) {
  ctx.session.step = undefined;
  const d = ctx.session.draft!;
  const lines: string[] = [];
  if (d.productId) {
    const p = await ctx.paychi.catalog.product(d.productId);
    lines.push(t(ctx.lang, 'sum_service', { name: escapeHtml(ctx.lang === 'fa' ? p.nameFa : p.nameEn) }));
  }
  if (d.details.length) lines.push(t(ctx.lang, 'sum_details', { details: escapeHtml(d.details.join('\n').slice(0, 1500)) }));
  if (d.files.length) lines.push(t(ctx.lang, 'sum_files', { count: d.files.length }));
  if (d.offer) lines.push(t(ctx.lang, 'sum_plan', { name: escapeHtml(d.offer) }));
  if (d.planName) lines.push(t(ctx.lang, 'sum_plan', { name: escapeHtml(d.planName) }));
  lines.push(d.amountMinor && d.currency
    ? t(ctx.lang, 'sum_price', { price: formatMoney(d.amountMinor, d.currency, ctx.lang) })
    : t(ctx.lang, 'sum_price_unknown'));
  if (d.amountMinor && d.currency && !d.productId) {
    const priced = await priceWithFee(ctx, d.amountMinor, d.currency);
    if (priced) {
      const pay = priced.method?.payAmountMinor !== undefined
        ? ` ≈ ${formatMoney(priced.method.payAmountMinor, priced.method.method.currency, ctx.lang)}` : '';
      lines.push(t(ctx.lang, 'sum_total', { total: formatMoney(priced.q.totalMinor, priced.q.itemCurrency, ctx.lang) + pay }));
    }
  }
  lines.push(t(ctx.lang, 'sum_login', { value: t(ctx.lang, d.credentials ? 'yes' : 'no') }));
  // A confirmed plan price is quoted on the spot, so the next screen is the payment.
  const instant = !!d.planName && !!d.plans?.some(p => p.verified && p.name === d.planName && p.amountMinor === d.amountMinor);
  const kb = new InlineKeyboard().text(t(ctx.lang, instant ? 'btn_submit_pay' : 'btn_submit'), 'req:submit').row()
    .text(t(ctx.lang, 'btn_restart'), d.productId ? `cat:p:${d.productId}` : 'req:new').text(t(ctx.lang, 'btn_cancel'), 'm:home');
  await show(ctx, t(ctx.lang, 'req_summary', { summary: lines.join('\n') }), kb);
}

customer.callbackQuery('req:submit', async ctx => {
  await ctx.answerCallbackQuery();
  const d = ctx.session.draft;
  if (!d) return home(ctx);
  // Drop the draft (and the encrypted credentials in it) before anything else can fail.
  ctx.session.draft = undefined;
  ctx.session.step = undefined;
  const details = [...(d.offer ? [`Wants: ${d.offer}`] : []), ...d.details].join('\n');
  const credentials = d.credentials ? ctx.paychi.secrets!.decrypt(d.credentials, draftAad(ctx)) : undefined;
  const order = d.productId
    ? await ctx.paychi.orders.createFromCatalog(ctx.user.id, { productId: d.productId, variantId: d.variantId, details, credentials })
    : await ctx.paychi.orders.createCustom(ctx.user.id, {
        details, files: d.files, itemAmountMinor: d.amountMinor, itemCurrency: d.currency, credentials, planName: d.planName,
      });
  for (const f of d.productId ? d.files : []) await ctx.paychi.orders.addFile(order.ref, ctx.user.id, f);
  if (order.status === 'quoted') {
    await showPayStep(ctx, order, t(ctx.lang, 'req_submitted_quoted', { ref: order.ref }) + '\n\n' + orderText(ctx.paychi, order, ctx.lang));
  } else {
    await show(ctx, t(ctx.lang, 'req_submitted', { ref: order.ref }),
      new InlineKeyboard().text(t(ctx.lang, 'btn_view_order'), `ord:v:${order.ref}`).row().text(t(ctx.lang, 'btn_home'), 'm:home'));
  }
  if (!ctx.user.phone) await askPhone(ctx);
});

// ---------- phone number (optional, so operators can call) ----------

export async function askPhone(ctx: BotContext) {
  const kb = new Keyboard().requestContact(t(ctx.lang, 'btn_share_phone')).row().text(t(ctx.lang, 'btn_skip')).oneTime().resized();
  await ctx.reply(t(ctx.lang, 'phone_ask'), { reply_markup: kb });
}

customer.on('message:contact', async ctx => {
  const c = ctx.message.contact;
  // Only accept the user's own number, not a forwarded contact card.
  if (c.user_id !== ctx.from.id) return ctx.reply(t(ctx.lang, 'phone_ask'));
  await ctx.paychi.users.setPhone(ctx.user.id, c.phone_number);
  await ctx.reply(t(ctx.lang, 'phone_saved'), { reply_markup: { remove_keyboard: true } });
});

customer.hears([t('fa', 'btn_skip'), t('en', 'btn_skip')], async (ctx, next) => {
  if (ctx.session.step) return next();
  await ctx.reply(t(ctx.lang, 'phone_skipped'), { reply_markup: { remove_keyboard: true } });
});

// ---------- catalog ----------

customer.callbackQuery('cat:home', async ctx => {
  await ctx.answerCallbackQuery();
  const products = await ctx.paychi.catalog.storefront(40);
  if (!products.length) return show(ctx, t(ctx.lang, 'catalog_empty'), new InlineKeyboard().text(t(ctx.lang, 'btn_new_request'), 'req:new').row().text(t(ctx.lang, 'btn_home'), 'm:home'));
  const kb = new InlineKeyboard();
  products.forEach((p, i) => {
    kb.text((p.featured ? '⭐ ' : '') + (ctx.lang === 'fa' ? p.nameFa : p.nameEn), `cat:p:${p.id}`);
    if (i % 2 === 1) kb.row();
  });
  kb.row().text(t(ctx.lang, 'btn_new_request'), 'req:new').row().text(t(ctx.lang, 'btn_home'), 'm:home');
  await show(ctx, t(ctx.lang, 'catalog_title'), kb);
});

customer.callbackQuery(/^cat:p:(\d+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const p = await ctx.paychi.catalog.product(Number(ctx.match[1]));
  if (!p.active) return show(ctx, t(ctx.lang, 'catalog_empty'), homeButton(ctx.lang));
  const name = escapeHtml(ctx.lang === 'fa' ? p.nameFa : p.nameEn);
  const variants = (await ctx.paychi.catalog.variants(p.id)).filter(v => v.amountMinor && v.currency);
  // No confirmed plans yet: let the engine read them from the site.
  if (!variants.length && p.merchantHosts[0]) {
    const url = `https://${p.merchantHosts[0]}`;
    ctx.session.draft = { details: [url], files: [] };
    ctx.session.step = undefined;
    if (await showPlans(ctx, url)) return;
  }
  const kb = new InlineKeyboard();
  const lines: string[] = [];
  for (const v of variants) {
    const label = ctx.lang === 'fa' ? v.labelFa : v.labelEn;
    const { line, short } = await planLine(ctx, v.verified ? '✅' : '≈', label, v.amountMinor!, v.currency!, p.categoryId);
    lines.push(line);
    kb.text(`${label} · ${short}`.slice(0, 60), `cat:o:${p.id}:${v.id}`).row();
  }
  kb.text(t(ctx.lang, 'btn_plan_other'), `cat:o:${p.id}:0`).row();
  kb.text(t(ctx.lang, 'btn_home'), 'm:home');
  const text = variants.length
    ? t(ctx.lang, 'product_plans', { name, lines: lines.join('\n') })
    : t(ctx.lang, 'product_page', { name, description: escapeHtml(ctx.lang === 'fa' ? p.descriptionFa : p.descriptionEn) });
  await show(ctx, text, kb);
});

customer.callbackQuery(/^cat:o:(\d+):(\d+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const p = await ctx.paychi.catalog.product(Number(ctx.match[1]));
  const variantId = Number(ctx.match[2]) || undefined;
  ctx.session.draft = { productId: p.id, variantId, details: [], files: [] };
  ctx.session.step = { name: 'cat_details' };
  const v = variantId ? await ctx.paychi.catalog.variant(variantId) : null;
  const name = escapeHtml((ctx.lang === 'fa' ? p.nameFa : p.nameEn) + (v ? ` · ${ctx.lang === 'fa' ? v.labelFa : v.labelEn}` : ''));
  await show(ctx, t(ctx.lang, v ? 'cat_details_plan_q' : 'cat_details_q', { name }),
    new InlineKeyboard().text(t(ctx.lang, 'btn_cancel'), 'm:home'));
});

// ---------- my orders ----------

async function listOrders(ctx: BotContext) {
  const orders = await ctx.paychi.orders.listForUser(ctx.user.id, 10);
  if (!orders.length) return show(ctx, t(ctx.lang, 'orders_empty'), await menuKeyboard(ctx));
  const kb = new InlineKeyboard();
  for (const o of orders) kb.text(`${o.ref} · ${o.title.slice(0, 24)}`, `ord:v:${o.ref}`).row();
  kb.text(t(ctx.lang, 'btn_home'), 'm:home');
  await show(ctx, t(ctx.lang, 'orders_title'), kb);
}

/** A priced order with the payment methods right under the price, plus the usual order buttons. */
async function showPayStep(ctx: BotContext, o: Order, text: string) {
  const kb = await payMethodsKeyboard(ctx.paychi, o, ctx.lang);
  if (!kb) return show(ctx, text + '\n\n' + t(ctx.lang, 'pay_none'), orderKeyboard(o, ctx.lang));
  const rest = orderKeyboard(o, ctx.lang).inline_keyboard.filter(row => !row.some(b => 'callback_data' in b && b.callback_data === `ord:pay:${o.ref}`));
  for (const row of rest) kb.row(...row);
  await show(ctx, text + '\n\n' + t(ctx.lang, 'pay_choose', { ref: o.ref }), kb);
}

/** Online payment chosen: the bank page link for this order (null when it's not an online order). */
async function onlineButton(ctx: BotContext, o: Order): Promise<{ url: string; sandbox: boolean } | null> {
  const m = ctx.paychi.config.paymentMethods.find(pm => pm.id === o.paymentMethodId);
  if (o.status !== 'awaiting_payment' || m?.type !== 'online' || !ctx.paychi.gateway.onlineReady) return null;
  try {
    const { redirectUrl } = await ctx.paychi.gateway.onlineLinkForOrder(o.ref, ctx.user.id);
    return { url: redirectUrl, sandbox: ctx.paychi.gateway.onlineSandbox };
  } catch (err) {
    if (!(err instanceof PaychiError)) throw err;
    await ctx.reply(t(ctx.lang, 'ipg_down'));
    return null;
  }
}

async function viewOrder(ctx: BotContext, ref: string) {
  try {
    const o = await ctx.paychi.orders.getForUser(normalizeRef(ref), ctx.user.id);
    let text = orderText(ctx.paychi, o, ctx.lang);
    if (o.status === 'awaiting_payment') text += '\n\n' + await paymentInstructions(ctx.paychi, o, ctx.lang, ctx.paychi.gateway.demoFor(ctx.isStaff));
    // Priced and not paid yet: the ways to pay come right after the price.
    if (o.status === 'quoted') return showPayStep(ctx, o, text);
    const kb = orderKeyboard(o, ctx.lang, ctx.paychi.gateway.demoFor(ctx.isStaff));
    const online = await onlineButton(ctx, o);
    if (online) {
      if (online.sandbox) text += '\n\n' + t(ctx.lang, 'ipg_sandbox_note');
      return show(ctx, text, InlineKeyboard.from([[InlineKeyboard.url(t(ctx.lang, 'btn_ipg_pay'), online.url)], ...kb.inline_keyboard]));
    }
    await show(ctx, text, kb);
  } catch (err) {
    if (err instanceof PaychiError && err.code === 'not_found') return show(ctx, t(ctx.lang, 'not_found'), homeButton(ctx.lang));
    throw err;
  }
}

customer.callbackQuery('ord:list', async ctx => { await ctx.answerCallbackQuery(); await listOrders(ctx); });
customer.callbackQuery(/^ord:v:(PC-\w+)$/, async ctx => { await ctx.answerCallbackQuery(); await viewOrder(ctx, ctx.match[1]!); });

customer.callbackQuery(/^ord:pay:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const ref = ctx.match[1]!;
  const o = await ctx.paychi.orders.getForUser(normalizeRef(ref), ctx.user.id);
  const kb = await payMethodsKeyboard(ctx.paychi, o, ctx.lang);
  if (!kb) return show(ctx, t(ctx.lang, 'pay_none'), new InlineKeyboard().text(t(ctx.lang, 'btn_back'), `ord:v:${ref}`));
  kb.text(t(ctx.lang, 'btn_back'), `ord:v:${ref}`);
  await show(ctx, t(ctx.lang, 'pay_choose', { ref }), kb);
});

customer.callbackQuery(/^ord:demo:(PC-\w+)$/, async ctx => {
  const order = await ctx.paychi.gateway.demoPay(ctx.match[1]!, ctx.user.id);
  await ctx.answerCallbackQuery({ text: t(ctx.lang, 'demo_paid', { ref: order.ref }) });
  await viewOrder(ctx, order.ref);
});

customer.callbackQuery('ord:soon', ctx => ctx.answerCallbackQuery({ text: t(ctx.lang, 'pay_soon') }));

customer.callbackQuery(/^ord:pm:(PC-\w+):([a-z0-9_]+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const order = await ctx.paychi.orders.choosePaymentMethod(ctx.match[1]!, ctx.user.id, ctx.match[2]!);
  if (order.status === 'paid' && order.payCurrency) {
    // Paid from the wallet: done in one tap.
    const b = await ctx.paychi.wallet.balance(ctx.user.id, order.payCurrency);
    return show(ctx, t(ctx.lang, 'wallet_paid', { ref: order.ref, balance: formatMoney(b.balanceMinor, order.payCurrency, ctx.lang) }),
      new InlineKeyboard().text(t(ctx.lang, 'btn_view_order'), `ord:v:${order.ref}`).text(t(ctx.lang, 'btn_wallet'), 'm:wallet'));
  }
  await viewOrder(ctx, ctx.match[1]!);
});

customer.callbackQuery(/^ord:rcpt:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  ctx.session.step = { name: 'receipt', ref: ctx.match[1]! };
  await show(ctx, t(ctx.lang, 'receipt_prompt'), new InlineKeyboard().text(t(ctx.lang, 'btn_cancel'), `ord:v:${ctx.match[1]}`));
});

customer.callbackQuery(/^ord:login:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  ctx.session.step = { name: 'add_login', ref: ctx.match[1]! };
  await show(ctx, t(ctx.lang, 'req_login_q') + '\n\n' + t(ctx.lang, 'req_login_prompt'), new InlineKeyboard().text(t(ctx.lang, 'btn_cancel'), `ord:v:${ctx.match[1]}`));
});

customer.callbackQuery(/^ord:msg:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const o = await ctx.paychi.orders.getForUser(ctx.match[1]!, ctx.user.id);
  ctx.session.step = { name: 'cust_msg', ref: o.ref };
  await ctx.reply(t(ctx.lang, 'msg_prompt', { ref: o.ref }), { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text(t(ctx.lang, 'btn_cancel'), `ord:v:${o.ref}`) });
});

customer.callbackQuery(/^ord:cx:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const ref = ctx.match[1]!;
  await show(ctx, t(ctx.lang, 'cancel_confirm', { ref }),
    new InlineKeyboard().text(t(ctx.lang, 'btn_confirm_cancel'), `ord:cxy:${ref}`).text(t(ctx.lang, 'btn_back'), `ord:v:${ref}`));
});

customer.callbackQuery(/^ord:cxy:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const o = await ctx.paychi.orders.cancel(ctx.match[1]!, ctx.user.id);
  await show(ctx, t(ctx.lang, 'order_cancelled', { ref: o.ref }), homeButton(ctx.lang));
});

// ---------- free-form input, routed by the current step ----------

customer.on('message', async (ctx, next) => {
  // Staff commands (/plan https://…) are not request details, even in the middle of a request.
  if (ctx.isStaff && ctx.message.entities?.some(e => e.type === 'bot_command' && e.offset === 0)) return next();
  const step = ctx.session.step;
  const text = ctx.message.text?.trim() ?? '';
  const file = fileFromMessage(ctx);

  switch (step?.name) {
    case 'req_details': {
      const d = ctx.session.draft!;
      if (file) d.files.push(file);
      if (file?.text) d.details.push(file.text);
      else if (text) d.details.push(text);
      return ctx.reply(t(ctx.lang, 'req_got', { count: d.details.length + d.files.length }), { reply_markup: draftKb(ctx) });
    }
    case 'cat_details': {
      const d = ctx.session.draft!;
      if (file) d.files.push(file);
      const body = file?.text ?? text;
      if (body) d.details.push(body);
      return askLogin(ctx);
    }
    case 'req_amount': {
      const d = ctx.session.draft!;
      const amount = parseAmount(text, d.currency!);
      if (!amount) return ctx.reply(t(ctx.lang, 'req_amount_bad'));
      d.amountMinor = amount;
      return askLogin(ctx);
    }
    case 'req_note': {
      const d = ctx.session.draft!;
      if (file) d.files.push(file);
      const body = file?.text ?? text;
      if (!body && !file) return ctx.reply(t(ctx.lang, 'req_note_q'), { parse_mode: 'HTML' });
      if (body) d.details.push(body);
      // Use the price they typed, if there is exactly one; the operator still checks it.
      const typed = body ? fromText(normalizePersianPrice(body)) : null;
      if (typed && !typed.note) { d.amountMinor = typed.amountMinor; d.currency = typed.currency; }
      else { d.amountMinor = undefined; d.currency = undefined; }
      await ctx.reply(t(ctx.lang, 'req_note_saved'));
      return askLogin(ctx);
    }
    case 'req_login': {
      if (!text) return ctx.reply(t(ctx.lang, 'req_login_prompt'));
      await ctx.deleteMessage().catch(() => {});
      ctx.session.draft!.credentials = ctx.paychi.secrets!.encrypt(text, draftAad(ctx));
      await ctx.reply(t(ctx.lang, 'req_login_saved'));
      return showSummary(ctx);
    }
    case 'add_login': {
      if (!text) return ctx.reply(t(ctx.lang, 'req_login_prompt'));
      ctx.session.step = undefined;
      await ctx.deleteMessage().catch(() => {});
      await ctx.paychi.orders.addCredentials(step.ref, ctx.user.id, text);
      return ctx.reply(t(ctx.lang, 'login_added', { ref: step.ref }), { parse_mode: 'HTML', reply_markup: homeButton(ctx.lang) });
    }
    case 'cust_msg': {
      const body = file?.text ?? text;
      if (!body && !file) return ctx.reply(t(ctx.lang, 'msg_prompt', { ref: step.ref }), { parse_mode: 'HTML' });
      ctx.session.step = undefined;
      const { order } = await ctx.paychi.orders.customerMessage(step.ref, ctx.user.id, body || '[file]');
      const who = escapeHtml(ctx.user.displayName ?? '') + (ctx.user.username ? ` @${escapeHtml(ctx.user.username)}` : '');
      await alertOperators(ctx.paychi, ctx.api, `💬 <b>${order.ref}</b> · ${who}:\n\n${escapeHtml(body || '')}`,
        new InlineKeyboard().text('↩️ Reply', `adm:msg:${order.ref}`).text('Open', `adm:o:${order.ref}`));
      if (file) {
        const [kind, id] = file.fileRef.split(':', 2) as [string, string];
        for (const chat of await operatorTargets(ctx.paychi)) {
          await (kind === 'photo' ? ctx.api.sendPhoto(chat, id, { caption: order.ref }) : ctx.api.sendDocument(chat, id, { caption: order.ref })).catch(() => {});
        }
      }
      return ctx.reply(t(ctx.lang, 'msg_sent'), { reply_markup: homeButton(ctx.lang) });
    }
    case 'receipt': {
      const proof = file ?? (text ? { platform: 'telegram' as const, fileRef: 'text', text } : null);
      if (!proof) return ctx.reply(t(ctx.lang, 'receipt_prompt'));
      ctx.session.step = undefined;
      await ctx.paychi.orders.submitPayment(step.ref, ctx.user.id, proof);
      return ctx.reply(t(ctx.lang, 'receipt_saved', { ref: step.ref }), { parse_mode: 'HTML', reply_markup: homeButton(ctx.lang) });
    }
  }
  if (step) return next(); // admin steps

  const ref = text.match(REF_RE)?.[0];
  if (ref) return viewOrder(ctx, ref);
  // A link outside any flow: start a request with it.
  if (extractUrls(text).length) {
    ctx.session.draft = { details: [text], files: [] } satisfies Draft;
    ctx.session.step = { name: 'req_details' };
    return ctx.reply(t(ctx.lang, 'req_got', { count: 1 }), { reply_markup: draftKb(ctx) });
  }
  // A service named in words outside any flow: go straight to its plans.
  if (text.length >= 3 && !text.startsWith('/')) {
    const intent = await ctx.paychi.pricing.understand(text);
    if (isTopUp(text)) { // «استیم رو شارژ کن»
      ctx.session.draft = { details: intent ? [text, intent.url] : [text], files: [] } satisfies Draft;
      ctx.session.step = undefined;
      return showTopUp(ctx, intent ? hostOf(intent.url)?.replace(/^www\./, '') ?? null : null);
    }
    if (intent) {
      ctx.session.draft = { details: [text, intent.url], files: [] } satisfies Draft;
      ctx.session.step = undefined;
      if (await showPlans(ctx, intent.url, intent.planWords)) return;
      return askPriceNote(ctx, t(ctx.lang, 'plans_none') + '\n\n');
    }
  }
  return next();
});

export { errorKey };
