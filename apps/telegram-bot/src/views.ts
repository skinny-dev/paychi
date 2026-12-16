import { InlineKeyboard } from 'grammy';
import { findPaymentMethod, formatMoney, formatRial, type Lang, type Order, type Paychi, type Product } from '@paychi/core';
import { STATUS_LABELS, escapeHtml, formatDate, t } from './i18n.ts';

export const SUPPORT_URL = process.env.SUPPORT_URL || 'https://t.me/paychi_support';

/** Main menu. The top services (pinned first, then most ordered) come first, one per row. */
export function mainMenu(lang: Lang, isStaff = false, featured: Product[] = []): InlineKeyboard {
  const kb = new InlineKeyboard();
  // Popular services as a 3-column grid: the first thing customers see.
  featured.forEach((p, i) => {
    kb.text(lang === 'fa' ? p.nameFa : p.nameEn, `cat:p:${p.id}`);
    if (i % 3 === 2) kb.row();
  });
  if (featured.length % 3) kb.row();
  kb
    .text(t(lang, 'btn_new_request'), 'req:new').row()
    .text(t(lang, 'btn_my_orders'), 'ord:list').text(t(lang, 'btn_wallet'), 'm:wallet').row();
  // The web panel, once the portal has a public address.
  if (process.env.PORTAL_URL) kb.text(t(lang, 'btn_portal'), 'm:portal').row();
  kb
    .text(t(lang, 'btn_help'), 'm:help').text(t(lang, 'btn_language'), 'm:lang').row()
    .url(t(lang, 'btn_support'), SUPPORT_URL);
  if (isStaff) kb.row().text('🛠 Admin', 'adm:home');
  return kb;
}

export const languageKeyboard = () => new InlineKeyboard().text('فارسی 🇮🇷', 'lang:fa').text('English 🇬🇧', 'lang:en');

export const homeButton = (lang: Lang) => new InlineKeyboard().text(t(lang, 'btn_home'), 'm:home').url(t(lang, 'btn_support'), SUPPORT_URL);

export function methodLabel(paychi: Paychi, methodId: string | null, lang: Lang): string {
  const m = findPaymentMethod(paychi.config, methodId);
  return m ? m.label[lang] : methodId ?? '';
}

/** The order as a customer sees it. */
export function orderText(paychi: Paychi, o: Order, lang: Lang): string {
  const lines = [t(lang, 'order_card', {
    ref: o.ref, title: escapeHtml(o.title), status: STATUS_LABELS[lang][o.status], created: formatDate(o.createdAt, lang),
  })];
  const money = (n: number | null, c: string | null) => (n !== null && c ? formatMoney(n, c, lang) : null);
  const item = money(o.itemAmountMinor, o.itemCurrency);
  if (item && o.status !== 'submitted') {
    lines.push('', t(lang, 'order_item', { amount: item }));
    if (o.feeMinor !== null) lines.push(t(lang, 'order_fee', { amount: money(o.feeMinor, o.itemCurrency)! }));
    if (o.totalMinor !== null) lines.push(t(lang, 'order_total', { amount: money(o.totalMinor, o.itemCurrency)! }));
  }
  if (o.payAmountMinor !== null && o.payCurrency && ['awaiting_payment', 'payment_submitted', 'paid', 'completed'].includes(o.status)) {
    lines.push(t(lang, 'order_pay', { amount: formatMoney(o.payAmountMinor, o.payCurrency, lang), method: methodLabel(paychi, o.paymentMethodId, lang) }));
    if (o.status === 'awaiting_payment' && o.payDeadline) lines.push(t(lang, 'order_deadline', { deadline: formatDate(o.payDeadline, lang) }));
  }
  if (o.quoteNote) lines.push(t(lang, 'order_note', { note: escapeHtml(o.quoteNote) }));
  if (o.deliveryNote && o.status === 'completed') lines.push('', t(lang, 'order_delivery', { note: escapeHtml(o.deliveryNote) }));
  if (o.rejectReason && o.status === 'rejected') lines.push('', t(lang, 'order_reason', { reason: escapeHtml(o.rejectReason) }));
  return lines.join('\n');
}

