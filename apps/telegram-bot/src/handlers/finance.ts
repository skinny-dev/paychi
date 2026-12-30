import { randomBytes } from 'node:crypto';
import { Composer, InlineKeyboard, InputFile } from 'grammy';
import { JALALI_MONTHS_FA, jalaliMonthRange, PaychiError, tehranToday, toJalali, type FinanceEntry, type FinanceKind } from '@paychi/core';
import type { BotContext } from '../context.ts';
import { escapeHtml } from '../i18n.ts';
import { show } from '../util.ts';
import { applyPatch, BUY_HELP, faDate, faNumber, missing, parsePurchase, renderDraft, renderSummary, splitPurchases, STATUS_FA, toCsv, toInput, withMargin, type FinanceDraft } from '../finance.ts';
import { toAscii } from '../invoice.ts';

/** The books: /finance, /buy, /expense and the card shown when an order is completed. In Persian. */
export const finance = new Composer<BotContext>();
const staff = finance.filter(ctx => ctx.isStaff);

const MAX_AT_ONCE = 10;
const PAGE = 8;

// ---------- recording ----------

async function draftContext(ctx: BotContext) {
  const [lookup, settings] = [await ctx.paychi.rates.lookup(), await ctx.paychi.finance.settings()];
  return { today: tehranToday(), liveRate: (c: string) => lookup(c, 'IRR') ?? null, partners: settings.partners };
}

const emptyDraft = (kind: FinanceKind): FinanceDraft => ({
  kind, date: tehranToday(), title: '', qty: 1, currency: 'USD', unitMinor: null, feeMinor: 0, rate: null, rateSource: 'live', receivedRials: kind === 'expense' ? 0 : null,
});

/** Shows what will be saved, with the button that saves it. */
async function preview(ctx: BotContext, drafts: FinanceDraft[], entryId?: number) {
  const { partners, marginPercent } = await ctx.paychi.finance.settings();
  if (!partners.length) {
    return ctx.reply('اول شریک‌ها و سهمشون از سود رو تعریف کن، بعد خرید رو ثبت کن.', { reply_markup: new InlineKeyboard().text('⚙️ شریک‌ها و سهم‌ها', 'fin:set') });
  }
  const key = randomBytes(4).toString('hex');
  ctx.session.step = undefined;
  ctx.session.pendingFinance = { key, drafts, entryId };
  const gaps = drafts.map(missing);
  const kb = new InlineKeyboard();
  if (gaps.every(g => !g)) kb.text(drafts.length > 1 ? `✅ ثبت ${faNumber(drafts.length)} خرید` : '✅ ثبت', `fin:ok:${key}`);
  if (drafts.length === 1) kb.text('✏️ اصلاح', `fin:edit:${key}`);
  kb.row();
  const waiting = drafts.filter(d => d.kind === 'sale' && d.receivedRials === null && !missing(d));
  if (waiting.length) kb.text(`دریافتی = هزینه + ${faNumber(marginPercent)}٪`, `fin:mg:${key}`).row();
  kb.text('✖️ فعلاً نه', `fin:no:${key}`);
  const body = drafts.map((d, i) => renderDraft(d, partners) + (gaps[i] ? `\n⚠️ کمه: ${escapeHtml(gaps[i]!)}` : '')).join('\n\n');
  await show(ctx, `💰 <b>${entryId || drafts.some(d => 'id' in d) ? 'اصلاح خرید' : 'ثبت خرید'}</b>\n\n${body}`, kb);
}

/** After an order is completed (or from its page): its purchase, filled in as far as known. */
export async function offerPurchase(ctx: BotContext, ref: string) {
  let draft;
  try { draft = await ctx.paychi.finance.draftForOrder(ref); } catch (err) {
    if (err instanceof PaychiError && err.code === 'invalid_input') return; // test orders stay out of the books
    throw err;
  }
  await preview(ctx, [draft]);
}

