import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { convertMinor, findPaymentMethod, matchBrand, type Brand, PaychiError, TERMINAL, type Payout, type TopUp, type WalletTxn, type RateLookup, type Order, type OrderStatus, type Paychi, type User } from '@paychi/core';
import { body, HttpError, limiter, str } from './http.ts';

/**
 * Client portal API (/api/my/*): customers log in with Telegram and manage their orders.
 *
 * What a customer never gets here: stored login details (only whether some were sent),
 * operator notes, detected prices, or anything about other customers' orders.
 */
export interface PortalOptions {
  botUsername: string;
  /** Bot token, only for checking Telegram Login Widget data. */
  botToken?: string | null;
  /** Show Telegram's Login Widget (needs the portal's domain set with /setdomain in @BotFather). */
  widget?: boolean;
  /** Where "New request" goes: the main website. */
  siteUrl?: string;
  trustProxy?: boolean;
  /** Public portal address with a trailing slash, e.g. https://my.paychi.com/ (Google needs an absolute one). */
  url?: string | null;
  /** "Sign in with Google": an OAuth client from Google Cloud with redirect URI <portal origin>/api/my/google/callback. */
  google?: { clientId: string; clientSecret: string; fetch?: typeof fetch } | null;
}

export const SESSION_COOKIE = 'paychi_session';
const GSTATE_COOKIE = 'paychi_gstate';
const REF_RE = /^PC-[A-Z0-9]{4,10}$/;
const OPEN_ORDER: OrderStatus[] = ['submitted', 'quoted', 'awaiting_payment', 'payment_submitted', 'paid'];

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function createPortalApi(paychi: Paychi, opts: PortalOptions) {
  const limit = limiter();
  const methodOf = (id: string | null) => findPaymentMethod(paychi.config, id);

  const secure = (req: IncomingMessage) =>
    !!opts.trustProxy && String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim() === 'https';
  // Account logins only travel encrypted: over https (behind our proxy) or from this machine.
  const credentialsOk = (req: IncomingMessage) =>
    !!paychi.secrets && (secure(req) || ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? ''));

  function sessionCookie(req: IncomingMessage, value: string | null) {
    const attrs = ['Path=/', 'HttpOnly', 'SameSite=Lax', ...(secure(req) ? ['Secure'] : []),
      value ? `Max-Age=${30 * 86_400}` : 'Max-Age=0'];
    return `${SESSION_COOKIE}=${value ?? ''}; ${attrs.join('; ')}`;
  }
  const setSession = (req: IncomingMessage, res: ServerResponse, value: string | null) => res.setHeader('set-cookie', sessionCookie(req, value));

  const portalBase = opts.url || '/my/';
  const googleReady = opts.google && /^https?:\/\//.test(portalBase) ? opts.google : null;
  const googleRedirect = googleReady ? `${new URL(portalBase).origin}/api/my/google/callback` : '';
  const redirect = (res: ServerResponse, to: string) => { res.writeHead(302, { location: to, 'cache-control': 'no-store' }); res.end(); };

  async function currentUser(req: IncomingMessage): Promise<User | null> {
    const t = cookies(req)[SESSION_COOKIE];
    return t ? paychi.portal.userForSession(t) : null;
  }

  const me = (u: User) => ({
    name: u.displayName, username: u.username, language: u.language, email: u.email, telegram: u.platform === 'telegram',
    phone: u.phone ? u.phone.replace(/^(.*)(\d{4})$/, (_, a: string, b: string) => a.replace(/\d/g, '•') + b) : null,
  });

  // Brands change rarely: read them at most once a minute for the icons next to order titles.
  let brandCache: { at: number; list: Brand[] } | null = null;
  async function brandList(): Promise<Brand[]> {
    if (!brandCache || Date.now() - brandCache.at > 60_000) brandCache = { at: Date.now(), list: await paychi.catalog.brands().catch(() => []) };
    return brandCache.list;
  }
  const brandOut = (o: Order, brands: Brand[]) => {
    const b = matchBrand(brands, { link: o.link, text: [o.title, o.planName].filter(Boolean).join(' ') });
    return b?.icon ? { slug: b.slug, name: b.nameEn, nameFa: b.nameFa, color: b.color, icon: '/' + b.icon } : null;
  };

  /** The order as its customer sees it. `rates` adds a rial estimate of the total (shown in toman). */
  function orderOut(o: Order, rates?: RateLookup, brands: Brand[] = []) {
    const m = methodOf(o.paymentMethodId);
    const rate = rates && o.itemCurrency && o.totalMinor !== null && o.status !== 'submitted' ? rates(o.itemCurrency, 'IRR') : undefined;
    return {
      // What it costs in rial: the amount to pay once chosen, else today's rate (an estimate).
      irr: o.payCurrency === 'IRR' && o.payAmountMinor !== null && o.status !== 'quoted' ? { minor: o.payAmountMinor, exact: true }
        : rate !== undefined ? { minor: convertMinor(o.totalMinor!, o.itemCurrency!, 'IRR', rate), exact: false } : null,
      ref: o.ref, title: o.title, brand: brandOut(o, brands), status: o.status, kind: o.kind, planName: o.planName, link: o.link,
      createdAt: o.createdAt, updatedAt: o.updatedAt,
      item: o.itemAmountMinor !== null && o.itemCurrency && o.status !== 'submitted' ? { amountMinor: o.itemAmountMinor, currency: o.itemCurrency } : null,
      feeMinor: o.status !== 'submitted' ? o.feeMinor : null,
      totalMinor: o.status !== 'submitted' ? o.totalMinor : null,
      pay: o.payAmountMinor !== null && o.payCurrency && ['awaiting_payment', 'payment_submitted', 'paid', 'completed'].includes(o.status)
        ? { amountMinor: o.payAmountMinor, currency: o.payCurrency, method: m ? { id: m.id, label: m.label } : null, deadline: o.payDeadline }
        : null,
      quoteNote: o.quoteNote,
      deliveryNote: o.status === 'completed' ? o.deliveryNote : null,
      rejectReason: o.status === 'rejected' ? o.rejectReason : null,
      hasCredentials: o.hasCredentials,
      open: !TERMINAL.includes(o.status),
      canCancel: ['submitted', 'quoted', 'awaiting_payment'].includes(o.status),
    };
  }

  /** Where and how much to pay for an order waiting for payment (card-to-card: the card and exact amount reserved for it). */
  async function paymentFor(o: Order) {
    const m = methodOf(o.paymentMethodId);
    if (o.status !== 'awaiting_payment' || !m || o.payAmountMinor === null || !o.payCurrency) return null;
    const open = m.type === 'card_to_card' ? await paychi.gateway.openForOrder(o.id) : null;
    const card = open?.card ? { number: open.card.number, holder: open.card.holder, bank: open.card.bank } : null;
    return {
      method: { id: m.id, type: m.type, label: m.label }, amountMinor: o.payAmountMinor, currency: o.payCurrency,
      deadline: o.payDeadline, card, exact: !!open,
      // Online (Shaparak): POST /orders/<ref>/pay-online gives the bank page. Off in demo-only setups.
      online: m.type === 'online' && paychi.gateway.onlineReady, sandbox: m.type === 'online' && paychi.gateway.onlineSandbox,
      // Same text the bot shows, with the placeholders filled.
      instructions: Object.fromEntries((['fa', 'en'] as const).map(lang => [lang, m.instructions[lang]
        .replace('{amount}', String(o.payAmountMinor)).replace('{ref}', o.ref).replace('{deadline}', '')
        .replace('{card}', card ? card.number.replace(/(\d{4})(?=\d)/g, '$1-') : '').replace('{holder}', card?.holder ?? '')
        .replace('{bank}', card?.bank[lang] ?? '')])),
    };
  }

  async function detail(o: Order, userId: number) {
    const [events, messages, payment, options] = await Promise.all([
      paychi.db.query<{ to_status: string; created_at: Date }>('SELECT to_status, created_at FROM order_events WHERE order_id = $1 ORDER BY id', [o.id]),
      paychi.orders.messages(o.id, 50),
      paymentFor(o),
      o.status === 'quoted' || o.status === 'awaiting_payment' ? paychi.orders.paymentOptions(o.ref, userId).catch(() => []) : Promise.resolve([]),
    ]);
    return {
      order: orderOut(o, await paychi.rates.lookup(), await brandList()),
      timeline: events.rows.map(e => ({ status: e.to_status, at: e.created_at })),
      messages: messages.map(m => ({ id: m.id, from: m.sender, text: m.text, at: m.createdAt })),
      payment,
      options: [
        ...options.filter(x => x.available).map(x => ({ id: x.method.id, label: x.method.label, type: x.method.type, amountMinor: x.payAmountMinor, currency: x.method.currency, available: true, balanceMinor: x.balanceMinor ?? null })),
        // Coming soon, unless demo mode already offers it above.
        ...paychi.config.paymentMethods.filter(m => !m.enabled && m.comingSoon && !options.some(x => x.available && x.method.id === m.id)).map(m => ({ id: m.id, label: m.label, type: m.type, amountMinor: null, currency: m.currency, available: false })),
      ],
      // Pay from wallet: shown even when the balance is short, with what's missing, so the customer can top up.
      wallet: (() => {
        const w = options.find(x => x.method.type === 'wallet');
        return w && w.payAmountMinor !== undefined ? {
          id: w.method.id, currency: w.method.currency, amountMinor: w.payAmountMinor, balanceMinor: w.balanceMinor ?? 0,
          enough: w.available, shortMinor: Math.max(0, w.payAmountMinor - (w.balanceMinor ?? 0)),
        } : null;
      })(),
      telegramUrl: `https://t.me/${opts.botUsername}?start=${o.ref}`,
      demo: paychi.gateway.demoForEveryone,
    };
  }

  // ---------- wallet ----------

  const txnOut = (t: WalletTxn) => ({ ref: t.ref, kind: t.kind, product: t.product, currency: t.currency, amountMinor: t.amountMinor, demo: t.demoMinor !== 0, note: t.kind === 'spend' || t.kind === 'refund' ? t.note : null, at: t.createdAt });
  const payoutOut = (p: Payout) => ({ ref: p.ref, status: p.status, currency: p.currency, amountMinor: p.amountMinor, destination: p.destination.replace(/^(.{4}).*(.{4})$/, '$1 •••• $2'), holder: p.holder, note: p.status === 'rejected' ? p.note : null, at: p.createdAt, doneAt: p.doneAt });
  const topUpOut = (t: TopUp | null) => t && ({
    ref: t.payment.ref, status: t.payment.status, method: { id: t.method.id, type: t.method.type, label: t.method.label },
    amountMinor: t.payment.amountMinor, currency: t.payment.currency, deadline: t.payment.expiresAt, demoOnly: t.demoOnly,
    card: t.card && !t.demoOnly ? { number: t.card.number, holder: t.card.holder, bank: t.card.bank } : null,
    payUrl: t.payUrl,
  });

  async function walletView(userId: number) {
    const w = paychi.wallet;
    const [balances, txns, open, payouts, methods] = await Promise.all([
      w.balances(userId), w.history(userId, 30), w.openTopUp(userId), w.payouts(userId, 10), w.topUpMethods(userId),
    ]);
    return {
      enabled: w.enabled,
      balances,
      txns: txns.map(txnOut),
      topUp: topUpOut(open),
      payouts: payouts.map(payoutOut),
      methods: methods.map(m => ({ id: m.method.id, type: m.method.type, label: m.method.label, available: m.available, soon: !m.available, demoOnly: m.demoOnly })),
      limits: { minTopUp: paychi.config.wallet.minTopUp, maxTopUp: paychi.config.wallet.maxTopUp, minPayout: paychi.config.wallet.minPayout },
      demo: paychi.gateway.demoForEveryone,
    };
  }

  /** Answers /api/my/* requests. Returns false for paths it doesn't own. */
  return async function handle(req: IncomingMessage, res: ServerResponse, path: string, ip: string, json: (status: number, data: unknown) => void): Promise<boolean> {
    if (!path.startsWith('/api/my/')) return false;
    const p = path.slice('/api/my'.length);
    const post = req.method === 'POST';
    if (!post && req.method !== 'GET') throw new HttpError(405, 'method');
    // Cross-site forms can't set custom headers, so this (with SameSite cookies) stops CSRF.
    if (post && req.headers['x-paychi'] !== '1') throw new HttpError(403, 'csrf');
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 200) || null;

    if (p === '/config' && !post) {
      return json(200, { bot: opts.botUsername, codes: paychi.portal.codeChannels, google: !!googleReady, widget: !!(opts.widget && opts.botToken), siteUrl: opts.siteUrl ?? '/', credentials: credentialsOk(req) }), true;
    }

    // ---------- login ----------
    if (p === '/login' && post) {
      limit(`mylogin:${ip}`, 10);
      const r = await paychi.portal.startLogin();
      return json(201, { pollSecret: r.pollSecret, code: r.code, expiresAt: r.expiresAt, telegramUrl: `https://t.me/${opts.botUsername}?start=login_${r.token}` }), true;
    }
    // ---------- Google (redirects, not JSON) ----------
    if (p === '/google/start' && !post) {
      if (!googleReady) throw new HttpError(404, 'not_found');
      limit(`mygoogle:${ip}`, 20);
      const q = new URL(req.url ?? '/', 'http://x').searchParams;
      const request = /^[A-Za-z0-9_-]{16,40}$/.test(q.get('request') ?? '') ? q.get('request')! : '';
      const state = randomBytes(18).toString('base64url');
      res.setHeader('set-cookie', `${GSTATE_COOKIE}=${state}.${request}; Path=/api/my/google; HttpOnly; SameSite=Lax; Max-Age=600${secure(req) ? '; Secure' : ''}`);
      redirect(res, 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: googleReady.clientId, redirect_uri: googleRedirect, response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account',
      }));
      return true;
    }
    if (p === '/google/callback' && !post) {
      if (!googleReady) throw new HttpError(404, 'not_found');
      const q = new URL(req.url ?? '/', 'http://x').searchParams;
      const [state = '', request = ''] = (cookies(req)[GSTATE_COOKIE] ?? '').split('.');
      res.setHeader('set-cookie', `${GSTATE_COOKIE}=; Path=/api/my/google; HttpOnly; SameSite=Lax; Max-Age=0`);
      const back = (hash: string) => redirect(res, `${portalBase}${request ? `?request=${request}` : ''}#${hash}`);
      if (!state || q.get('state') !== state || !q.get('code')) return back('error=google'), true;
      try {
        const f = googleReady.fetch ?? fetch;
        const tok = await f('https://oauth2.googleapis.com/token', {
          method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(10_000),
          body: new URLSearchParams({ code: q.get('code')!, client_id: googleReady.clientId, client_secret: googleReady.clientSecret, redirect_uri: googleRedirect, grant_type: 'authorization_code' }),
        }).then(r => r.json() as Promise<{ access_token?: string }>);
        if (!tok.access_token) throw new Error('no access token');
        const u = await f('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(10_000) })
          .then(r => r.json() as Promise<{ sub?: string; email?: string; email_verified?: boolean; name?: string }>);
        if (!u.sub) throw new Error('no google id');
        const r = await paychi.portal.loginWithGoogle({ sub: u.sub, email: u.email ?? null, emailVerified: u.email_verified === true, name: u.name ?? null }, ua);
        // Keep the state cookie cleared and set the session.
        res.setHeader('set-cookie', [`${GSTATE_COOKIE}=; Path=/api/my/google; HttpOnly; SameSite=Lax; Max-Age=0`, sessionCookie(req, r.session)]);
        return back('/'), true;
      } catch (err) {
        console.error('google sign-in failed', err);
        return back('error=google'), true;
      }
    }

    if (p === '/login/code' && post) {
      limit(`mycode:${ip}`, 5);
      const b = await body(req);
      const channel = b.channel === 'email' ? 'email' : 'phone';
      const r = await paychi.portal.requestCode(channel, str(b.address ?? b.phone, 254));
      return json(201, { resendIn: r.resendIn, expiresIn: r.expiresIn }), true;
    }
    if (p === '/login/verify' && post) {
      limit(`myverify:${ip}`, 20);
      const b = await body(req);
      const r = await paychi.portal.verifyCode(b.channel === 'email' ? 'email' : 'phone', str(b.address ?? b.phone, 254), str(b.code, 12), ua, str(b.name, 60) || null);
      setSession(req, res, r.session);
      return json(200, { me: me(r.user), created: r.created }), true;
    }
    if (p === '/login/poll' && post) {
      limit(`mypoll:${ip}`, 90);
      const r = await paychi.portal.pollLogin(str((await body(req)).pollSecret, 80), ua);
      if (r.status !== 'approved') return json(200, { status: r.status }), true;
      setSession(req, res, r.session);
      return json(200, { status: 'approved', me: me(r.user) }), true;
    }
    if (p === '/login/link' && post) {
      limit(`mylink:${ip}`, 10);
      const r = await paychi.portal.redeemLink(str((await body(req)).token, 80), ua);
      if (!r) throw new HttpError(410, 'link_expired');
      setSession(req, res, r.session);
      return json(200, { me: me(r.user) }), true;
    }
    if (p === '/login/telegram' && post) {
      if (!opts.widget || !opts.botToken) throw new HttpError(404, 'not_found');
      limit(`mytg:${ip}`, 10);
      const r = await paychi.portal.loginWithWidget(await body(req), opts.botToken, ua).catch(err => {
        if (err instanceof PaychiError && err.code === 'forbidden') throw new HttpError(401, 'bad_login');
        throw err;
      });
      setSession(req, res, r.session);
      return json(200, { me: me(r.user) }), true;
    }
    if (p === '/logout' && post) {
      const t = cookies(req)[SESSION_COOKIE];
      const all = (await body(req)).all === true;
      const u = all ? await currentUser(req) : null;
      if (u) await paychi.portal.logoutAll(u.id);
      else if (t) await paychi.portal.logout(t);
      setSession(req, res, null);
      return json(200, { ok: true }), true;
    }

    // ---------- signed in ----------
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'login_required');
    limit(`my:${user.id}`, 120);

    if (p === '/me' && !post) {
      const { rows: [c] } = await paychi.db.query<{ open: number; all: number }>(
        `SELECT count(*) FILTER (WHERE status = ANY($2))::int AS open, count(*)::int AS all FROM orders WHERE user_id = $1`, [user.id, OPEN_ORDER]);
      return json(200, { me: me(user), counts: { open: Number(c?.open ?? 0), all: Number(c?.all ?? 0) } }), true;
    }
    if (p === '/me' && post) {
      const name = str((await body(req)).name, 60);
      await paychi.portal.setName(user.id, name);
      return json(200, { me: me(await paychi.users.get(user.id)) }), true;
    }
    // A request started on the website's front page (POST /api/requests): it becomes this customer's order.
    if (p === '/requests/claim' && post) {
      limit(`myclaim:${user.id}`, 20);
      const order = await paychi.web.claim(str((await body(req)).token, 60), user.id);
      return json(200, { ref: order.ref }), true;
    }
    if (p === '/orders' && !post) {
      const url = new URL(req.url ?? '/', 'http://x');
      const filter = url.searchParams.get('filter') === 'open' ? 'open' : url.searchParams.get('filter') === 'done' ? 'done' : 'all';
      const offset = Math.max(0, Math.min(10_000, Number(url.searchParams.get('offset')) || 0));
      const statuses = filter === 'open' ? OPEN_ORDER : filter === 'done' ? TERMINAL : null;
      const rates = await paychi.rates.lookup();
      const brands = await brandList();
      const list = (await paychi.orders.listForUser(user.id, 21, offset, statuses)).map(o => orderOut(o, rates, brands));
      return json(200, { orders: list.slice(0, 20), more: list.length > 20 }), true;
    }

    if (p === '/wallet' && !post) return json(200, await walletView(user.id)), true;
    if (p === '/wallet/topup' && post) {
      limit(`mytop:${user.id}`, 10);
      const b = await body(req);
      const amount = Number(b.amountMinor);
      if (!Number.isSafeInteger(amount)) throw new HttpError(400, 'invalid_input');
      await paychi.wallet.startTopUp(user.id, { amountMinor: amount, methodId: str(b.method, 40) });
      return json(201, await walletView(user.id)), true;
    }
    const wt = p.match(/^\/wallet\/topup\/(PY-[A-Za-z0-9]{4,10})\/(cancel|demo-pay)$/);
    if (wt && post) {
      const ref = wt[1]!.toUpperCase();
      if (wt[2] === 'cancel') await paychi.wallet.cancelTopUp(user.id, ref);
      else {
        // Demo installs only (PAYCHI_PAYMENTS_DEMO=all): demo money, never paid out.
        if (!paychi.gateway.demoForEveryone) throw new HttpError(403, 'demo_off');
        await paychi.wallet.demoPayTopUp(user.id, ref);
      }
      return json(200, await walletView(user.id)), true;
    }
    if (p === '/wallet/payout' && post) {
      limit(`mypayout:${user.id}`, 5);
      const b = await body(req);
      const amount = Number(b.amountMinor);
      if (!Number.isSafeInteger(amount)) throw new HttpError(400, 'invalid_input');
      const payout = await paychi.wallet.requestPayout(user.id, { amountMinor: amount, destination: str(b.destination, 40), holder: str(b.holder, 80) });
      await paychi.outbox.add('wallet_payout', { payoutId: payout.id, userId: user.id, event: 'requested' });
      return json(201, await walletView(user.id)), true;
    }
    const wp = p.match(/^\/wallet\/payout\/(CO-[A-Za-z0-9]{4,10})\/cancel$/);
    if (wp && post) {
      const payout = await paychi.wallet.cancelPayout(user.id, wp[1]!.toUpperCase());
      await paychi.outbox.add('wallet_payout', { payoutId: payout.id, userId: user.id, event: 'cancelled' });
      return json(200, await walletView(user.id)), true;
    }

    const m = p.match(/^\/orders\/(PC-[A-Za-z0-9]{4,10})(\/[a-z-]+)?$/);
    if (m) {
      const ref = m[1]!.toUpperCase();
      if (!REF_RE.test(ref)) throw new HttpError(404, 'not_found');
      const action = m[2] ?? '';
      // Someone else's order looks exactly like a missing one.
      const order = await paychi.orders.getForUser(ref, user.id);
      if (action === '' && !post) return json(200, await detail(order, user.id)), true;
      if (action === '/pay' && post) {
        limit(`mypay:${user.id}`, 10);
        const methodId = str((await body(req)).method, 40);
        const updated = await paychi.orders.choosePaymentMethod(ref, user.id, methodId);
        return json(200, await detail(updated, user.id)), true;
      }
      if (action === '/pay-online' && post) {
        limit(`myipg:${user.id}`, 10);
        const { redirectUrl } = await paychi.gateway.onlineLinkForOrder(ref, user.id);
        return json(200, { redirectUrl }), true;
      }
      if (action === '/demo-pay' && post) {
        // Demo installs only (PAYCHI_PAYMENTS_DEMO=all): marks the order paid, no money moves.
        if (!paychi.gateway.demoForEveryone) throw new HttpError(403, 'demo_off');
        await paychi.gateway.demoPay(ref, user.id);
        return json(200, await detail(await paychi.orders.getForUser(ref, user.id), user.id)), true;
      }
      if (action === '/cancel' && post) {
        const updated = await paychi.orders.cancel(ref, user.id);
        return json(200, await detail(updated, user.id)), true;
      }
      if (action === '/credentials' && post) {
        // Write-only: encrypted for operators, never sent back to the browser.
        if (!credentialsOk(req)) throw new HttpError(403, 'https_required');
        limit(`mycred:${user.id}`, 10);
        const text = str((await body(req)).text, 4000);
        if (!text) throw new HttpError(400, 'empty');
        await paychi.orders.addCredentials(ref, user.id, text);
        await paychi.outbox.add('customer_message', { orderId: order.id, userId: user.id, text: '🔐 Login details added on the web panel (use Reveal in the bot).' });
        return json(200, await detail(await paychi.orders.getForUser(ref, user.id), user.id)), true;
      }
      if (action === '/messages' && post) {
        limit(`mymsg:${user.id}`, 10);
        const text = str((await body(req)).text, 2000);
        if (!text) throw new HttpError(400, 'empty');
        const { order: o, message } = await paychi.orders.customerMessage(ref, user.id, text);
        await paychi.outbox.add('customer_message', { orderId: o.id, userId: user.id, text: message.text });
        return json(201, await detail(o, user.id)), true;
      }
    }
    throw new HttpError(404, 'not_found');
  };
}
