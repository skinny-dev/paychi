import { readFile } from 'node:fs/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { body, HttpError, int, limiter, str } from './http.ts';
import { createPortalApi, type PortalOptions } from './portal.ts';
import { extname, join, normalize, sep } from 'node:path';
import { extractUrls, hostOf, isInvoiceLink, isTopUp, matchRequest, PaychiError, planScore, type ClarifyTurn, type LogoFetch, type Paychi, type PlanOption } from '@paychi/core';

export interface WebOptions {
  /** Telegram bot username, for the t.me start link. */
  botUsername: string;
  /** Folders served as static files, first match wins. */
  staticDirs: string[];
  /** Read the client IP from X-Forwarded-For (only behind a proxy you run). */
  trustProxy?: boolean;
  /** Max milliseconds to wait for a site's pricing page. */
  plansTimeoutMs?: number;
  /** AI request reading is configured (shown to the page so it can say so). */
  ai?: boolean;
  /** Most AI calls (hints + follow-ups) per UTC day across all visitors; after that, names only. */
  aiDailyCap?: number;
  /** Most AI hints per client per minute; names-only hints keep working past it. */
  aiHintsPerMinute?: number;
  /**
   * Secret for the Payment Gateway's deposit intake (an SMS forwarder app on the phone
   * that receives the bank's messages). No token = the intake is off. Only accepted over
   * https behind a trusted proxy (TRUST_PROXY=1 and X-Forwarded-Proto: https) or from the same machine.
   */
  gatewayToken?: string | null;
  /**
   * Client portal: served at /my on every host, and at / on `portal.host` (e.g. my.paychi.com).
   * Off when not given.
   */
  portal?: Omit<PortalOptions, 'botUsername' | 'trustProxy'> & { host?: string | null };
  /**
   * Brand logos at /brands/<slug>.png: a file in `dir` wins (set by hand), then the real logo from a
   * logo API (logo.dev with `token`, else Google's favicon service), then the placeholder in public/brands.
   */
  brandLogos?: { dir?: string | null; token?: string | null; fetch?: LogoFetch; off?: boolean };
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.woff': 'font/woff',
};

/** Global AI budget per UTC day, shared by hints and follow-up questions. */
function aiBudget(cap: number) {
  let day = '', used = 0;
  return {
    take(): boolean {
      const today = new Date().toISOString().slice(0, 10);
      if (today !== day) { day = today; used = 0; }
      if (used >= cap) return false;
      used++;
      return true;
    },
  };
}

const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T) =>
  Promise.race([p.catch(() => fallback), new Promise<T>(r => setTimeout(() => r(fallback), ms).unref())]);

function serviceName(host: string): string {
  const root = host.replace(/^(www|app|pay|checkout|buy)\./, '').split('.')[0] ?? host;
  return root.charAt(0).toUpperCase() + root.slice(1);
}

const planOut = (p: PlanOption) => ({
  name: p.name, amountMinor: p.amountMinor, currency: p.currency, confirmed: p.source === 'paid',
  ...(p.offer ? { offer: p.offer } : {}), ...(p.wasMinor ? { wasMinor: p.wasMinor } : {}),
});

