import { InlineKeyboard, type Api } from 'grammy';
import { formatMoney, STATUS_LABELS_EN, type OrderEvent, type Paychi } from '@paychi/core';
import { escapeHtml, t } from './i18n.ts';

/**
 * Turns core order events into Telegram messages: customers hear about
 * quotes and outcomes, operators hear about new work.
 */
export function attachNotifications(paychi: Paychi, api: Api, opts: { operatorChatId?: string | null }) {
  return paychi.orders.onEvent(async (e: OrderEvent) => {
    await notifyCustomer(paychi, api, e).catch(err => console.error('notify customer failed', err));
    await notifyOperators(paychi, api, e, opts.operatorChatId).catch(err => console.error('notify operators failed', err));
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
    text = t(lang, 'n_quoted', { ref: o.ref, lines });
    kb = new InlineKeyboard().text(t(lang, 'btn_pay'), `ord:pay:${o.ref}`).row().text(t(lang, 'btn_view_order'), `ord:v:${o.ref}`);
  } else if (to === 'awaiting_payment' && from === 'payment_submitted') {
    text = t(lang, 'n_payment_problem', { ref: o.ref, note: escapeHtml(note ?? '') });
    kb = new InlineKeyboard().text(t(lang, 'btn_send_receipt'), `ord:rcpt:${o.ref}`);
  } else if (to === 'paid') {
    text = t(lang, 'n_paid', { ref: o.ref });
  } else if (to === 'completed') {
    text = t(lang, 'n_completed', { ref: o.ref, note: escapeHtml(o.deliveryNote ?? '') });
  } else if (to === 'rejected') {
    text = t(lang, 'n_rejected', { ref: o.ref, reason: escapeHtml(o.rejectReason ?? '') });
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

async function notifyOperators(paychi: Paychi, api: Api, { order: o, to, actor }: OrderEvent, operatorChatId?: string | null) {
  const interesting = to === 'submitted' || to === 'payment_submitted' || (to === 'cancelled' && actor.type === 'user');
  if (!interesting) return;
  const text = `${STATUS_LABELS_EN[to]} <b>${o.ref}</b> · ${escapeHtml(o.title)}`;
  const kb = new InlineKeyboard().text('Open', `adm:o:${o.ref}`);
  const targets = operatorChatId
    ? [operatorChatId]
    : (await paychi.users.staff('telegram')).map(u => u.platformUserId);
  for (const chat of targets) {
    await api.sendMessage(chat, text, { parse_mode: 'HTML', reply_markup: kb }).catch(err => console.error(`notify ${chat} failed`, err.description ?? err));
  }
}
