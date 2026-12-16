import nodemailer from 'nodemailer';

/**
 * Sends one-time sign-in codes for the client portal.
 * Email: SMTP_URL=smtps://user:pass@smtp.example.com:465 and MAIL_FROM="Paychi <no-reply@paychi.com>"
 *        (PORTAL_EMAIL=log prints codes instead: testing only).
 * SMS: pick the service with env:
 *   PORTAL_SMS=kavenegar  KAVENEGAR_API_KEY=…  KAVENEGAR_TEMPLATE=…   (verify/lookup template with %token)
 *   PORTAL_SMS=smsir      SMSIR_API_KEY=…      SMSIR_TEMPLATE_ID=…    (verify template with a CODE parameter)
 *   PORTAL_SMS=log        prints codes to the server log: for testing only, never in production
 */
export interface CodeSender {
  readonly channel: 'phone' | 'email';
  readonly name: string;
  send(address: string, code: string): Promise<void>;
}

/** Normalizes a phone number to digits with country code. Iranian local forms (0912…, 912…) get 98. Null if not a phone. */
export function normalizePhone(input: string): string | null {
  const ascii = input
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .trim();
  if (!/^[+\d][\d\s()-]*$/.test(ascii)) return null;
  let d = ascii.replace(/\D/g, '');
  if (ascii.startsWith('+')) { /* already international */ }
  else if (d.startsWith('00')) d = d.slice(2);
  else if (/^09\d{9}$/.test(d)) d = '98' + d.slice(1);
  else if (/^9\d{9}$/.test(d)) d = '98' + d;
  else if (d.startsWith('0')) return null; // a local number that isn't an Iranian mobile: country unknown
  if (d.startsWith('98') && !/^989\d{9}$/.test(d)) return null; // Iranian numbers: mobiles only
  return d.length >= 10 && d.length <= 15 ? d : null;
}

export function normalizeEmail(input: string): string | null {
  const e = input.trim().toLowerCase();
  return e.length <= 254 && /^[^\s@<>()",;:]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e) ? e : null;
}

/** Iranian SMS services expect the local 09… form for Iranian numbers. */
const localIran = (digits: string) => (digits.startsWith('98') ? '0' + digits.slice(2) : '00' + digits);

export class KavenegarSender implements CodeSender {
  readonly channel = 'phone' as const;
  readonly name = 'kavenegar';
  constructor(private apiKey: string, private template: string) {}
  async send(phone: string, code: string): Promise<void> {
    const url = `https://api.kavenegar.com/v1/${encodeURIComponent(this.apiKey)}/verify/lookup.json?` +
      new URLSearchParams({ receptor: localIran(phone), token: code, template: this.template });
    const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`kavenegar ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
}

export class SmsIrSender implements CodeSender {
  readonly channel = 'phone' as const;
  readonly name = 'smsir';
  constructor(private apiKey: string, private templateId: number, private param = 'CODE') {}
  async send(phone: string, code: string): Promise<void> {
    const r = await fetch('https://api.sms.ir/v1/send/verify', {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/json', accept: 'application/json', 'x-api-key': this.apiKey },
      body: JSON.stringify({ mobile: localIran(phone), templateId: this.templateId, parameters: [{ name: this.param, value: code }] }),
    });
    if (!r.ok) throw new Error(`sms.ir ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
}

/** Prints the code to the log. For local testing only. */
export class LogSender implements CodeSender {
  readonly name = 'log';
  constructor(readonly channel: 'phone' | 'email' = 'phone') {}
  readonly sent: { address: string; code: string }[] = [];
  async send(phone: string, code: string): Promise<void> {
    this.sent.push({ address: phone, code });
    console.warn(`[portal] sign-in code for ${this.channel === 'phone' ? '+' : ''}${phone}: ${code} (log sender: testing only)`);
  }
}

/** The SMS sender configured in the environment, or null (then phone sign-in is off). */
export function smsSenderFromEnv(env: NodeJS.ProcessEnv = process.env): CodeSender | null {
  switch ((env.PORTAL_SMS || '').toLowerCase()) {
    case 'kavenegar':
      if (!env.KAVENEGAR_API_KEY || !env.KAVENEGAR_TEMPLATE) throw new Error('PORTAL_SMS=kavenegar needs KAVENEGAR_API_KEY and KAVENEGAR_TEMPLATE');
      return new KavenegarSender(env.KAVENEGAR_API_KEY, env.KAVENEGAR_TEMPLATE);
    case 'smsir':
      if (!env.SMSIR_API_KEY || !Number(env.SMSIR_TEMPLATE_ID)) throw new Error('PORTAL_SMS=smsir needs SMSIR_API_KEY and SMSIR_TEMPLATE_ID');
      return new SmsIrSender(env.SMSIR_API_KEY, Number(env.SMSIR_TEMPLATE_ID), env.SMSIR_PARAM || 'CODE');
    case 'log':
      return new LogSender();
    case '':
      return null;
    default:
      throw new Error(`Unknown PORTAL_SMS: ${env.PORTAL_SMS}`);
  }
}

/** Emails the code in Persian and English. */
export class SmtpSender implements CodeSender {
  readonly channel = 'email' as const;
  readonly name = 'smtp';
  private transport: nodemailer.Transporter;
  constructor(smtpUrl: string, private from: string) {
    this.transport = nodemailer.createTransport(smtpUrl);
  }
  async send(email: string, code: string): Promise<void> {
    const fa = `کد ورود شما به پی‌چی: ${code}\nاین کد ۵ دقیقه اعتبار دارد. آن را به کسی ندهید؛ پی‌چی هیچ‌وقت کد را از شما نمی‌پرسد.`;
    const en = `Your Paychi sign-in code: ${code}\nIt works for 5 minutes. Don't share it: Paychi never asks you for it.`;
    await this.transport.sendMail({
      from: this.from, to: email, subject: `${code} · کد ورود پی‌چی / Paychi sign-in code`,
      text: `${fa}\n\n${en}`,
      html: `<div dir="rtl" style="font-family:Tahoma,sans-serif;font-size:15px;line-height:1.7">کد ورود شما به پی‌چی:<div style="font-size:30px;font-weight:bold;letter-spacing:6px;color:#0500FF;direction:ltr;text-align:right">${code}</div>این کد ۵ دقیقه اعتبار دارد. آن را به کسی ندهید.</div><hr style="border:0;border-top:1px solid #ddd"><div dir="ltr" style="font-family:Arial,sans-serif;font-size:14px;color:#555">Your Paychi sign-in code is <b>${code}</b>. It works for 5 minutes. Don't share it.</div>`,
    });
  }
}

/** The email sender configured in the environment, or null (then email sign-in is off). */
export function emailSenderFromEnv(env: NodeJS.ProcessEnv = process.env): CodeSender | null {
  if ((env.PORTAL_EMAIL || '').toLowerCase() === 'log') return new LogSender('email');
  if (!env.SMTP_URL) return null;
  if (!env.MAIL_FROM) throw new Error('SMTP_URL needs MAIL_FROM, e.g. "Paychi <no-reply@paychi.com>"');
  return new SmtpSender(env.SMTP_URL, env.MAIL_FROM);
}
