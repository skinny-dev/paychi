import { InlineKeyboard, type Api } from 'grammy';
import { formatMoney, STATUS_LABELS_EN, type FileLoader, type Order, type OrderEvent, type Paychi } from '@paychi/core';
import { escapeHtml, t } from './i18n.ts';
import { payMethodsKeyboard } from './views.ts';

/**
 * Turns core order events into Telegram messages: customers hear about
 * quotes and outcomes, operators hear about new work.
 */
export function attachNotifications(paychi: Paychi, api: Api, opts: { operatorChatId?: string | null; loadFile?: FileLoader }) {
  return paychi.orders.onEvent(async (e: OrderEvent) => {
    await notifyCustomer(paychi, api, e).catch(err => console.error('notify customer failed', err));
    const alert = async () => {
      // New orders: look for the price first so the alert can include it.
      const detected = e.to === 'submitted' ? await paychi.pricing.detectForOrder(e.order.ref, opts.loadFile).catch(err => { console.error('price detection failed', err); return null; }) : null;
      await notifyOperators(paychi, api, e, opts.operatorChatId, detected ? `\n🔎 Detected price: ${formatMoney(detected.amountMinor, detected.currency)} (${detected.source}, ${detected.confidence})` : '');
    };
    // Don't make the customer wait for page fetches / AI.
    if (e.to === 'submitted') void alert().catch(err => console.error('notify operators failed', err));
    else await alert().catch(err => console.error('notify operators failed', err));
  });
}

/** Where operator alerts go: OPERATOR_CHAT_ID if set, otherwise every staff member's DM. */
export async function operatorTargets(paychi: Paychi, operatorChatId = process.env.OPERATOR_CHAT_ID || null): Promise<string[]> {
  return operatorChatId ? [operatorChatId] : (await paychi.users.staff('telegram')).map(u => u.platformUserId);
}

export async function alertOperators(paychi: Paychi, api: Api, text: string, kb?: InlineKeyboard, operatorChatId?: string | null) {
  for (const chat of await operatorTargets(paychi, operatorChatId ?? undefined)) {
    await api.sendMessage(chat, text, { parse_mode: 'HTML', reply_markup: kb }).catch(err => console.error(`notify ${chat} failed`, err.description ?? err));
  }
}

/** Sends an operator's message to the customer of an order. */
export async function messageCustomer(paychi: Paychi, api: Api, order: Order, text: string) {
  const user = await paychi.users.get(order.userId);
  if (user.platform !== 'telegram') return;
  await api.sendMessage(user.platformUserId, t(user.language, 'n_operator_msg', { ref: order.ref, text: escapeHtml(text) }), {
    parse_mode: 'HTML',
    reply_markup: new InlineKeyboard().text(t(user.language, 'btn_reply'), `ord:msg:${order.ref}`).text(t(user.language, 'btn_view_order'), `ord:v:${order.ref}`),
  });
}

async function notifyCustomer(paychi: Paychi, api: Api, { order: o, from, to, actor, note }: OrderEvent) {
  if (actor.type === 'user') return; // they just did it themselves and already got a reply
  const user = await paychi.users.get(o.userId);
  if (user.platform !== 'telegram') return;
  const lang = user.language;
  const view = new InlineKeyboard().text(t(lang, 'btn_view_order'), `ord:v:${o.ref}`);
  let text: string | null = null;
  let kb = view;

  if (to === 'quoted') {
    const lines = [
      `${formatMoney(o.itemAmountMinor!, o.itemCurrency!, lang)} + ${formatMoney(o.feeMinor!, o.itemCurrency!, lang)} = <b>${formatMoney(o.totalMinor!, o.itemCurrency!, lang)}</b>`,
      o.quoteNote ? escapeHtml(o.quoteNote) : '',
    ].filter(Boolean).join('\n');
    text = t(lang, from === 'submitted' ? 'n_quoted' : 'n_requoted', { ref: o.ref, lines });
    // Straight to payment: the ways to pay, each with its toman amount, under the price.
    const methods = await payMethodsKeyboard(paychi, o, lang).catch(() => null);
    if (methods) text += '\n\n' + t(lang, 'pay_choose', { ref: o.ref });
    kb = (methods ?? new InlineKeyboard().text(t(lang, 'btn_pay'), `ord:pay:${o.ref}`).row()).text(t(lang, 'btn_view_order'), `ord:v:${o.ref}`);
  } else if (to === 'awaiting_payment' && from === 'payment_submitted') {
    text = t(lang, 'n_payment_problem', { ref: o.ref, note: escapeHtml(note ?? '') });
    kb = new InlineKeyboard().text(t(lang, 'btn_send_receipt'), `ord:rcpt:${o.ref}`);
  } else if (to === 'paid') {
    text = t(lang, 'n_paid', { ref: o.ref });
  } else if (to === 'completed') {
    text = t(lang, 'n_completed', { ref: o.ref, note: escapeHtml(o.deliveryNote ?? '') });
  } else if (to === 'rejected') {
    text = t(lang, 'n_rejected', { ref: o.ref, reason: escapeHtml(o.rejectReason ?? '') });
    // What it was paid went back to the Paychi Wallet (the wallet does that before we get here).
    const { rows } = await paychi.db.query<{ total: number; currency: string }>(
      `SELECT currency, sum(amount_minor)::bigint AS total FROM wallet_txns WHERE order_id = $1 AND kind = 'refund' GROUP BY currency`, [o.id]);
    for (const r of rows) if (Number(r.total) > 0) text += t(lang, 'wallet_refunded', { amount: formatMoney(Number(r.total), r.currency, lang) });
    if (rows.length) kb = new InlineKeyboard().text(t(lang, 'btn_wallet'), 'm:wallet').text(t(lang, 'btn_view_order'), `ord:v:${o.ref}`);
  }
  if (!text) return;
  await api.sendMessage(user.platformUserId, text, { parse_mode: 'HTML', reply_markup: kb });

  if (to === 'completed') {
    for (const f of (await paychi.orders.attachments(o.id)).filter(a => a.kind === 'delivery')) {
      const [kind, id] = f.fileRef.split(':', 2) as [string, string];
      if (kind === 'photo') await api.sendPhoto(user.platformUserId, id, { protect_content: true });
      else await api.sendDocument(user.platformUserId, id, { protect_content: true });
    }
  }
}

