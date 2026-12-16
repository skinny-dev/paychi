import { Composer, InlineKeyboard, type Api } from 'grammy';
import {
  formatMoney, formatRial, normalizePayoutDestination, parseAmount, PaychiError,
  type Lang, type Paychi, type Payout, type TopUp, type WalletTxn,
} from '@paychi/core';
import type { BotContext } from '../context.ts';
import { escapeHtml, formatDate, t, type Key } from '../i18n.ts';
import { show } from '../util.ts';
import { alertOperators } from '../notify.ts';

/**
 * Paychi Wallet in the bot: balance, top-up through the Paychi Gateway, cash-out, and the
 * operators' cash-out queue. The same wallet is used by the website and every Paychi product.
 */
export const wallet = new Composer<BotContext>();
const staff = wallet.filter(ctx => ctx.isStaff);

const toman = (rials: number, lang: Lang) => formatMoney(rials, 'IRR', lang);
/** Preset top-ups, in rials (500k, 1M, 2M, 5M toman). */
const PRESETS = [5_000_000, 10_000_000, 20_000_000, 50_000_000];
const maskDest = (d: string) => d.replace(/^(.{4}).*(.{4})$/, '$1 •••• $2');

function txnLine(x: WalletTxn, lang: Lang): string {
  const sign = x.amountMinor > 0 ? '+' : '−';
  const label = t(lang, `wallet_kind_${x.kind}` as Key);
  const note = x.note && (x.kind === 'spend' || x.kind === 'refund') ? ` · ${escapeHtml(x.note)}` : '';
  return `${sign}${toman(Math.abs(x.amountMinor), lang)} · ${label}${x.demoMinor ? ' 🧪' : ''}${note} · ${formatDate(x.createdAt, lang)}`;
}

export async function walletView(ctx: BotContext) {
  ctx.session.step = undefined;
  const lang = ctx.lang;
  const w = ctx.paychi.wallet;
  const [b, txns, open, payouts] = await Promise.all([w.balance(ctx.user.id), w.history(ctx.user.id, 5), w.openTopUp(ctx.user.id), w.payouts(ctx.user.id, 5)]);
  const lines = [t(lang, 'wallet_title', {
    balance: toman(b.balanceMinor, lang),
    demo: b.demoMinor ? t(lang, 'wallet_demo_part', { amount: toman(b.demoMinor, lang) }) : '',
    held: b.heldMinor ? t(lang, 'wallet_held', { amount: toman(b.heldMinor, lang) }) : '',
  }), '', t(lang, 'wallet_recent'), ...(txns.length ? txns.map(x => txnLine(x, lang)) : [t(lang, 'wallet_none')])];
  const kb = new InlineKeyboard();
  if (open) kb.text(`💳 ${open.payment.ref} · ${toman(open.payment.amountMinor, lang)}`, `wl:tv:${open.payment.ref}`).row();
  kb.text(t(lang, 'btn_wallet_topup'), 'wl:top').text(t(lang, 'btn_wallet_payout'), 'wl:out').row();
  for (const p of payouts.filter(p => p.status === 'pending')) kb.text(t(lang, 'btn_wallet_cancel_payout', { ref: p.ref }), `wl:cxp:${p.ref}`).row();
  if (process.env.PORTAL_URL) kb.text(t(lang, 'btn_portal'), 'm:portal');
  kb.text(t(lang, 'btn_home'), 'm:home');
  await show(ctx, lines.join('\n'), kb);
}

wallet.command('wallet', walletView);
wallet.callbackQuery('m:wallet', async ctx => { await ctx.answerCallbackQuery(); await walletView(ctx); });

// ---------- top-up ----------

function amountKeyboard(ctx: BotContext, forRef?: string, needed?: number) {
  const kb = new InlineKeyboard();
  const suffix = forRef ? `:${forRef}` : '';
  const { minTopUp, maxTopUp } = ctx.paychi.config.wallet;
  const presets = [...new Set([...(needed ? [needed] : []), ...PRESETS])].filter(a => a >= minTopUp && a <= maxTopUp);
  presets.forEach((a, i) => { kb.text(toman(a, ctx.lang), `wl:amt:${a}${suffix}`); if (i % 2 === 1) kb.row(); });
  if (presets.length % 2) kb.row();
  kb.text(t(ctx.lang, 'btn_wallet_other'), `wl:other${suffix}`).row().text(t(ctx.lang, 'btn_back'), forRef ? `ord:pay:${forRef}` : 'm:wallet');
  return kb;
}

