import { Composer, InlineKeyboard, type Api } from 'grammy';
import { formatMoney, parseAmount, PaychiError, type BankTransaction, type DepositOutcome, type Paychi } from '@paychi/core';
import type { BotContext } from '../context.ts';
import { escapeHtml, formatDate } from '../i18n.ts';
import { show } from '../util.ts';
import { alertOperators } from '../notify.ts';
import { notifyWalletDeposit } from './wallet.ts';

// Payment Gateway screens for operators (English, like the rest of the panel).
export const gateway = new Composer<BotContext>();
const staff = gateway.filter(ctx => ctx.isStaff);

const rial = (n: number) => formatMoney(n, 'IRR');
const usdt = (n: number) => formatMoney(n, 'USDT');

function txnLine(t: BankTransaction): string {
  const amount = t.amountMinor ? rial(t.amountMinor) : 'amount unreadable';
  return `#${t.id} · ${amount} · ${t.cardId ?? 'card ?'} · ${t.source} · ${formatDate(t.occurredAt, 'en')}`;
}

async function gatewayView(ctx: BotContext) {
  ctx.session.step = undefined;
  const p = ctx.paychi;
  const cards = p.gateway.cards;
  const balances = await p.gateway.balances();
  const unmatched = await p.gateway.unmatched(10);
  const lines = [
    '<b>🏦 Payment Gateway</b>',
    '',
    cards.length
      ? `Cards: ${cards.map(c => `${c.id} (${c.bank.en}, …${c.number.slice(-4)}${c.enabled ? '' : ', off'})`).join(', ')}`
      : 'No cards configured: card-to-card works with receipts only. Add cards under "gateway" in the config file.',
    '',
    '<b>Balances</b>',
    ...(balances.length ? balances.map(b => `${b.account}: ${formatMoney(b.amountMinor, b.currency)}`) : ['Nothing booked yet.']),
    '',
    `<b>Unmatched deposits</b>: ${unmatched.length}${unmatched.length === 10 ? '+' : ''}`,
    '',
    'Record a deposit: /deposit then paste the bank SMS, or <code>/deposit 12,345,000 mellat1</code>',
    'Rial sold for USDT: <code>/convert mellat1 120,000,000 1,000</code> (online payments: <code>/convert ipg:zarinpal ...</code>)',
    'USDT sent on-chain: <code>/transfer exchange hotlever 1,000 0xTXHASH</code>',
  ];
  const kb = new InlineKeyboard();
  for (const t of unmatched) kb.text(txnLine(t).slice(0, 60), `gw:t:${t.id}`).row();
  kb.text('🔄 Refresh', 'gw:home').row().text('🔙 Admin', 'adm:home');
  await show(ctx, lines.join('\n'), kb);
}

staff.command('gateway', gatewayView);
staff.callbackQuery('gw:home', async ctx => { await ctx.answerCallbackQuery(); await gatewayView(ctx); });

async function txnView(ctx: BotContext, id: number) {
  const t = await ctx.paychi.gateway.txn(id);
  const lines = [
    `<b>Deposit #${t.id}</b> · ${t.status}`,
    t.amountMinor ? `Amount: <b>${rial(t.amountMinor)}</b>` : 'Amount: could not be read',
    `Card: ${t.cardId ?? 'unknown'} · Source: ${t.source} · ${formatDate(t.occurredAt, 'en')}`,
    t.note ? `Note: ${escapeHtml(t.note)}` : '',
    t.raw ? `<blockquote>${escapeHtml(t.raw.slice(0, 800))}</blockquote>` : '',
  ].filter(Boolean);
  const kb = new InlineKeyboard();
  if (t.status === 'unmatched') {
    if (t.amountMinor) kb.text('🔗 Match to an order', `gw:as:${t.id}`).row();
    kb.text('🙈 Ignore', `gw:ig:${t.id}`).row();
  }
  kb.text('🔙 Gateway', 'gw:home');
  await show(ctx, lines.join('\n'), kb);
}

staff.callbackQuery(/^gw:t:(\d+)$/, async ctx => { await ctx.answerCallbackQuery(); await txnView(ctx, Number(ctx.match[1])); });
staff.callbackQuery(/^gw:as:(\d+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  ctx.session.step = { name: 'admin_gw_assign', txnId: Number(ctx.match[1]) };
  await show(ctx, 'Send the order ref this deposit belongs to (PC-XXXXXX), or a payment ref (PY-XXXXXX).', new InlineKeyboard().text('Cancel', `gw:t:${ctx.match[1]}`));
});
staff.callbackQuery(/^gw:ig:(\d+)$/, async ctx => {
  await ctx.paychi.gateway.ignore(Number(ctx.match[1]), ctx.user.id, 'ignored from the panel');
  await ctx.answerCallbackQuery({ text: 'Ignored' });
  await gatewayView(ctx);
});

/** Replies to the operator and alerts the others about what one deposit turned into. */
export function describeOutcome(o: DepositOutcome): { text: string; kb: InlineKeyboard } {
  const kb = new InlineKeyboard();
  if (o.kind === 'matched') {
    if (o.order) kb.text(`Open ${o.order.ref}`, `adm:o:${o.order.ref}`);
    if (o.payment.purpose === 'wallet_topup') return { text: `👛 ${rial(o.txn.amountMinor)} matched to wallet top-up ${o.payment.ref} (customer #${o.payment.userId}); their wallet is filled.`, kb };
    return { text: `✅ ${rial(o.txn.amountMinor)} matched to ${o.order ? `<b>${o.order.ref}</b> (now paid)` : o.payment.ref}.`, kb };
  }
  if (o.kind === 'orphaned') {
    if (o.order) kb.text(`Open ${o.order.ref}`, `adm:o:${o.order.ref}`);
    if (o.walletRef) return { text: `👛 ${rial(o.txn.amountMinor)} arrived for ${o.payment.ref} but order ${o.order?.ref ?? '?'} is ${o.order?.status ?? 'gone'}: put in the customer's wallet (${o.walletRef}).`, kb };
    return { text: `⚠️ ${rial(o.txn.amountMinor)} arrived for ${o.payment.ref} but order ${o.order?.ref ?? '?'} is ${o.order?.status ?? 'gone'}. Refund or reuse it.`, kb };
  }
  kb.text('Review', `gw:t:${o.txn.id}`);
  const why = o.reason === 'unreadable' ? 'could not read the amount' : o.reason === 'ambiguous' ? 'several payments have this amount' : 'no open payment has this amount';
  return { text: `❓ Deposit #${o.txn.id}${o.txn.amountMinor ? ` of ${rial(o.txn.amountMinor)}` : ''} needs a person: ${why}.`, kb };
}