async function recordCommand(ctx: BotContext, kind: FinanceKind) {
  const blocks = splitPurchases((ctx.message?.text ?? '').replace(/^\/\S+\s*/, ''));
  if (!blocks.length) return ctx.reply(BUY_HELP, { parse_mode: 'HTML' });
  if (blocks.length > MAX_AT_ONCE) return ctx.reply(`حداکثر ${faNumber(MAX_AT_ONCE)} خرید با هم. بقیه رو توی پیام بعدی بفرست.`);
  const known = await draftContext(ctx);
  const drafts: FinanceDraft[] = [];
  for (const [i, block] of blocks.entries()) {
    const { patch, error } = parsePurchase(block);
    const at = blocks.length > 1 ? `خرید ${faNumber(i + 1)}: ` : '';
    if (error) return ctx.reply(`⚠️ ${at}این رو نفهمیدم: ${error}`);
    if (patch.orderRef && drafts.some(d => d.orderRef === patch.orderRef)) return ctx.reply(`⚠️ ${at}${patch.orderRef} دو بار اومده. هر سفارش یک ردیف داره.`);
    let base = emptyDraft(kind);
    if (patch.orderRef) {
      try { base = await ctx.paychi.finance.draftForOrder(patch.orderRef); } catch (err) {
        if (!(err instanceof PaychiError)) throw err;
        return ctx.reply(`⚠️ ${at}${escapeHtml(patch.orderRef)} ${err.code === 'not_found' ? 'پیدا نشد.' : 'سفارش آزمایشیه و توی حساب نمیاد.'}`);
      }
    }
    const applied = applyPatch(base, patch, known);
    if (applied.error) return ctx.reply(`⚠️ ${at}این رو نفهمیدم: ${applied.error}`);
    drafts.push(applied.draft);
  }
  await preview(ctx, drafts);
}

staff.command('buy', ctx => recordCommand(ctx, 'sale'));
staff.command('expense', ctx => recordCommand(ctx, 'expense'));
staff.callbackQuery('fin:help', async ctx => { await ctx.answerCallbackQuery(); await show(ctx, BUY_HELP, new InlineKeyboard().text('🔙 مالی', 'fin:h:0')); });
staff.callbackQuery(/^fin:o:(PC-\w+)$/, async ctx => { await ctx.answerCallbackQuery(); await offerPurchase(ctx, ctx.match[1]!); });

/** The purchases a card's button belongs to; an old card says so instead of saving something else. */
async function pending(ctx: BotContext, key: string) {
  const p = ctx.session.pendingFinance;
  if (p?.key === key) return p;
  await ctx.answerCallbackQuery({ text: 'این کارت قدیمیه. دوباره بازش کن.', show_alert: true });
  return null;
}

staff.callbackQuery(/^fin:ok:(\w+)$/, async ctx => {
  const p = await pending(ctx, ctx.match[1]!);
  if (!p) return;
  if (p.drafts.some(missing)) return void await ctx.answerCallbackQuery();
  const inputs = p.drafts.map(toInput);
  const saved = p.entryId ? [await ctx.paychi.finance.update(ctx.user.id, p.entryId, inputs[0]!)] : await ctx.paychi.finance.record(ctx.user.id, inputs);
  ctx.session.pendingFinance = undefined;
  await ctx.answerCallbackQuery({ text: 'ثبت شد' });
  if (saved.length === 1) return entryView(ctx, saved[0]!);
  await show(ctx, `✅ ${faNumber(saved.length)} خرید ثبت شد.`, new InlineKeyboard().text('💰 مالی', 'fin:h:0').text('📋 لیست', 'fin:l:0'));
});