export function orderKeyboard(o: Order, lang: Lang, demo = false): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (o.status === 'quoted') kb.text(t(lang, 'btn_pay'), `ord:pay:${o.ref}`).row();
  if (demo && (o.status === 'awaiting_payment' || o.status === 'payment_submitted')) kb.text(t(lang, 'btn_demo_pay'), `ord:demo:${o.ref}`).row();
  if (o.status === 'awaiting_payment') {
    kb.text(t(lang, 'btn_send_receipt'), `ord:rcpt:${o.ref}`).row();
    kb.text(t(lang, 'btn_change_method'), `ord:pay:${o.ref}`).row();
  }
  if (o.status === 'payment_submitted') kb.text(t(lang, 'btn_send_receipt'), `ord:rcpt:${o.ref}`).row();
  if (['submitted', 'quoted', 'awaiting_payment', 'payment_submitted', 'paid'].includes(o.status)) kb.text(t(lang, 'btn_add_login'), `ord:login:${o.ref}`).row();
  if (['submitted', 'quoted', 'awaiting_payment'].includes(o.status)) kb.text(t(lang, 'btn_cancel_order'), `ord:cx:${o.ref}`).row();
  kb.text(t(lang, 'btn_message_support'), `ord:msg:${o.ref}`).row();
  kb.text(t(lang, 'btn_back'), 'ord:list').text(t(lang, 'btn_home'), 'm:home');
  return kb;
}

/** Fills {amount} {ref} {deadline} {card} {holder} {bank} in a payment method's instructions. */
export async function paymentInstructions(paychi: Paychi, o: Order, lang: Lang, demo = false): Promise<string> {
  const m = paychi.config.paymentMethods.find(pm => pm.id === o.paymentMethodId);
  if (!m || o.payAmountMinor === null || !o.payCurrency) return '';
  // Card-to-card through the gateway: the card and exact amount reserved for this order.
  const open = m.type === 'card_to_card' ? await paychi.gateway.openForOrder(o.id) : null;
  // No card configured yet: support sends the card details in the chat.
  const noCard = lang === 'fa' ? '(شماره کارت را پشتیبانی همین‌جا می‌فرستد)' : '(support will send the card number here)';
  const cardNo = open?.card ? open.card.number.replace(/(\d{4})(?=\d)/g, '$1-') : noCard;
  const text = m.instructions[lang]
    // Bank apps ask for rials, so a rial transfer shows both: "6,578,100 Toman (65,781,000 IRR)".
    .replace('{amount}', formatMoney(o.payAmountMinor, o.payCurrency, lang)
      + (o.payCurrency === 'IRR' ? ` (${formatRial(o.payAmountMinor, lang)})` : ''))
    .replace('{ref}', o.ref)
    .replace('{deadline}', o.payDeadline ? formatDate(o.payDeadline, lang) : '-')
    .replace('{card}', cardNo)
    .replace('{holder}', open?.card?.holder ?? '-')
    .replace('{bank}', open?.card?.bank[lang] ?? '-');
  return t(lang, 'pay_instructions', { method: escapeHtml(m.label[lang]), instructions: escapeHtml(text) }) + (demo ? '\n\n' + t(lang, 'pay_demo_note') : '');
}

/**
 * The payment step: one button per way to pay, with the toman amount, so a priced order goes
 * straight to payment. Null when nothing can take the payment yet.
 */
export async function payMethodsKeyboard(paychi: Paychi, o: Order, lang: Lang): Promise<InlineKeyboard | null> {
  const all = await paychi.orders.paymentOptions(o.ref, o.userId);
  const options = all.filter(x => x.available);
  // Paychi Wallet first: pay at once when the balance covers it, otherwise top up what's missing.
  const w = all.find(x => x.method.type === 'wallet' && x.payAmountMinor !== undefined);
  if (!options.length && !w) return null;
  const kb = new InlineKeyboard();
  if (w?.available) kb.text(`${w.method.label[lang]} · ${formatMoney(w.payAmountMinor!, w.method.currency, lang)}`, `ord:pm:${o.ref}:${w.method.id}`).row();
  else if (w) kb.text(t(lang, 'wallet_short', { amount: formatMoney(w.payAmountMinor! - (w.balanceMinor ?? 0), w.method.currency, lang) }), `wl:for:${o.ref}`).row();
  // In config order; ways the gateway will offer later (online Shaparak, crypto) show as coming soon.
  for (const m of paychi.config.paymentMethods) {
    const x = options.find(y => y.method.id === m.id);
    if (x) kb.text(`${m.label[lang]} · ${formatMoney(x.payAmountMinor!, m.currency, lang)}`, `ord:pm:${o.ref}:${m.id}`).row();
    else if (!m.enabled && m.comingSoon) kb.text(`${m.label[lang]} · ${t(lang, 'pay_soon')}`, 'ord:soon').row();
  }
  return kb;
}
