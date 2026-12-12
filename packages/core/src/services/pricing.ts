import type { Db } from '../db/db.ts';
import { toOrder } from '../mappers.ts';
import type { PriceDetector } from '../pricing/detector.ts';
import type { DetectedPrice } from '../pricing/extract.ts';
import type { Order } from '../types.ts';
import type { OrderService } from './orders.ts';

/** Fetches a stored file (e.g. from Telegram) so its invoice can be read. */
export type FileLoader = (fileRef: string) => Promise<{ bytes: Buffer; mime: string } | null>;

export interface PriceChange { order: Order; previous: { amountMinor: number; currency: string }; current: DetectedPrice }

export class PricingService {
  constructor(private db: Db, private orders: OrderService, readonly detector: PriceDetector) {}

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