/** The website's JSON API plus static files. Reads go to the engine; orders are created by the bot. */
export function createWebHandler(paychi: Paychi, opts: WebOptions) {
  const limit = limiter();
  const budget = aiBudget(opts.aiDailyCap ?? 2000);
  const aiHintsPerMinute = opts.aiHintsPerMinute ?? 10;
  const plansTimeout = opts.plansTimeoutMs ?? 9000;

  // A slow price page keeps loading after we answer, so the next ask (the page retries once) gets it.
  type Plans = Awaited<ReturnType<typeof paychi.pricing.plansFor>>;
  const planCache = new Map<string, { at: number; p: Promise<Plans> }>();
  function plansCached(url: string): Promise<Plans> {
    const now = Date.now();
    const hit = planCache.get(url);
    if (hit && now - hit.at < 10 * 60_000) return hit.p;
    const p = paychi.pricing.plansFor(url);
    planCache.set(url, { at: now, p });
    p.then(r => { if (!r.verified.length && !r.drafted.length) planCache.delete(url); }, () => planCache.delete(url));
    if (planCache.size > 500) planCache.delete(planCache.keys().next().value!);
    return p;
  }

  async function plans(url: string, words: string[] = []) {
    let timedOut = false;
    const empty: Plans = { verified: [], drafted: [], pageUrl: null };
    const r = await withTimeout(plansCached(url).catch(() => empty), plansTimeout, null as Plans | null).then(x => x ?? (timedOut = true, empty));
    const all = [...r.verified, ...r.drafted];
    let suggested = -1, best = 0;
    all.forEach((p, i) => { const s = planScore(p.name, words); if (s > best) { best = s; suggested = i; } });
    return { plans: all.slice(0, 12).map(planOut), suggested: suggested < 12 ? suggested : -1, ...(timedOut ? { pending: true } : {}) };
  }

  async function understand(text: string) {
    if (!text) throw new HttpError(400, 'empty');
    const url = extractUrls(text)[0];
    if (url) {
      const host = hostOf(url);
      if (!host) throw new HttpError(400, 'bad_link');
      const product = await paychi.catalog.matchHost(host);
      const title = product?.nameEn ?? serviceName(host);
      if (isInvoiceLink(url)) return { kind: 'invoice', title, host, url, plans: [], suggested: -1 };
      if (isTopUp(text)) return { kind: 'link', topUp: true, title, host, url, plans: [], suggested: -1 };
      return { kind: 'link', title, host, url, ...(await plans(url, [])) };
    }
    // Names first (free); AI only within the day's budget.
    const intent = (await paychi.pricing.byName(text)) ?? (opts.ai && budget.take() ? await withTimeout(paychi.pricing.understand(text), 8000, null) : null);
    if (intent) {
      const host = hostOf(intent.url)!;
      const product = await paychi.catalog.matchHost(host);
      const title = product?.nameEn ?? serviceName(host);
      // A balance top-up has no plans to pick: the customer says how much to add.
      if (isTopUp(text)) return { kind: 'service', topUp: true, title, host, url: intent.url, words: intent.planWords, plans: [], suggested: -1 };
      return { kind: 'service', title, host, url: intent.url, words: intent.planWords, ...(await plans(intent.url, intent.planWords)) };
    }
    return { kind: 'other', title: text.slice(0, 80), host: null, url: null, plans: [], suggested: -1 };
  }

  // Live hints while the customer types: the free name list first, AI only for longer unclear text. Cached per text.
  const hintCache = new Map<string, unknown>();
  async function hint(text: string, ip: string) {
    if (text.length < 2) return { kind: 'none' };
    const key = text.toLowerCase();
    if (hintCache.has(key)) return hintCache.get(key);
    let out: Record<string, unknown> = { kind: 'none' };
    const url = extractUrls(text)[0];
    const host = url ? hostOf(url) : null;
    if (host && /\.[a-z]{2,}/i.test(host)) {
      const product = await paychi.catalog.matchHost(host);
      out = { kind: isInvoiceLink(url!) ? 'invoice' : 'link', title: product?.nameEn ?? serviceName(host), host, source: 'link' };
    } else if (!url) {
      const byName = await paychi.pricing.byName(text);
      const useAi = !byName && opts.ai && text.length >= 6 && limit.allow(`aihint:${ip}`, aiHintsPerMinute) && budget.take();
      const intent = byName ?? (useAi ? await withTimeout(paychi.pricing.understand(text), 7000, null) : null);
      // Without AI this text may still be understood later by AI, so don't cache the miss.
      if (!intent && !useAi && opts.ai) return out;
      if (intent) {
        const h = hostOf(intent.url)!;
        const product = await paychi.catalog.matchHost(h);
        out = { kind: 'service', title: product?.nameEn ?? serviceName(h), host: h, planWords: intent.planWords, source: intent.source };
      }
    }
    if (hintCache.size > 1000) hintCache.clear();
    hintCache.set(key, out);
    return out;
  }

  // A short follow-up when the request is unclear: one question and a few quick replies (engine: names list, then Claude).
  async function clarify(text: string, history: ClarifyTurn[], lang: 'fa' | 'en') {
    const named = await paychi.pricing.byName(text);
    // Names first (free); AI only while the day's budget lasts, then a plain question.
    const r = named || !opts.ai || budget.take()
      ? await withTimeout(paychi.pricing.clarify(text, history, lang), 10000, null)
      : null;
    if (!r) return { reply: lang === 'fa' ? 'این برای کدام سرویس است؟ لینکش را بفرستید.' : 'Which service is this for? Paste its link.', options: [], result: null };
    let result = null;
    if (r.intent) {
      const host = hostOf(r.intent.url)!;
      const product = await paychi.catalog.matchHost(host);
      result = { kind: 'service', title: product?.nameEn ?? serviceName(host), host, url: r.intent.url, words: r.intent.planWords, ...(await plans(r.intent.url, r.intent.planWords)) };
    }
    return { reply: r.reply.slice(0, 400), options: r.options.slice(0, 4).map(o => o.slice(0, 40)), result };
  }


  // Rial rates for showing prices in toman, plus the standard fee as a share of the price.
  let ratesCache: { at: number; v: unknown } | null = null;
  async function rates() {
    if (ratesCache && Date.now() - ratesCache.at < 60_000) return ratesCache.v;
    const list = await paychi.rates.list();
    const irr: Record<string, number> = {};
    let updatedAt: Date | null = null;
    for (const r of list) {
      if (r.quote !== 'IRR') continue;
      irr[r.base] = r.rate;
      if (!updatedAt || r.updatedAt > updatedAt) updatedAt = r.updatedAt;
    }
    let feePercent: number | null = null;
    try {
      const q = await paychi.orders.preview(100_00, paychi.config.baseCurrency);
      feePercent = Math.round((q.feeMinor / q.itemAmountMinor) * 10000) / 100;
    } catch { /* no rate yet */ }
    const v = { irr, feePercent, updatedAt };
    ratesCache = { at: Date.now(), v };
    return v;
  }

  async function preview(amountMinor: number | null, currency: string) {
    if (!amountMinor || !/^[A-Za-z]{3,4}$/.test(currency)) throw new HttpError(400, 'bad_amount');
    try {
      const q = await paychi.orders.preview(amountMinor, currency);
      return {
        itemAmountMinor: q.itemAmountMinor, itemCurrency: q.itemCurrency, feeMinor: q.feeMinor, totalMinor: q.totalMinor,
        methods: q.methods.map(m => ({ id: m.method.id, label: m.method.label, available: m.available, payAmountMinor: m.payAmountMinor ?? null, payCurrency: m.method.currency })),
        soon: paychi.config.paymentMethods.filter(m => !m.enabled && m.comingSoon).map(m => ({ id: m.id, label: m.label })),
      };
    } catch (err) {
      if (err instanceof PaychiError && err.code === 'rate_missing') throw new HttpError(409, 'rate_missing');
      throw err;
    }
  }

  async function webOrder(token: string) {
    const st = await paychi.web.status(token);
    if (!st.order) throw new HttpError(409, 'not_claimed');
    return paychi.orders.get(st.order.ref);
  }

  /** Everything the site needs to show the gateway: options, the reserved card and amount, demo mode. */
  async function payView(ref: string, userId: number) {
    const order = await paychi.orders.get(ref);
    const quoted = ['quoted', 'awaiting_payment'].includes(order.status);
    const options = quoted ? await paychi.orders.paymentOptions(ref, userId) : [];
    const open = order.status === 'awaiting_payment' ? await paychi.gateway.openForOrder(order.id) : null;
    return {
      ref: order.ref, status: order.status, totalMinor: order.totalMinor, itemCurrency: order.itemCurrency,
      demo: paychi.gateway.demoForEveryone,
      methods: paychi.config.paymentMethods
        .map(m => ({ m, q: options.find(o => o.method.id === m.id) }))
        .filter(({ m, q }) => q?.available || (!m.enabled && m.comingSoon))
        .map(({ m, q }) => ({ id: m.id, type: m.type, label: m.label, available: !!q?.available, soon: !q?.available, payAmountMinor: q?.payAmountMinor ?? null, payCurrency: m.currency })),
      payment: order.status === 'awaiting_payment' ? {
        methodId: order.paymentMethodId, amountMinor: order.payAmountMinor, currency: order.payCurrency, deadline: order.payDeadline,
        card: open?.card ? { bank: open.card.bank, number: open.card.number, holder: open.card.holder } : null,
      } : null,
    };
  }

  async function popular() {
    const items = await paychi.catalog.storefront(6);
    const brands = await paychi.catalog.brandMap();
    return items.map(p => {
      const b = p.brandId ? brands.get(p.brandId) : undefined;
      return {
        id: p.id, name: p.nameEn, nameFa: p.nameFa, host: p.merchantHosts[0] ?? null,
        // Every product in the popular section has a brand with a .png icon (see catalog.storefront).
        brand: b ? { slug: b.slug, name: b.nameEn, nameFa: b.nameFa, color: b.color, icon: b.icon ? '/' + b.icon : null } : null,
      };
    });
  }

  const portalApi = opts.portal ? createPortalApi(paychi, { ...opts.portal, url: opts.portal.url ?? null, botUsername: opts.botUsername, trustProxy: opts.trustProxy }) : null;
  const portalHost = opts.portal?.host?.toLowerCase().replace(/:\d+$/, '') || null;

  async function serveBrandLogo(slug: string, path: string, res: ServerResponse) {
    const send = (png: Uint8Array) => {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' });
      res.end(png);
    };
    const own = opts.brandLogos?.dir ? await readFile(join(opts.brandLogos.dir, `${slug}.png`)).catch(() => null) : null;
    if (own) return send(own);
    if (!opts.brandLogos?.off) {
      const logo = await paychi.catalog.brandLogo(slug, { token: opts.brandLogos?.token, fetch: opts.brandLogos?.fetch }).catch(() => null);
      if (logo) return send(logo.png);
    }
    return serveStatic(path, res); // the placeholder
  }

  async function serveStatic(path: string, res: ServerResponse) {
    const clean = normalize(decodeURIComponent(path)).replace(/^([/\\])+/, '');
    if (clean.split(sep).includes('..')) throw new HttpError(404, 'not_found');
    const candidates = clean === '' ? ['index.html'] : [clean, clean.endsWith('.html') ? '' : `${clean}.html`].filter(Boolean);
    for (const dir of opts.staticDirs) {
      for (const c of candidates) {
        const file = join(dir, c);
        if (!file.startsWith(dir)) continue;
        const data = await readFile(file).catch(() => null);
        if (!data) continue;
        res.writeHead(200, {
          'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': extname(file) === '.html' ? 'no-cache' : 'public, max-age=3600', 'x-content-type-options': 'nosniff',
          // The portal shows payment details: never inside someone else's frame, and no referrer leaves it.
          ...(c === 'my.html' ? { 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' } : {}),
        });
        res.end(data);
        return;
      }
    }
    throw new HttpError(404, 'not_found');
  }

  return async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    const ip = (opts.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim() : '') || req.socket.remoteAddress || '?';
    const json = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify(data));
    };
    try {
      const p = url.pathname;
      if (!p.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method');
        if (portalApi) {
          const host = String(req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
          // The portal is one page: /my anywhere, and every page-like path on its own host.
          if (p === '/my' || p === '/my/' || (portalHost && host === portalHost && !/\.[a-z0-9]{2,5}$/i.test(p) && !p.startsWith('/fonts/'))) return await serveStatic('/my.html', res);
        }
        const brand = p.match(/^\/brands\/([a-z0-9-]{1,40})\.png$/);
        if (brand) return await serveBrandLogo(brand[1]!, p, res);
        return await serveStatic(p, res);
      }
      limit(`api:${ip}`, 120);
      if (portalApi && await portalApi(req, res, p, ip, json)) return;
      if (p === '/api/gateway/ipg/callback' && (req.method === 'GET' || req.method === 'HEAD')) {
        // The bank page sends the customer back here. Only the server-side verify decides.
        limit(`ipg:${ip}`, 30);
        const params = Object.fromEntries(url.searchParams.entries());
        let page: IpgPage;
        try {
          const r = await paychi.gateway.completeOnline(params);
          page = { ok: r.status === 'paid', ref: r.order?.ref ?? null, wallet: r.payment.purpose === 'wallet_topup', amountMinor: r.payment.amountMinor, trace: r.trace ?? null, orphaned: !!r.orphaned, sandbox: paychi.gateway.onlineSandbox };
        } catch (err) {
          if (!(err instanceof PaychiError)) console.error('ipg callback failed:', err);
          page = { ok: false, ref: null, wallet: false, amountMinor: null, trace: null, orphaned: false, sandbox: false, error: true };
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
        res.end(ipgResultPage(page, { portalUrl: opts.portal ? (opts.portal.url ?? '/my/') : null, botUsername: opts.botUsername }));
        return;
      }
      if (p === '/api/gateway/deposits' && req.method === 'POST') {
        // Bank SMS forwarded from the phone that holds Paychi's cards. Only stores the message;
        // the bot matches it to a payment and tells the customer.
        if (!opts.gatewayToken) throw new HttpError(404, 'not_found');
        limit(`gw:${ip}`, 60);
        // The token must never cross the network in clear text: https through a proxy we trust, or the same machine.
        const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
        const https = opts.trustProxy && String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim() === 'https';
        if (!local && !https) throw new HttpError(403, 'https_required');
        const given = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
        const digest = (v: string) => createHash('sha256').update(v).digest();
        if (!timingSafeEqual(digest(given), digest(opts.gatewayToken))) throw new HttpError(401, 'unauthorized');
        const b = await body(req);
        const text = str(b.text ?? b.message ?? b.body, 2000);
        if (!text) throw new HttpError(400, 'empty');
        const at = typeof b.receivedAt === 'string' || typeof b.receivedAt === 'number' ? new Date(b.receivedAt) : null;
        const occurredAt = at && !isNaN(at.getTime()) && Math.abs(at.getTime() - Date.now()) < 3 * 86_400_000 ? at : new Date();
        const { txn, duplicate } = await paychi.gateway.recordDeposit({ source: 'sms', text, cardId: str(b.card ?? url.searchParams.get('card'), 40) || null, occurredAt });
        return json(duplicate ? 200 : 201, { id: txn.id, duplicate, amountRead: txn.amountMinor > 0 });
      }
      if (p === '/api/health' && req.method === 'GET') return json(200, { ok: true, bot: opts.botUsername, ai: !!opts.ai });
      if (p === '/api/hint' && req.method === 'POST') {
        limit(`hint:${ip}`, 60);
        return json(200, await hint(str((await body(req)).text, 300), ip));
      }
      if (p === '/api/clarify' && req.method === 'POST') {
        limit(`clarify:${ip}`, 12);
        const b = await body(req);
        const history: ClarifyTurn[] = Array.isArray(b.history)
          ? b.history.slice(-6).map((h: any): ClarifyTurn => ({ role: h?.role === 'assistant' ? 'assistant' : 'customer', text: str(h?.text, 400) })).filter((h: ClarifyTurn) => h.text) : [];
        return json(200, await clarify(str(b.text, 1000), history, b.lang === 'fa' ? 'fa' : 'en'));
      }
      if (p === '/api/popular' && req.method === 'GET') return json(200, { items: await popular() });
      if (p === '/api/brands' && req.method === 'GET') {
        // For the icons next to brand names on the site: only brands that have one.
        const brands = (await paychi.catalog.brands()).filter(b => b.icon);
        return json(200, { brands: brands.map(b => ({ slug: b.slug, name: b.nameEn, nameFa: b.nameFa, color: b.color, icon: '/' + b.icon, hosts: b.hosts })) });
      }
      if (p === '/api/rates' && req.method === 'GET') return json(200, await rates());
      if (p === '/api/understand' && req.method === 'POST') {
        limit(`understand:${ip}`, 30);
        return json(200, await understand(str((await body(req)).text)));
      }
      if (p === '/api/plans' && req.method === 'POST') {
        limit(`plans:${ip}`, 30);
        const b = await body(req);
        const url = str(b.url, 500);
        if (!hostOf(url)) throw new HttpError(400, 'bad_link');
        const words = Array.isArray(b.words) ? b.words.filter((w): w is string => typeof w === 'string').slice(0, 8) : [];
        return json(200, await plans(url, words));
      }
      if (p === '/api/preview' && req.method === 'POST') {
        const b = await body(req);
        return json(200, await preview(int(b.amountMinor), str(b.currency, 4)));
      }
      if (p === '/api/requests' && req.method === 'POST') {
        limit(`requests:${ip}`, 10);
        const b = await body(req);
        const token = await paychi.web.create({
          text: str(b.text), link: str(b.link, 1000) || null, planName: str(b.planName, 60) || null,
          itemAmountMinor: int(b.amountMinor), itemCurrency: str(b.currency, 4) || null, note: str(b.note, 1000) || null,
          lang: b.lang === 'en' ? 'en' : 'fa',
        });
        return json(201, {
          token, telegramUrl: `https://t.me/${opts.botUsername}?start=web_${token}`,
          // Continue on the website instead: the portal signs the visitor in and turns the draft into their order.
          ...(portalApi ? { portalUrl: `${opts.portal?.url ?? '/my/'}?request=${token}` } : {}),
        });
      }
      const m = p.match(/^\/api\/requests\/([A-Za-z0-9_-]{16,40})$/);
      if (m && req.method === 'GET') return json(200, await paychi.web.status(m[1]!));
      // Payment Gateway on the web: the request token the visitor holds is their key to the order.
      const pm = p.match(/^\/api\/requests\/([A-Za-z0-9_-]{16,40})\/(pay|demo-pay)$/);
      if (pm) {
        limit(`pay:${ip}`, 30);
        const order = await webOrder(pm[1]!);
        if (pm[2] === 'pay' && req.method === 'GET') return json(200, await payView(order.ref, order.userId));
        if (pm[2] === 'pay' && req.method === 'POST') {
          const method = str((await body(req)).method, 40);
          // The wallet needs the customer signed in (client portal), never just a request link.
          if (method.startsWith('wallet')) throw new HttpError(401, 'login_required');
          await paychi.orders.choosePaymentMethod(order.ref, order.userId, method);
          return json(200, await payView(order.ref, order.userId));
        }
        if (pm[2] === 'demo-pay' && req.method === 'POST') {
          // The web has no staff sign-in yet: demo pay only on a pure demo site (PAYCHI_PAYMENTS_DEMO=all).
          if (!paychi.gateway.demoForEveryone) throw new HttpError(403, 'demo_off');
          await paychi.gateway.demoPay(order.ref, order.userId);
          return json(200, await payView(order.ref, order.userId));
        }
      }
      throw new HttpError(404, 'not_found');
    } catch (err) {
      if (err instanceof HttpError) return json(err.status, { error: err.code });
      if (err instanceof PaychiError) {
        const status = ({ not_found: 404, invalid_input: 400, forbidden: 403, bad_code: 400, too_soon: 429, too_many: 429, unavailable: 503, send_failed: 502 } as Record<string, number>)[err.code] ?? 409;
        // too_soon carries the seconds to wait.
        return json(status, { error: err.code, ...(err.code === 'too_soon' ? { retryIn: Number(err.message) || 60 } : {}) });
      }
      console.error('web request failed', req.method, url.pathname, err);
      return json(500, { error: 'server_error' });
    }
  };
}

interface IpgPage { ok: boolean; ref: string | null; wallet: boolean; amountMinor: number | null; trace: string | null; orphaned: boolean; sandbox: boolean; error?: boolean }

const escHtml = (v: string) => v.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/** What the customer sees after the bank page: Persian first, with the way back to the portal and Telegram. */
export function ipgResultPage(r: IpgPage, links: { portalUrl: string | null; botUsername: string }): string {
  const toman = r.amountMinor !== null ? new Intl.NumberFormat('fa-IR').format(Math.round(r.amountMinor / 10)) + ' تومان' : '';
  const title = r.ok ? 'پرداخت موفق بود' : 'پرداخت انجام نشد';
  const lines: string[] = [];
  if (r.ok) {
    lines.push(r.wallet ? `کیف پول شما ${toman} شارژ شد.` : r.orphaned
      ? `مبلغ ${toman} دریافت شد، ولی سفارش ${r.ref ?? ''} دیگر باز نبود؛ این مبلغ به کیف پول شما اضافه شد.`
      : `سفارش ${r.ref ?? ''} پرداخت شد (${toman}). به‌زودی انجامش می‌دهیم.`);
    if (r.trace) lines.push(`کد پیگیری بانک: ${r.trace}`);
  } else {
    lines.push(r.error ? 'این پرداخت پیدا نشد یا قابل بررسی نبود.' : 'پرداخت لغو شد یا بانک آن را تأیید نکرد.');
    lines.push('اگر مبلغی از حسابتان کم شده، بانک حداکثر تا ۷۲ ساعت آن را برمی‌گرداند.');
  }
  if (r.sandbox) lines.push('درگاه آزمایشی (sandbox): پول واقعی جابه‌جا نشد.');
  const portal = links.portalUrl ? `${links.portalUrl}#/${r.wallet ? 'wallet' : r.ref ? `o/${r.ref}` : ''}` : null;
  const tg = `https://t.me/${links.botUsername}${r.ref ? `?start=${r.ref}` : ''}`;
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Paychi</title>
<style>body{margin:0;font-family:YekanBakh,Tahoma,system-ui,sans-serif;background:#f4f5fb;color:#0b0b1a;display:grid;place-items:center;min-height:100vh}
main{background:#fff;border-radius:20px;padding:32px 28px;max-width:420px;width:calc(100% - 32px);box-shadow:0 10px 40px #0500ff14;text-align:center}
.i{width:64px;height:64px;border-radius:50%;display:grid;place-items:center;margin:0 auto 12px;font-size:32px;color:#fff;background:${r.ok ? '#0500FF' : '#d33'}}
h1{font-size:22px;margin:0 0 12px}p{line-height:1.9;margin:6px 0;color:#333}a{display:block;margin-top:12px;padding:12px;border-radius:12px;text-decoration:none;font-weight:700}
.p{background:#0500FF;color:#fff}.s{border:1.5px solid #0500FF;color:#0500FF}</style></head>
<body><main><div class="i">${r.ok ? '✓' : '!'}</div><h1>${title}</h1>${lines.map(l => `<p>${escHtml(l)}</p>`).join('')}
${portal ? `<a class="p" href="${escHtml(portal)}">پنل مشتری پی‌چی</a>` : ''}<a class="${portal ? 's' : 'p'}" href="${escHtml(tg)}">بازگشت به ربات تلگرام</a>
<p style="font-size:12px;color:#888;margin-top:16px" dir="ltr">Paychi · ${r.ok ? 'Payment successful' : 'Payment not completed'}</p></main></body></html>`;
}