wallet.callbackQuery('wl:top', async ctx => {
  await ctx.answerCallbackQuery();
  await show(ctx, t(ctx.lang, 'wallet_topup_amount'), amountKeyboard(ctx));
});

/** From the payment step: top up what's missing, then come back and pay the order. */
wallet.callbackQuery(/^wl:for:(PC-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const ref = ctx.match[1]!;
  const w = (await ctx.paychi.orders.paymentOptions(ref, ctx.user.id)).find(o => o.method.type === 'wallet');
  const short = w?.payAmountMinor !== undefined ? w.payAmountMinor - (w.balanceMinor ?? 0) : 0;
  const { minTopUp, roundTo } = ctx.paychi.config.wallet;
  const needed = short > 0 ? Math.max(minTopUp, Math.ceil(short / roundTo) * roundTo) : undefined;
  await show(ctx, t(ctx.lang, 'wallet_topup_amount'), amountKeyboard(ctx, ref, needed));
});

wallet.callbackQuery(/^wl:other(?::(PC-\w+))?$/, async ctx => {
  await ctx.answerCallbackQuery();
  const { minTopUp, maxTopUp } = ctx.paychi.config.wallet;
  ctx.session.step = { name: 'wallet_amount', ...(ctx.match[1] ? { forRef: ctx.match[1] } : {}) };
  await show(ctx, t(ctx.lang, 'wallet_topup_type', { min: toman(minTopUp, ctx.lang), max: toman(maxTopUp, ctx.lang) }),
    new InlineKeyboard().text(t(ctx.lang, 'btn_cancel'), 'm:wallet'));
});

async function chooseMethod(ctx: BotContext, rials: number, forRef?: string) {
  const methods = await ctx.paychi.wallet.topUpMethods(ctx.user.id);
  const kb = new InlineKeyboard();
  for (const m of methods) {
    if (m.available) kb.text(m.method.label[ctx.lang], `wl:m:${m.method.id}:${rials}${forRef ? `:${forRef}` : ''}`).row();
    else kb.text(`${m.method.label[ctx.lang]} · ${t(ctx.lang, 'pay_soon')}`, 'ord:soon').row();
  }
  kb.text(t(ctx.lang, 'btn_back'), forRef ? `wl:for:${forRef}` : 'wl:top');
  if (!methods.some(m => m.available)) return show(ctx, t(ctx.lang, 'pay_none'), kb);
  await show(ctx, t(ctx.lang, 'wallet_topup_method', { amount: toman(rials, ctx.lang) }), kb);
}

wallet.callbackQuery(/^wl:amt:(\d+)(?::(PC-\w+))?$/, async ctx => {
  await ctx.answerCallbackQuery();
  await chooseMethod(ctx, Number(ctx.match[1]), ctx.match[2]);
});

function topUpText(tu: TopUp, lang: Lang): string {
  const p = tu.payment;
  if (tu.payUrl) return t(lang, 'wallet_topup_online', { ref: p.ref, amount: toman(p.amountMinor, lang) });
  if (tu.demoOnly || !tu.card) {
    return t(lang, 'wallet_topup_demo', { ref: p.ref, method: escapeHtml(tu.method.label[lang]), amount: toman(p.amountMinor, lang) });
  }
  return t(lang, 'wallet_topup_card', {
    ref: p.ref, amount: toman(p.amountMinor, lang), rial: formatRial(p.amountMinor, lang),
    card: tu.card.number.replace(/(\d{4})(?=\d)/g, '$1-'), holder: escapeHtml(tu.card.holder), bank: escapeHtml(tu.card.bank[lang]),
    deadline: formatDate(p.expiresAt, lang),
  });
}

