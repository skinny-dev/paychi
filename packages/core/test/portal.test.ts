import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LogSender, normalizeEmail, normalizePhone } from '../src/services/codes.ts';
import { forwardOrderEventsToBot } from '../src/services/portal.ts';
import { setup } from './helpers.ts';

async function withSenders() {
  const s = await setup();
  const sms = new LogSender('phone'), mail = new LogSender('email');
  s.paychi.portal.setCodeSender('phone', sms);
  s.paychi.portal.setCodeSender('email', mail);
  const quiet = console.warn; console.warn = () => {};
  return { ...s, sms, mail, restore: () => { console.warn = quiet; } };
}

describe('portal sign-in', () => {
  it('normalizes phones and emails', () => {
    expect(normalizePhone('0912 345 6789')).toBe('989123456789');
    expect(normalizePhone('۰۹۱۲۳۴۵۶۷۸۹')).toBe('989123456789');
    expect(normalizePhone('+98 912-345-6789')).toBe('989123456789');
    expect(normalizePhone('9123456789')).toBe('989123456789');
    expect(normalizePhone('+7 916 123 45 67')).toBe('79161234567');
    expect(normalizePhone('02112345678')).toBeNull(); // Iranian landline
    expect(normalizePhone('hello')).toBeNull();
    expect(normalizeEmail(' Me@Example.COM ')).toBe('me@example.com');
    expect(normalizeEmail('nope@')).toBeNull();
  });

  it('signs up with a phone code, then signs the same account back in', async () => {
    const { paychi, sms, restore } = await withSenders();
    try {
      await paychi.portal.requestCode('phone', '09123456789');
      const code = sms.sent.at(-1)!.code;
      await expect(paychi.portal.verifyCode('phone', '09123456789', '00000')).rejects.toMatchObject({ code: 'bad_code' });
      const a = await paychi.portal.verifyCode('phone', '+989123456789', code, null, 'Sara');
      expect(a.created).toBe(true);
      expect(a.user).toMatchObject({ platform: 'web', displayName: 'Sara', phone: '+989123456789' });
      expect((await paychi.portal.userForSession(a.session))?.id).toBe(a.user.id);
      // A code works once.
      await expect(paychi.portal.verifyCode('phone', '09123456789', code)).rejects.toMatchObject({ code: 'code_expired' });
      // Asking again within a minute is refused with the wait.
      await expect(paychi.portal.requestCode('phone', '09123456789')).rejects.toMatchObject({ code: 'too_soon' });
      await paychi.db.query(`UPDATE portal_codes SET created_at = created_at - interval '2 minutes'`);
      await paychi.portal.requestCode('phone', '09123456789');
      const b = await paychi.portal.verifyCode('phone', '09123456789', sms.sent.at(-1)!.code);
      expect(b).toMatchObject({ created: false, user: { id: a.user.id } });
    } finally { restore(); }
  });

  it('locks a code after 5 wrong tries and refuses unset channels', async () => {
    const { paychi, sms, restore } = await withSenders();
    try {
      await paychi.portal.requestCode('phone', '09120000000');
      const right = sms.sent.at(-1)!.code;
      const wrong = right === '11111' ? '22222' : '11111';
      for (let i = 0; i < 4; i++) await expect(paychi.portal.verifyCode('phone', '09120000000', wrong)).rejects.toMatchObject({ code: 'bad_code' });
      await expect(paychi.portal.verifyCode('phone', '09120000000', wrong)).rejects.toMatchObject({ code: 'code_expired' });
      await expect(paychi.portal.verifyCode('phone', '09120000000', right)).rejects.toMatchObject({ code: 'code_expired' });
      paychi.portal.setCodeSender('email', null);
      await expect(paychi.portal.requestCode('email', 'a@b.co')).rejects.toMatchObject({ code: 'unavailable' });
      expect(paychi.portal.codeChannels).toEqual(['phone']);
    } finally { restore(); }
  });

  it('a phone shared with the Telegram bot opens that same account, with its orders', async () => {
    const { paychi, customer, sms, restore } = await withSenders();
    try {
      await paychi.users.setPhone(customer.id, '989121112233'); // as Telegram sends it
      await paychi.portal.requestCode('phone', '09121112233');
      const r = await paychi.portal.verifyCode('phone', '09121112233', sms.sent.at(-1)!.code);
      expect(r).toMatchObject({ created: false, user: { id: customer.id, platform: 'telegram' } });
    } finally { restore(); }
  });

  it('email code and Google land in the same account for the same verified email', async () => {
    const { paychi, mail, restore } = await withSenders();
    try {
      await paychi.portal.requestCode('email', 'Me@Example.com');
      expect(mail.sent.at(-1)!.address).toBe('me@example.com');
      const a = await paychi.portal.verifyCode('email', 'me@example.com', mail.sent.at(-1)!.code);
      expect(a.user.email).toBe('me@example.com');
      const g = await paychi.portal.loginWithGoogle({ sub: 'g-1', email: 'ME@example.com', emailVerified: true, name: 'Me' });
      expect(g).toMatchObject({ created: false, user: { id: a.user.id } });
      // An unverified Google email doesn't take over an account.
      const other = await paychi.portal.loginWithGoogle({ sub: 'g-2', email: 'me@example.com', emailVerified: false, name: 'X' });
      expect(other.created).toBe(true);
      expect(other.user.id).not.toBe(a.user.id);
      expect((await paychi.portal.loginWithGoogle({ sub: 'g-2', email: null, emailVerified: false, name: null })).user.id).toBe(other.user.id);
    } finally { restore(); }
  });

  it('logs in through the bot: confirm with a code, or a one-time link', async () => {
    const { paychi, customer } = await setup();
    const req = await paychi.portal.startLogin();
    expect(await paychi.portal.pollLogin(req.pollSecret)).toEqual({ status: 'pending' });
    expect(await paychi.portal.loginRequest(req.token)).toMatchObject({ code: req.code, status: 'pending', expired: false });
    expect(await paychi.portal.answerLogin(req.token, customer.id, true)).toBe(true);
    expect(await paychi.portal.answerLogin(req.token, customer.id, true)).toBe(false);
    const ok = await paychi.portal.pollLogin(req.pollSecret, 'test');
    expect(ok).toMatchObject({ status: 'approved', user: { id: customer.id } });
    expect(await paychi.portal.pollLogin(req.pollSecret)).toEqual({ status: 'expired' }); // turned into a session once
    // Knowing the t.me token isn't enough to get the session: only the poll secret is.
    expect(await paychi.portal.pollLogin(req.token)).toEqual({ status: 'expired' });

    const denied = await paychi.portal.startLogin();
    await paychi.portal.answerLogin(denied.token, customer.id, false);
    expect(await paychi.portal.pollLogin(denied.pollSecret)).toEqual({ status: 'denied' });

    const link = await paychi.portal.createLoginLink(customer.id);
    const s = await paychi.portal.redeemLink(link);
    expect(s?.user.id).toBe(customer.id);
    expect(await paychi.portal.redeemLink(link)).toBeNull();

    await paychi.portal.logout(s!.session);
    expect(await paychi.portal.userForSession(s!.session)).toBeNull();
    expect(await paychi.portal.logoutAll(customer.id)).toBe(1);
    expect(await paychi.portal.userForSession((ok as any).session)).toBeNull();
  });

  it('checks Telegram Login Widget data', async () => {
    const { paychi, customer } = await setup();
    const botToken = '123:abc';
    const sign = (d: Record<string, string>) => {
      const check = Object.keys(d).sort().map(k => `${k}=${d[k]}`).join('\n');
      return createHmac('sha256', createHash('sha256').update(botToken).digest()).update(check).digest('hex');
    };
    const data = { id: '100', first_name: 'Customer', auth_date: String(Math.floor(Date.now() / 1000)) };
    const r = await paychi.portal.loginWithWidget({ ...data, hash: sign(data) }, botToken);
    expect(r.user.id).toBe(customer.id);
    await expect(paychi.portal.loginWithWidget({ ...data, first_name: 'Evil', hash: sign(data) }, botToken)).rejects.toMatchObject({ code: 'forbidden' });
    const old = { ...data, auth_date: String(Math.floor(Date.now() / 1000) - 200_000) };
    await expect(paychi.portal.loginWithWidget({ ...old, hash: sign(old) }, botToken)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('hands website order changes to the bot through the outbox', async () => {
    const { paychi, customer } = await setup();
    forwardOrderEventsToBot(paychi.orders, paychi.outbox);
    const o = await paychi.orders.createCustom(customer.id, { details: 'https://example.com' });
    await paychi.orders.cancel(o.ref, customer.id);
    const items = await paychi.outbox.take();
    expect(items.map(i => i.kind === 'order_event' && i.payload.to)).toEqual(['submitted', 'cancelled']);
    expect(await paychi.outbox.take()).toEqual([]);
  });
});
