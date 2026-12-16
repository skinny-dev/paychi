import type { Queryable } from '../db/db.ts';

export interface LedgerLine { account: string; amountMinor: number; currency: string }
export interface LedgerMeta { paymentId?: number | null; actor?: string | null; note?: string | null; txHash?: string | null }

/** Ledger account that holds what Paychi owes one customer's wallet (negative = owed to them). */
export const walletAccount = (userId: number) => `wallet:${userId}`;

/**
 * Books one balanced group in the double-entry ledger: per currency the lines sum to zero.
 * Lines with a zero amount are skipped.
 */
export async function bookLedger(q: Queryable, groupId: string, lines: LedgerLine[], meta: LedgerMeta = {}): Promise<void> {
  const sums = new Map<string, number>();
  for (const l of lines) sums.set(l.currency, (sums.get(l.currency) ?? 0) + l.amountMinor);
  if ([...sums.values()].some(v => v !== 0)) throw new Error(`ledger group ${groupId} does not balance`);
  for (const l of lines) {
    if (!l.amountMinor) continue;
    await q.query(
      'INSERT INTO ledger_entries (group_id, account, amount_minor, currency, payment_id, tx_hash, note, actor) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [groupId, l.account, l.amountMinor, l.currency, meta.paymentId ?? null, meta.txHash ?? null, meta.note ?? null, meta.actor ?? null],
    );
  }
}