function topUpKeyboard(ctx: BotContext, tu: TopUp, forRef?: string) {
  const kb = new InlineKeyboard();
  if (tu.payUrl) kb.url(t(ctx.lang, 'btn_ipg_pay'), tu.payUrl).row();
  if (ctx.paychi.gateway.demoFor(ctx.isStaff)) kb.text(t(ctx.lang, 'btn_demo_pay'), `wl:demo:${tu.payment.ref}${forRef ? `:${forRef}` : ''}`).row();
  kb.text(t(ctx.lang, 'btn_wallet_cancel_topup'), `wl:cx:${tu.payment.ref}`).row().text(t(ctx.lang, 'btn_wallet'), 'm:wallet');
  return kb;
}

wallet.callbackQuery(/^wl:m:([a-z0-9_]+):(\d+)(?::(PC-\w+))?$/, async ctx => {
  await ctx.answerCallbackQuery();
  const tu = await ctx.paychi.wallet.startTopUp(ctx.user.id, { methodId: ctx.match[1]!, amountMinor: Number(ctx.match[2]) });
  await show(ctx, topUpText(tu, ctx.lang), topUpKeyboard(ctx, tu, ctx.match[3]));
});

wallet.callbackQuery(/^wl:tv:(PY-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const tu = await ctx.paychi.wallet.topUp(ctx.user.id, ctx.match[1]!);
  if (tu.payment.status !== 'pending') return walletView(ctx);
  await show(ctx, topUpText(tu, ctx.lang), topUpKeyboard(ctx, tu));
});

wallet.callbackQuery(/^wl:cx:(PY-\w+)$/, async ctx => {
  await ctx.paychi.wallet.cancelTopUp(ctx.user.id, ctx.match[1]!);
  await ctx.answerCallbackQuery({ text: t(ctx.lang, 'wallet_topup_cancelled') });
  await walletView(ctx);
});

wallet.callbackQuery(/^wl:demo:(PY-\w+)(?::(PC-\w+))?$/, async ctx => {
  const tu = await ctx.paychi.wallet.topUp(ctx.user.id, ctx.match[1]!);
  const b = await ctx.paychi.wallet.demoPayTopUp(ctx.user.id, tu.payment.ref);
  await ctx.answerCallbackQuery();
  const kb = new InlineKeyboard();
  if (ctx.match[2]) kb.text(t(ctx.lang, 'btn_wallet_pay_order', { ref: ctx.match[2] }), `ord:pay:${ctx.match[2]}`).row();
  kb.text(t(ctx.lang, 'btn_wallet'), 'm:wallet').text(t(ctx.lang, 'btn_home'), 'm:home');
  await show(ctx, t(ctx.lang, 'wallet_topup_demo_done', { amount: toman(tu.payment.amountMinor, ctx.lang), balance: toman(b.balanceMinor, ctx.lang) }), kb);
});

// ---------- cash-out ----------

wallet.callbackQuery('wl:out', async ctx => {
  await ctx.answerCallbackQuery();
  const b = await ctx.paychi.wallet.balance(ctx.user.id);
  const min = ctx.paychi.config.wallet.minPayout;
  if (b.payoutAvailableMinor < min) {
    return show(ctx, t(ctx.lang, 'wallet_payout_nothing', { min: toman(min, ctx.lang) }), new InlineKeyboard().text(t(ctx.lang, 'btn_back'), 'm:wallet'));
  }
  ctx.session.step = { name: 'payout_amount' };
  await show(ctx, t(ctx.lang, 'wallet_payout_amount', { max: toman(b.payoutAvailableMinor, ctx.lang), min: toman(min, ctx.lang) }),
    new InlineKeyboard().text(toman(b.payoutAvailableMinor, ctx.lang), `wl:outall`).row().text(t(ctx.lang, 'btn_cancel'), 'm:wallet'));
});

wallet.callbackQuery('wl:outall', async ctx => {
  await ctx.answerCallbackQuery();
  const b = await ctx.paychi.wallet.balance(ctx.user.id);
  ctx.session.step = { name: 'payout_dest', amountMinor: b.payoutAvailableMinor };
  await show(ctx, t(ctx.lang, 'wallet_payout_dest'), new InlineKeyboard().text(t(ctx.lang, 'btn_cancel'), 'm:wallet'));
});