staff.callbackQuery(/^fin:edit:(\w+)$/, async ctx => {
  const p = await pending(ctx, ctx.match[1]!);
  if (!p) return;
  await ctx.answerCallbackQuery();
  ctx.session.step = { name: 'fin_edit', key: p.key };
  await ctx.reply('فقط چیزی که عوض شده رو بنویس، مثلاً:\n<code>21.5usd نرخ:294100 دریافتی:7250000</code>\nیا هر کدوم توی یک خط:\n<code>مشتری: سارا\nاز: کارت مجازی دلاری</code>', { parse_mode: 'HTML' });
});

staff.callbackQuery(/^fin:mg:(\w+)$/, async ctx => {
  const p = await pending(ctx, ctx.match[1]!);
  if (!p) return;
  await ctx.answerCallbackQuery();
  const { marginPercent } = await ctx.paychi.finance.settings();
  await preview(ctx, p.drafts.map(d => d.kind === 'sale' && d.receivedRials === null ? withMargin({ ...d, marginPercent }) : d), p.entryId);
});

staff.callbackQuery(/^fin:no:(\w+)$/, async ctx => {
  if (ctx.session.pendingFinance?.key === ctx.match[1]) ctx.session.pendingFinance = undefined;
  await ctx.answerCallbackQuery();
  await show(ctx, 'ثبت نشد.', new InlineKeyboard().text('💰 مالی', 'fin:h:0'));
});

// ---------- overview ----------

/** "0" this Jalali month, "1" the one before, ..., "all" everything. */
function period(code: string): { title: string; range: { from?: string; to?: string } } {
  if (code === 'all') return { title: 'از اول', range: {} };
  const now = toJalali(tehranToday());
  const n = now.y * 12 + now.m - 1 - Number(code);
  const y = Math.floor(n / 12), m = n % 12 + 1;
  return { title: `${JALALI_MONTHS_FA[m - 1]} ${String(y).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]!)}`, range: jalaliMonthRange(y, m) };
}

async function home(ctx: BotContext, code = '0') {
  ctx.session.step = undefined;
  const p = period(code);
  const [summary, unrecorded, settings] = [await ctx.paychi.finance.summary(p.range), await ctx.paychi.finance.unrecordedOrders(), await ctx.paychi.finance.settings()];
  const kb = new InlineKeyboard().text('➕ ثبت خرید', 'fin:help').text('📋 لیست', 'fin:l:0').row();
  for (const o of unrecorded.slice(0, 5)) kb.text(`❗️ ${o.ref} · ${o.title.slice(0, 24)}`, `fin:o:${o.ref}`).row();
  if (code === 'all') kb.text('این ماه', 'fin:h:0');
  else {
    kb.text('◀️ ماه قبل', `fin:h:${Number(code) + 1}`);
    if (code !== '0') kb.text('ماه بعد ▶️', `fin:h:${Number(code) - 1}`);
    kb.text('از اول', 'fin:h:all');
  }
  kb.row().text('📤 خروجی اکسل', `fin:csv:${code}`).text('⚙️ شریک‌ها و سهم‌ها', 'fin:set').row().text('🔙 Admin', 'adm:home');
  await show(ctx, [
    renderSummary(summary, p.title),
    unrecorded.length ? '\n❗️ این سفارش‌ها تکمیل شدن ولی خریدشون ثبت نشده.' : '',
    settings.partners.length ? '' : '\n⚙️ هنوز شریکی تعریف نشده.',
  ].filter(Boolean).join('\n'), kb);
}
staff.command('finance', ctx => home(ctx));
staff.callbackQuery(/^fin:h:(\d{1,3}|all)$/, async ctx => { await ctx.answerCallbackQuery(); await home(ctx, ctx.match[1]!); });

staff.callbackQuery(/^fin:csv:(\d{1,3}|all)$/, async ctx => {
  const p = period(ctx.match[1]!);
  const entries = await ctx.paychi.finance.list(p.range);
  if (!entries.length) return void await ctx.answerCallbackQuery({ text: 'چیزی ثبت نشده.' });
  await ctx.answerCallbackQuery();
  await ctx.replyWithDocument(new InputFile(Buffer.from(toCsv(entries), 'utf8'), `paychi-finance-${p.range.from ?? 'all'}.csv`), { caption: `مالی پی‌چی · ${p.title}` });
});

