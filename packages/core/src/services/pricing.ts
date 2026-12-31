import type { Db } from '../db/db.ts';
import { toOrder } from '../mappers.ts';
import type { PriceDetector } from '../pricing/detector.ts';
import type { DetectedPrice } from '../pricing/extract.ts';
import type { PlanOption } from '../pricing/plans.ts';
import { guessRequest, KNOWN_SERVICE_URLS, matchRequest, type RequestIntent, type ServiceNames } from '../pricing/intent.ts';
import type { AiRequestReader, ClarifyTurn } from '../pricing/ai.ts';
import { hostOf } from '../links.ts';
import type { CatalogService } from './catalog.ts';
import type { Order } from '../types.ts';
import type { OrderService } from './orders.ts';

/** Fetches a stored file (e.g. from Telegram) so its invoice can be read. */
export type FileLoader = (fileRef: string) => Promise<{ bytes: Buffer; mime: string } | null>;

export interface ClarifyResult {
  reply: string;
  /** 2-4 short quick replies to show as chips; empty once the service is clear. */
  options: string[];
  intent?: RequestIntent;
}

const CLARIFY_TEXT = {
  en: { found: "Got it. Here are its plans.", ask: 'Which service is it? Paste a link, or pick one:', options: ['ChatGPT', 'Claude', 'Spotify', 'Something else'] },
  fa: { found: 'متوجه شدم. این هم پلن‌هایش.', ask: 'کدام سرویس است؟ لینکش را بفرستید یا یکی را انتخاب کنید:', options: ['ChatGPT', 'Claude', 'Spotify', 'چیز دیگر'] },
};

export interface PriceChange { order: Order; previous: { amountMinor: number; currency: string }; current: DetectedPrice }

export class PricingService {
  constructor(
    private db: Db, private orders: OrderService, private catalog: CatalogService, readonly detector: PriceDetector,
    private requestReader: AiRequestReader | null = null,
  ) {}

  /**
   * Which service a free-text request is about («اشتراک کلاد مکس میخواستم»):
   * the free name list first, then AI if it's configured.
   */
  /**
   * One turn of the interactive request box: a short reply, 2-4 quick-reply
   * chips, and the service once it's clear. Names list first (free), then
   * Claude if configured, then a plain fallback question.
   */
  async clarify(text: string, history: ClarifyTurn[] = [], lang: 'fa' | 'en' = 'fa'): Promise<ClarifyResult> {
    const t = text.trim();
    const byName = t ? await this.byName(t) : null;
    if (byName) return { reply: CLARIFY_TEXT[lang].found, options: [], intent: byName };
    if (t && this.requestReader?.clarify) {
      const ai = await this.requestReader.clarify(t, history, KNOWN_SERVICE_URLS, lang).catch(() => null);
      if (ai) {
        const intent = ai.url ? { url: ai.url, planWords: ai.planWords, source: 'ai' as const } : undefined;
        return { reply: ai.reply || CLARIFY_TEXT[lang].ask, options: ai.options, ...(intent ? { intent } : {}) };
      }
    }
    return { reply: CLARIFY_TEXT[lang].ask, options: CLARIFY_TEXT[lang].options };
  }

  private known: { at: number; list: ServiceNames[] } | null = null;
  /** Names of the brands and products in the database, each with the site to read plans from. Read once a minute. */
  async knownNames(): Promise<ServiceNames[]> {
    if (this.known && Date.now() - this.known.at < 60_000) return this.known.list;
    const list: ServiceNames[] = [];
    const brands = await this.catalog.brands().catch(() => []);
    for (const b of brands) if (b.hosts[0]) list.push({ url: `https://${b.hosts[0]}`, names: [b.nameEn, b.nameFa, b.nameEn.replace(/\s+(premium|nitro)$/i, ''), b.nameEn.replace(/^google\s+/i, '')] });
    const products = await this.catalog.products(undefined, { includeInactive: true }).catch(() => []);
    for (const p of products) if (p.merchantHosts[0]) list.push({ url: `https://${p.merchantHosts[0]}`, names: [p.nameEn, p.nameFa].filter(Boolean) as string[] });
    this.known = { at: Date.now(), list };
    return list;
  }

  /**
   * The service a text names without AI: the built-in names, then the brands and products in the
   * database, then a best guess for a name being typed or misspelt ("ChatGP" -> ChatGPT).
   */
  async byName(text: string): Promise<RequestIntent | null> {
    const exact = matchRequest(text);
    if (exact) return exact;
    const known = await this.knownNames();
    return matchRequest(text, known) ?? guessRequest(text, known);
  }