wallet.callbackQuery('wl:outok', async ctx => {
  await ctx.answerCallbackQuery();
  const p = ctx.session.pendingPayout;
  ctx.session.pendingPayout = undefined;
  if (!p) return walletView(ctx);
  const payout = await ctx.paychi.wallet.requestPayout(ctx.user.id, p);
  await show(ctx, t(ctx.lang, 'wallet_payout_requested', { ref: payout.ref, amount: toman(payout.amountMinor, ctx.lang) }),
    new InlineKeyboard().text(t(ctx.lang, 'btn_wallet'), 'm:wallet').text(t(ctx.lang, 'btn_home'), 'm:home'));
  await alertPayout(ctx.paychi, ctx.api, payout, 'requested');
});

wallet.callbackQuery(/^wl:cxp:(CO-\w+)$/, async ctx => {
  const p = await ctx.paychi.wallet.cancelPayout(ctx.user.id, ctx.match[1]!);
  await ctx.answerCallbackQuery({ text: t(ctx.lang, 'wallet_payout_cancelled', { ref: p.ref }) });
  await alertPayout(ctx.paychi, ctx.api, p, 'cancelled');
  await walletView(ctx);
});

// ---------- typed input ----------

wallet.on('message', async (ctx, next) => {
  const step = ctx.session.step;
  if (!step || !['wallet_amount', 'payout_amount', 'payout_dest', 'payout_holder'].includes(step.name)) return next();
  const text = ctx.message.text?.trim() ?? '';
  const lang = ctx.lang;
  const cancel = new InlineKeyboard().text(t(lang, 'btn_cancel'), 'm:wallet');
  // Amounts are typed in toman; the wallet keeps rials.
  const tomanToRial = (s: string) => { const n = parseAmount(s.replace(/تومان|toman/gi, ''), 'IRT'); return n === null ? null : n * 10; };

  if (step.name === 'wallet_amount') {
    const { minTopUp, maxTopUp } = ctx.paychi.config.wallet;
    const rials = tomanToRial(text);
    if (rials === null || rials < minTopUp || rials > maxTopUp) {
      return ctx.reply(t(lang, 'wallet_topup_bad', { min: toman(minTopUp, lang), max: toman(maxTopUp, lang) }), { reply_markup: cancel });
    }
    ctx.session.step = undefined;
    return chooseMethod(ctx, rials, step.forRef);
  }
  if (step.name === 'payout_amount') {
    const b = await ctx.paychi.wallet.balance(ctx.user.id);
    const min = ctx.paychi.config.wallet.minPayout;
    const rials = tomanToRial(text);
    if (rials === null || rials < min || rials > b.payoutAvailableMinor) {
      return ctx.reply(t(lang, 'wallet_payout_amount', { max: toman(b.payoutAvailableMinor, lang), min: toman(min, lang) }), { parse_mode: 'HTML', reply_markup: cancel });
    }
    ctx.session.step = { name: 'payout_dest', amountMinor: rials };
    return ctx.reply(t(lang, 'wallet_payout_dest'), { reply_markup: cancel });
  }
  if (step.name === 'payout_dest') {
    const dest = normalizePayoutDestination(text);
    if (!dest) return ctx.reply(t(lang, 'wallet_payout_dest_bad'), { reply_markup: cancel });
    ctx.session.step = { name: 'payout_holder', amountMinor: step.amountMinor, destination: dest };
    return ctx.reply(t(lang, 'wallet_payout_holder'), { reply_markup: cancel });
  }
  if (step.name === 'payout_holder') {
    const holder = text.replace(/\s+/g, ' ').slice(0, 80);
    if (holder.length < 2) return ctx.reply(t(lang, 'wallet_payout_holder'), { reply_markup: cancel });
    ctx.session.step = undefined;
    ctx.session.pendingPayout = { amountMinor: step.amountMinor, destination: step.destination, holder };
    return ctx.reply(t(lang, 'wallet_payout_confirm', { amount: toman(step.amountMinor, lang), dest: step.destination, holder: escapeHtml(holder) }), {
      parse_mode: 'HTML', reply_markup: new InlineKeyboard().text(t(lang, 'btn_wallet_confirm_payout'), 'wl:outok').text(t(lang, 'btn_cancel'), 'm:wallet'),
    });
  }
  return next();
});