staff.callbackQuery(/^fin:l:(\d+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const page = Number(ctx.match[1]), all = await ctx.paychi.finance.list();
  const kb = new InlineKeyboard();
  for (const e of all.slice(page * PAGE, (page + 1) * PAGE)) {
    kb.text(`${STATUS_FA[e.status].split(' ')[0]} ${faDate(e.date).slice(5)} · ${e.title.slice(0, 22)}${e.customer ? ' · ' + e.customer.slice(0, 14) : ''}`, `fin:v:${e.id}`).row();
  }
  if (page > 0) kb.text('◀️ جدیدتر', `fin:l:${page - 1}`);
  if (all.length > (page + 1) * PAGE) kb.text('قدیمی‌تر ▶️', `fin:l:${page + 1}`);
  kb.row().text('🔙 مالی', 'fin:h:0');
  await show(ctx, all.length ? `📋 <b>خریدها</b> (${faNumber(all.length)})\n✅ کامل · 🟡 منتظر پول · 🟠 منتظر نرخ` : 'هنوز خریدی ثبت نشده.', kb);
});

async function entryView(ctx: BotContext, e: FinanceEntry) {
  const kb = new InlineKeyboard().text('✏️ اصلاح', `fin:e:${e.id}`).text('🗑 حذف', `fin:d:${e.id}`).row();
  if (e.orderRef) kb.text('📦 سفارش', `adm:o:${e.orderRef}`);
  kb.text('📋 لیست', 'fin:l:0').text('💰 مالی', 'fin:h:0');
  await show(ctx, `<b>${e.ref}</b> · ${STATUS_FA[e.status]}\n\n${renderDraft(e, e.shares)}`, kb);
}
staff.callbackQuery(/^fin:v:(\d+)$/, async ctx => { await ctx.answerCallbackQuery(); await entryView(ctx, await ctx.paychi.finance.get(Number(ctx.match[1]))); });
staff.callbackQuery(/^fin:e:(\d+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const e = await ctx.paychi.finance.get(Number(ctx.match[1]));
  await preview(ctx, [e], e.id);
});
staff.callbackQuery(/^fin:d:(\d+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const e = await ctx.paychi.finance.get(Number(ctx.match[1]));
  await show(ctx, `«${escapeHtml(e.title)}» از حساب حذف بشه؟`, new InlineKeyboard().text('🗑 بله، حذف کن', `fin:dd:${e.id}`).text('✖️ نه', `fin:v:${e.id}`));
});
staff.callbackQuery(/^fin:dd:(\d+)$/, async ctx => {
  await ctx.paychi.finance.remove(ctx.user.id, Number(ctx.match[1]));
  await ctx.answerCallbackQuery({ text: 'حذف شد' });
  await home(ctx);
});

// ---------- partners and usual profit ----------

