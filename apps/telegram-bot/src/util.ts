import { GrammyError, type InlineKeyboard } from 'grammy';
import { PaychiError, type FileInput } from '@paychi/core';
import type { BotContext } from './context.ts';

/** Edits the message behind a button press, or sends a new one. */
export async function show(ctx: BotContext, text: string, keyboard?: InlineKeyboard): Promise<void> {
  const opts = { parse_mode: 'HTML' as const, reply_markup: keyboard, link_preview_options: { is_disabled: true } };
  if (ctx.callbackQuery?.message) {
    try {
      await ctx.editMessageText(text, opts);
      return;
    } catch (err) {
      if (err instanceof GrammyError && err.description.includes('message is not modified')) return;
      // Media messages can't be edited into text; fall through and send a new one.
    }
  }
  await ctx.reply(text, opts);
}

/** Maps core errors to a user-facing message key. */
export function errorKey(err: unknown) {
  if (err instanceof PaychiError) {
    if (err.code === 'not_found') return 'not_found' as const;
    if (err.code === 'payment_window_expired') return 'window_expired' as const;
    if (err.code === 'no_secret_key') return 'credentials_unavailable' as const;
    if (err.code === 'insufficient_balance') return 'insufficient_balance' as const;
    if (err.code === 'invalid_transition' || err.code === 'method_unavailable') return 'not_allowed' as const;
  }
  return null;
}

/** Pulls a photo / document out of a message as a stored file reference. */
export function fileFromMessage(ctx: BotContext): FileInput | null {
  const m = ctx.message;
  if (!m) return null;
  const caption = m.caption ?? null;
  if (m.photo?.length) return { platform: 'telegram', fileRef: 'photo:' + m.photo[m.photo.length - 1]!.file_id, text: caption };
  if (m.document) return { platform: 'telegram', fileRef: 'document:' + m.document.file_id, text: caption };
  return null;
}

/** Sends back a file saved by fileFromMessage. */
export async function sendStoredFile(ctx: BotContext, chatId: number | string, fileRef: string, caption?: string) {
  const [kind, id] = fileRef.split(':', 2) as [string, string];
  if (kind === 'photo') return ctx.api.sendPhoto(chatId, id, { caption });
  return ctx.api.sendDocument(chatId, id, { caption });
}