// ---------- notifications ----------

/** Tells a customer on Telegram (if that's where they are) about their wallet. */
export async function tellWalletOwner(paychi: Paychi, api: Api, userId: number, key: Key, params: Record<string, string | number>, kb?: InlineKeyboard) {
  const user = await paychi.users.get(userId);
  if (user.platform !== 'telegram') return;
  await api.sendMessage(user.platformUserId, t(user.language, key, params), {
    parse_mode: 'HTML', reply_markup: kb ?? new InlineKeyboard().text(t(user.language, 'btn_wallet'), 'm:wallet'),
  }).catch(err => console.error('wallet notify failed', err.description ?? err));
}

/** Operators: a cash-out was asked for or cancelled (in the bot or on the website). */
export async function alertPayout(paychi: Paychi, api: Api, p: Payout, event: 'requested' | 'cancelled', operatorChatId?: string | null) {
  const user = await paychi.users.get(p.userId);
  const who = escapeHtml(user.displayName ?? '') + (user.username ? ` @${escapeHtml(user.username)}` : '');
  if (event === 'cancelled') {
    await alertOperators(paychi, api, `↩️ Cash-out <b>${p.ref}</b> cancelled by the customer (${toman(p.amountMinor, 'en')}).`, undefined, operatorChatId);
    return;
  }
  await alertOperators(paychi, api, payoutText(p, who), payoutKeyboard(p), operatorChatId);
}

function payoutText(p: Payout, who: string) {
  return [
    `💸 <b>Cash-out ${p.ref}</b> · ${p.product}`,
    `${formatMoney(p.amountMinor, p.currency)} (${formatRial(p.amountMinor)})`,
    `To: <code>${p.destination}</code>`,
    `Holder: ${escapeHtml(p.holder)} · customer: ${who}`,
    `Asked: ${formatDate(p.createdAt, 'en')}`,
    'Send it from a Paychi account, then tap Sent.',
  ].join('\n');
}

const payoutKeyboard = (p: Payout) => new InlineKeyboard().text('✅ Sent', `wl:ps:${p.ref}`).text('❌ Reject', `wl:pr:${p.ref}`);

/** Customer side of the deposit matcher: top-ups and late payments that went to the wallet. */
export async function notifyWalletDeposit(paychi: Paychi, api: Api, outcome: Awaited<ReturnType<Paychi['gateway']['processNew']>>[number]) {
  if (outcome.kind === 'matched' && outcome.payment.purpose === 'wallet_topup' && outcome.payment.userId) {
    const userId = outcome.payment.userId;
    const user = await paychi.users.get(userId);
    const b = await paychi.wallet.balance(userId, outcome.payment.currency);
    await tellWalletOwner(paychi, api, userId, 'wallet_topup_done', { amount: toman(outcome.txn.amountMinor, user.language), balance: toman(b.balanceMinor, user.language) });
  }
  if (outcome.kind === 'orphaned' && outcome.walletRef && outcome.payment.userId) {
    const userId = outcome.payment.userId;
    const user = await paychi.users.get(userId);
    const b = await paychi.wallet.balance(userId, outcome.payment.currency);
    await tellWalletOwner(paychi, api, userId, 'wallet_orphan', {
      amount: toman(outcome.txn.amountMinor, user.language), ref: outcome.order?.ref ?? outcome.payment.ref, balance: toman(b.balanceMinor, user.language),
    });
  }
}

// ---------- operators ----------

async function payoutsView(ctx: BotContext) {
  ctx.session.step = undefined;
  const list = await ctx.paychi.wallet.pendingPayouts(20);
  const lines = ['<b>💸 Cash-outs waiting</b>', '', ...(list.length ? list.map(p => `${p.ref} · ${formatMoney(p.amountMinor, p.currency)} → ${maskDest(p.destination)} · ${formatDate(p.createdAt, 'en')}`) : ['None.'])];
  lines.push('', 'Before real customers: <code>/walletdemo reset</code> removes every test balance.');
  const kb = new InlineKeyboard();
  for (const p of list) kb.text(`${p.ref} · ${formatMoney(p.amountMinor, p.currency)}`, `wl:pv:${p.ref}`).row();
  kb.text('🔙 Admin', 'adm:home');
  await show(ctx, lines.join('\n'), kb);
}