  async understand(text: string): Promise<RequestIntent | null> {
    const byName = await this.byName(text);
    if (byName) return byName;
    if (!this.requestReader || text.trim().length < 3) return null;
    const ai = await this.requestReader.intent(text, KNOWN_SERVICE_URLS).catch(() => null);
    return ai ? { ...ai, source: 'ai' } : null;
  }

  /**
   * Plans a customer can pick for a link: ones we've paid for or an operator
   * approved (exact price), then ones read from the site's pricing page
   * (estimates until an operator confirms).
   */
  async plansFor(url: string): Promise<{ verified: PlanOption[]; drafted: PlanOption[]; pageUrl: string | null }> {
    const host = hostOf(url);
    if (!host) return { verified: [], drafted: [], pageUrl: null };
    const verified: PlanOption[] = (await this.catalog.verifiedPlansForHost(host)).map(v => ({
      name: v.labelEn, amountMinor: v.amountMinor!, currency: v.currency!, source: 'paid',
    }));
    const found = await this.detector.plansFromUrl(url).catch(() => null);
    // An approved price still shows the offer the site has right now.
    for (const v of verified) {
      const live = found?.plans.find(p => p.name.toLowerCase() === v.name.toLowerCase());
      if (live?.offer) v.offer = live.offer;
      if (live?.wasMinor && live.amountMinor === v.amountMinor && live.currency === v.currency) v.wasMinor = live.wasMinor;
    }
    const known = new Set(verified.map(v => v.name.toLowerCase()));
    const drafted = (found?.plans ?? []).filter(p => !known.has(p.name.toLowerCase()));
    return { verified, drafted, pageUrl: found?.pageUrl ?? null };
  }

  /** Operator approves plans read from a site, so customers get exact prices from now on. */
  async approvePlans(host: string, operatorId: number, plans: PlanOption[]): Promise<number> {
    await this.orders.assertStaff(operatorId);
    const productId = await this.catalog.productForHost(host);
    for (const p of plans) await this.catalog.upsertPlan(productId, p.name, p.amountMinor, p.currency, true);
    return productId;
  }

  /** Forgets an approved plan. Customers see the site's own price (≈) again, if there is one. */
  async removePlan(variantId: number, operatorId: number): Promise<void> {
    await this.orders.assertStaff(operatorId);
    await this.catalog.deactivatePlan(variantId);
  }

  /**
   * Looks for the price of a new order: its link first, then invoice files.
   * Saves what it finds on the order as a suggestion for operators.
   */
  async detectForOrder(ref: string, loadFile?: FileLoader): Promise<DetectedPrice | null> {
    const order = await this.orders.get(ref);
    let found: DetectedPrice | null = null;
    if (order.link) found = await this.detector.fromUrl(order.link);
    if ((!found || found.confidence === 'low') && loadFile && this.detector.aiEnabled) {
      for (const a of (await this.orders.attachments(order.id)).filter(a => a.kind === 'invoice' && a.fileRef !== 'text')) {
        const file = await loadFile(a.fileRef).catch(() => null);
        if (!file) continue;
        const fromFile = await this.detector.fromFile(file.bytes, file.mime, a.text);
        if (fromFile) { found = fromFile; break; }
      }
    }
    if (found) await this.orders.saveDetectedPrice(order.id, found);
    return found;
  }

  /**
   * Re-reads the link of every quoted / awaiting-payment order and reports
   * the ones whose price moved by more than `thresholdPercent`.
   */
  async recheckOpenOrders(thresholdPercent = 1): Promise<PriceChange[]> {
    const { rows } = await this.db.query(
      `SELECT * FROM orders WHERE status IN ('quoted', 'awaiting_payment') AND link IS NOT NULL AND item_amount_minor IS NOT NULL ORDER BY id`,
    );
    const changes: PriceChange[] = [];
    for (const order of rows.map(toOrder)) {
      // No AI here: this runs every hour, and only structured page data is cheap and stable enough to compare.
      const now = await this.detector.fromUrl(order.link!, { allowAi: false }).catch(() => null);
      if (!now || now.confidence === 'low') continue;
      if (!now || now.currency !== order.itemCurrency) continue;
      const prev = order.itemAmountMinor!;
      const moved = Math.abs(now.amountMinor - prev) / prev * 100;
      const lastSeen = order.detected?.currency === now.currency ? order.detected.amountMinor : null;
      await this.orders.saveDetectedPrice(order.id, now);
      // Alert once per new price, not on every check.
      if (moved > thresholdPercent && lastSeen !== now.amountMinor) {
        changes.push({ order, previous: { amountMinor: prev, currency: order.itemCurrency! }, current: now });
      }
    }
    return changes;
  }
}