async function settingsView(ctx: BotContext) {
  ctx.session.step = undefined;
  const s = await ctx.paychi.finance.settings();
  const kb = new InlineKeyboard().text('✏️ تغییر شریک‌ها و سهم‌ها', 'fin:sp').row();
  for (const p of s.partners) kb.text(`اصلاح اسم ${p.name.slice(0, 30)}`, `fin:pr:${p.id}`).row();
  kb.text(`درصد سود معمول: ${faNumber(s.marginPercent)}٪`, 'fin:sm').row().text('🔙 مالی', 'fin:h:0');
  await show(ctx, ['⚙️ <b>شریک‌ها و سهم از سود</b>', '',
    ...(s.partners.length ? s.partners.map(p => `${escapeHtml(p.name)}: ${faNumber(p.percent)}٪`) : ['هنوز شریکی تعریف نشده.']), '',
    'تغییرها فقط روی خریدهای بعدی اثر دارن. خریدهای ثبت‌شده با همون سهم قبلی می‌مونن.'].join('\n'), kb);
}
staff.callbackQuery('fin:set', async ctx => { await ctx.answerCallbackQuery(); await settingsView(ctx); });
for (const [cb, step, prompt] of [
  ['fin:sp', 'fin_partners', 'همه‌ی شریک‌ها رو بنویس، هر کدوم یک خط با درصدش. جمع باید ۱۰۰ بشه:\n<code>شریک یک 50\nشریک دو 50</code>'],
  ['fin:sm', 'fin_margin', 'درصد سود معمول رو بنویس، مثلاً <code>14</code>'],
] as const) {
  staff.callbackQuery(cb, async ctx => {
    await ctx.answerCallbackQuery();
    ctx.session.step = { name: step };
    await ctx.reply(prompt, { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('✖️ لغو', 'fin:set') });
  });
}
staff.callbackQuery(/^fin:pr:(\w+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  ctx.session.step = { name: 'fin_rename', id: ctx.match[1]! };
  await ctx.reply('اسم درست رو بنویس. توی خریدهای قبلی هم توی خلاصه با همین اسم میاد.', { reply_markup: new InlineKeyboard().text('✖️ لغو', 'fin:set') });
});

/** "Name 50" or "Name: 50%" per line; null when a line doesn't fit or the total isn't 100. */
export function parsePartners(text: string): { name: string; percent: number }[] | null {
  const list = text.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const m = toAscii(l).match(/^(.+?)[\s:]+(\d+(?:\.\d+)?)\s*%?$/);
    return m ? { name: m[1]!.trim(), percent: Number(m[2]) } : null;
  });
  if (!list.length || list.some(p => !p)) return null;
  const ok = list as { name: string; percent: number }[];
  return Math.abs(ok.reduce((a, p) => a + p.percent, 0) - 100) < 0.001 && new Set(ok.map(p => p.name)).size === ok.length ? ok : null;
}

staff.on('message:text', async (ctx, next) => {
  const step = ctx.session.step, text = ctx.message.text.trim();
  if (!step || text.startsWith('/')) return next();
  switch (step.name) {
    case 'fin_edit': {
      const p = ctx.session.pendingFinance;
      if (!p || p.key !== step.key) { ctx.session.step = undefined; return home(ctx); }
      const { patch, error } = parsePurchase(text);
      const applied = error ? { error } : applyPatch(p.drafts[0]!, patch, await draftContext(ctx));
      if (applied.error || !('draft' in applied)) return ctx.reply(`⚠️ این رو نفهمیدم: ${applied.error}`);
      return preview(ctx, [applied.draft], p.entryId);
    }
    case 'fin_partners': {
      const list = parsePartners(text);
      if (!list) return ctx.reply('⚠️ هر خط باید اسم و درصد باشه، بدون اسم تکراری، و جمع درصدها ۱۰۰ بشه.');
      await ctx.paychi.finance.setPartners(ctx.user.id, list);
      return settingsView(ctx);
    }
    case 'fin_margin': {
      const n = Number(toAscii(text).replace(/%$/, '').trim() || NaN);
      if (!(n >= 0 && n <= 1000)) return ctx.reply('⚠️ فقط یک عدد بنویس، مثلاً 14');
      await ctx.paychi.finance.setMargin(ctx.user.id, n);
      return settingsView(ctx);
    }
    case 'fin_rename': {
      try { await ctx.paychi.finance.renamePartner(ctx.user.id, step.id, text.split('\n')[0]!); } catch (err) {
        if (err instanceof PaychiError && err.code === 'invalid_input') return ctx.reply('⚠️ این اسم مال یه شریک دیگه‌ست.');
        throw err;
      }
      return settingsView(ctx);
    }
  }
  return next();
});