staff.command('payouts', payoutsView);
staff.callbackQuery('wl:payouts', async ctx => { await ctx.answerCallbackQuery(); await payoutsView(ctx); });
staff.callbackQuery(/^wl:pv:(CO-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const p = await ctx.paychi.wallet.payout(ctx.match[1]!);
  const user = await ctx.paychi.users.get(p.userId);
  const kb = p.status === 'pending' ? payoutKeyboard(p).row() : new InlineKeyboard();
  await show(ctx, payoutText(p, escapeHtml(user.displayName ?? '')) + `\nStatus: ${p.status}`, kb.text('🔙 Cash-outs', 'wl:payouts'));
});

staff.callbackQuery(/^wl:ps:(CO-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  ctx.session.step = { name: 'admin_payout_sent', ref: ctx.match[1]! };
  const cards = ctx.paychi.gateway.cards.filter(c => c.enabled && c.id !== 'demo').map(c => `card:${c.id}`);
  await ctx.reply(`Which Paychi account did ${ctx.match[1]} leave from, and the bank tracking number?\nExample: <code>${cards[0] ?? 'card:mellat1'} 123456789</code>${cards.length ? `\nAccounts: ${cards.join(', ')}, exchange` : ''}`, { parse_mode: 'HTML' });
});

staff.callbackQuery(/^wl:pr:(CO-\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  ctx.session.step = { name: 'admin_payout_reject', ref: ctx.match[1]! };
  await ctx.reply(`Why can't ${ctx.match[1]} be sent? The customer sees this and the money goes back to their wallet.`);
});

staff.command('walletdemo', async ctx => {
  if ((ctx.match ?? '').trim() !== 'reset') return ctx.reply('Usage: /walletdemo reset  (removes every test balance from every wallet; real money stays)');
  const n = await ctx.paychi.wallet.resetDemo(ctx.user.id);
  await ctx.reply(`Removed test money from ${n} wallet${n === 1 ? '' : 's'}.`);
});

staff.on('message', async (ctx, next) => {
  const step = ctx.session.step;
  if (step?.name !== 'admin_payout_sent' && step?.name !== 'admin_payout_reject') return next();
  const text = (ctx.message.text ?? '').trim();
  if (!text) return ctx.reply('Please type it as text.');
  try {
    if (step.name === 'admin_payout_sent') {
      const [source, ...rest] = text.split(/\s+/);
      const p = await ctx.paychi.wallet.markPayoutSent(step.ref, ctx.user.id, { source: source!.toLowerCase(), bankRef: rest.join(' ') || null });
      ctx.session.step = undefined;
      await ctx.reply(`✅ ${p.ref} marked sent from ${p.source}.`);
      const user = await ctx.paychi.users.get(p.userId);
      await tellWalletOwner(ctx.paychi, ctx.api, p.userId, 'wallet_payout_sent', {
        ref: p.ref, amount: toman(p.amountMinor, user.language), dest: maskDest(p.destination),
        bankRef: p.bankRef ? (user.language === 'fa' ? ` کد پیگیری: ${escapeHtml(p.bankRef)}` : ` Tracking: ${escapeHtml(p.bankRef)}`) : '',
      });
    } else {
      const p = await ctx.paychi.wallet.rejectPayout(step.ref, ctx.user.id, text);
      ctx.session.step = undefined;
      await ctx.reply(`↩️ ${p.ref} rejected; ${formatMoney(p.amountMinor, p.currency)} is back in the customer's wallet.`);
      const user = await ctx.paychi.users.get(p.userId);
      await tellWalletOwner(ctx.paychi, ctx.api, p.userId, 'wallet_payout_rejected', { ref: p.ref, reason: escapeHtml(text), amount: toman(p.amountMinor, user.language) });
    }
  } catch (err) {
    if (err instanceof PaychiError) return ctx.reply(`Not done: ${err.code} (${escapeHtml(err.message)})`);
    throw err;
  }
});
