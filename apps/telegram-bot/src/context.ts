import type { Context, SessionFlavor, StorageAdapter } from 'grammy';
import type { FileInput, FileLoader, Lang, Paychi, PlanOffer, User } from '@paychi/core';
import type { Key } from './i18n.ts';
import type { FinanceDraft } from './finance.ts';

export interface Draft {
  productId?: number;
  variantId?: number;
  details: string[];
  files: FileInput[];
  currency?: string;
  amountMinor?: number;
  /** Encrypted (SecretBox, bound to the user) while the draft sits in the session store. */
  credentials?: string;
  wantsLogin?: boolean;
  /** Plans found for the link, so a button press can pick one. */
  plans?: { name: string; amountMinor: number; currency: string; verified: boolean; offer?: PlanOffer; wasMinor?: number }[];
  planName?: string;
  /** The introductory offer the customer asked for, in words for the operator. */
  offer?: string;
}

export type Step =
  | { name: 'req_details' }
  | { name: 'req_amount' }
  | { name: 'req_login' }
  | { name: 'req_note' }
  | { name: 'cat_details' }
  | { name: 'add_login'; ref: string }
  | { name: 'receipt'; ref: string }
  | { name: 'cust_msg'; ref: string }
  | { name: 'admin_msg'; ref: string }
  | { name: 'admin_rename'; productId: number }
  | { name: 'admin_quote'; ref: string }
  | { name: 'admin_reject'; ref: string }
  | { name: 'admin_payment_problem'; ref: string }
  | { name: 'admin_complete'; ref: string }
  | { name: 'admin_gw_assign'; txnId: number }
  | { name: 'admin_gw_deposit' }
  | { name: 'wallet_amount'; forRef?: string }
  | { name: 'payout_amount' }
  | { name: 'payout_dest'; amountMinor: number }
  | { name: 'payout_holder'; amountMinor: number; destination: string }
  | { name: 'admin_payout_sent'; ref: string }
  | { name: 'admin_payout_reject'; ref: string }
  | { name: 'fin_edit'; key: string }
  | { name: 'fin_partners' }
  | { name: 'fin_margin' }
  | { name: 'fin_rename'; id: string };

export interface SessionData {
  step?: Step;
  draft?: Draft;
  /** Cash-out waiting for the customer's confirmation. */
  pendingPayout?: { amountMinor: number; destination: string; holder: string };
  pendingQuote?: { ref: string; itemAmountMinor: number; itemCurrency: string; feeMinor?: number; note?: string };
  /** Purchases waiting for the operator's OK. The key ties buttons to the card they were sent with. */
  pendingFinance?: { key: string; drafts: FinanceDraft[]; entryId?: number };
}

export interface BotFlavor {
  paychi: Paychi;
  user: User;
  lang: Lang;
  t: (key: Key, params?: Record<string, string | number>) => string;
  isStaff: boolean;
  /** Downloads stored Telegram files (for reading invoices). */
  loadFile?: FileLoader;
}

export type BotContext = Context & SessionFlavor<SessionData> & BotFlavor;

/** Keeps chat state in Postgres so a restart doesn't drop half-finished requests. */
export function dbSessionStorage(paychi: Paychi): StorageAdapter<SessionData> {
  const db = paychi.db;
  return {
    async read(key) {
      const { rows } = await db.query<{ value: SessionData }>('SELECT value FROM kv_sessions WHERE key = $1', ['tg:' + key]);
      return rows[0]?.value;
    },
    async write(key, value) {
      await db.query(
        `INSERT INTO kv_sessions (key, value, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        ['tg:' + key, JSON.stringify(value)],
      );
    },
    async delete(key) {
      await db.query('DELETE FROM kv_sessions WHERE key = $1', ['tg:' + key]);
    },
  };
}