async function notifyOperators(paychi: Paychi, api: Api, { order: o, to, actor }: OrderEvent, operatorChatId?: string | null, extra = '') {
  // Paid without an operator (gateway match, demo button, web): operators need to know, and a test must be unmistakable.
  if (to === 'paid' && actor.type !== 'operator') {
    const demo = await paychi.gateway.isDemoPaid(o.id);
    const head = demo ? '🧪 <b>TEST payment, no money received</b>' : o.paymentMethodId?.startsWith('wallet') ? '💰 <b>Paid</b> (from the customer\'s Paychi Wallet)' : '💰 <b>Paid</b> (gateway confirmed)';
    await alertOperators(paychi, api, `${head} · <b>${o.ref}</b> · ${escapeHtml(o.title)}${demo ? '\nDo not fulfil it with real money.' : ''}`,
      new InlineKeyboard().text('Open', `adm:o:${o.ref}`), operatorChatId);
    return;
  }
  const interesting = to === 'submitted' || to === 'payment_submitted' || (to === 'cancelled' && actor.type === 'user');
  if (!interesting) return;
  const text = `${STATUS_LABELS_EN[to]} <b>${o.ref}</b> · ${escapeHtml(o.title)}${extra}`;
  await alertOperators(paychi, api, text, new InlineKeyboard().text('Open', `adm:o:${o.ref}`), operatorChatId);
}

/**
 * Things customers did on the web portal (a separate process): tell the customer and operators
 * on Telegram as if it had happened in the bot. Called on a timer from main.ts.
 */
export async function deliverOutbox(paychi: Paychi, api: Api, operatorChatId?: string | null): Promise<number> {
  const { alertPayout } = await import('./handlers/wallet.ts');
  const items = await paychi.outbox.take();
  for (const item of items) {
    try {
      if (item.kind === 'wallet_payout') {
        const payout = (await paychi.wallet.payouts(item.payload.userId, 50)).find(p => p.id === item.payload.payoutId);
        if (payout) await alertPayout(paychi, api, payout, item.payload.event, operatorChatId);
        continue;
      }
      const order = await paychi.orders.getById(item.payload.orderId);
      if (item.kind === 'customer_message') {
        const user = await paychi.users.get(item.payload.userId);
        const who = escapeHtml(user.displayName ?? '') + (user.username ? ` @${escapeHtml(user.username)}` : '');
        await alertOperators(paychi, api, `💬 <b>${order.ref}</b> · ${who} (web panel):\n\n${escapeHtml(item.payload.text)}`,
          new InlineKeyboard().text('↩️ Reply', `adm:msg:${order.ref}`).text('Open', `adm:o:${order.ref}`), operatorChatId);
      } else {
        const p = item.payload;
        const event: OrderEvent = {
          order, from: p.from as OrderEvent['from'], to: p.to as OrderEvent['to'],
          actor: { type: p.actorType, ...(p.userId !== undefined ? { userId: p.userId } : {}) }, note: p.note ?? null,
        };
        await notifyCustomer(paychi, api, event).catch(err => console.error('notify customer failed', err));
        await notifyOperators(paychi, api, event, operatorChatId, ' (web panel)');
      }
    } catch (err) {
      console.error(`outbox item ${item.id} failed`, err);
    }
  }
  return items.length;
}