/** Matches new deposits (from the SMS intake) and tells operators; customers hear via order events. */
export async function processDeposits(paychi: Paychi, api: Api, operatorChatId?: string | null): Promise<void> {
  for (const o of await paychi.gateway.processNew()) {
    const { text, kb } = describeOutcome(o);
    await alertOperators(paychi, api, text, kb, operatorChatId);
    await notifyWalletDeposit(paychi, api, o).catch(err => console.error('wallet notify failed', err));
  }
}

async function recordFromText(ctx: BotContext, input: string) {
  const parts = input.trim().split(/\s+/);
  const amount = parts.length <= 2 ? parseAmount(parts[0] ?? '', 'IRR') : null;
  const cardId = amount !== null ? parts[1] ?? null : null;
  if (cardId && !ctx.paychi.gateway.card(cardId)) return ctx.reply(`Unknown card "${escapeHtml(cardId)}". Cards: ${ctx.paychi.gateway.cards.map(c => c.id).join(', ') || 'none'}`);
  const { txn, duplicate } = amount !== null
    ? await ctx.paychi.gateway.recordDeposit({ source: 'operator', amountMinor: amount, cardId })
    : await ctx.paychi.gateway.recordDeposit({ source: 'sms', text: input });
  if (duplicate) return ctx.reply(`Already recorded as deposit #${txn.id} (${txn.status}).`, { reply_markup: new InlineKeyboard().text('Open', `gw:t:${txn.id}`) });
  const outcomes = await ctx.paychi.gateway.processNew();
  const mine = outcomes.find(o => o.txn.id === txn.id);
  for (const o of outcomes) {
    const { text, kb } = describeOutcome(o);
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
    await notifyWalletDeposit(ctx.paychi, ctx.api, o).catch(err => console.error('wallet notify failed', err));
  }
  if (!mine) await ctx.reply(`Recorded as deposit #${txn.id}.`);
}

staff.command('deposit', async ctx => {
  const arg = (ctx.match ?? '').trim();
  if (arg) return recordFromText(ctx, arg);
  ctx.session.step = { name: 'admin_gw_deposit' };
  await ctx.reply('Paste the bank SMS (or type the amount in rials and the card id, e.g. 12,345,000 mellat1).');
});

staff.command('convert', async ctx => {
  const [cardId, r, u] = (ctx.match ?? '').trim().split(/\s+/);
  const rialMinor = r ? parseAmount(r, 'IRR') : null;
  const usdtMinor = u ? parseAmount(u, 'USDT') : null;
  if (!cardId || !rialMinor || !usdtMinor) return ctx.reply('Usage: /convert <card id> <rials sold> <USDT bought>\nExample: /convert mellat1 120,000,000 1,000');
  await ctx.paychi.gateway.recordConversion(ctx.user.id, { cardId, rialMinor, usdtMinor });
  await ctx.reply(`Booked: ${rial(rialMinor)} from ${cardId} → ${usdt(usdtMinor)} at the exchange.`);
});

staff.command('transfer', async ctx => {
  const [from, to, u, txHash] = (ctx.match ?? '').trim().split(/\s+/);
  const usdtMinor = u ? parseAmount(u, 'USDT') : null;
  if (!from || !to || !usdtMinor) return ctx.reply('Usage: /transfer <from> <to> <USDT> [tx hash]\nExample: /transfer exchange hotlever 1,000 0xabc…');
  await ctx.paychi.gateway.recordTransfer(ctx.user.id, { from, to, usdtMinor, txHash: txHash ?? null });
  await ctx.reply(`Booked: ${usdt(usdtMinor)} ${from} → ${to}${txHash ? ` (tx ${escapeHtml(txHash)})` : ''}.`);
});

staff.on('message', async (ctx, next) => {
  const step = ctx.session.step;
  const text = (ctx.message.text ?? ctx.message.caption ?? '').trim();
  if (step?.name === 'admin_gw_deposit') {
    if (!text) return ctx.reply('Paste the SMS text, or type the amount and card id.');
    ctx.session.step = undefined;
    return recordFromText(ctx, text);
  }
  if (step?.name === 'admin_gw_assign') {
    if (!text) return ctx.reply('Send the order ref, e.g. PC-ABC234.');
    try {
      const outcome = await ctx.paychi.gateway.assign(step.txnId, text, ctx.user.id);
      ctx.session.step = undefined;
      await notifyWalletDeposit(ctx.paychi, ctx.api, outcome).catch(err => console.error('wallet notify failed', err));
      const { text: msg, kb } = describeOutcome(outcome);
      return ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb });
    } catch (err) {
      if (err instanceof PaychiError && (err.code === 'not_found' || err.code === 'invalid_transition')) return ctx.reply(`Can't match to ${escapeHtml(text)}: ${err.message}. Send another ref or press Cancel.`);
      throw err;
    }
  }
  return next();
});
