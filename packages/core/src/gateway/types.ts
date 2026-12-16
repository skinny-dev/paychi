export type PaymentStatus = 'pending' | 'verified' | 'expired' | 'cancelled';

export interface Payment {
  id: number;
  ref: string;
  /** order: pays one order. wallet_topup: adds money to the customer's Paychi Wallet. */
  purpose: 'order' | 'wallet_topup';
  orderId: number | null;
  userId: number | null;
  provider: string;
  methodId: string | null;
  status: PaymentStatus;
  baseAmountMinor: number;
  amountMinor: number;
  currency: string;
  cardId: string | null;
  providerRef: string | null;
  expiresAt: Date;
  verifiedAt: Date | null;
  verifiedBy: string | null;
  createdAt: Date;
}

export type BankTxnStatus = 'new' | 'matched' | 'unmatched' | 'ignored';

export interface BankTransaction {
  id: number;
  source: 'sms' | 'statement' | 'operator' | 'demo';
  cardId: string | null;
  amountMinor: number;
  currency: string;
  occurredAt: Date;
  raw: string | null;
  status: BankTxnStatus;
  paymentId: number | null;
  note: string | null;
  createdAt: Date;
}

type Row = Record<string, any>;

export const toPayment = (r: Row): Payment => ({
  id: r.id, ref: r.ref, purpose: r.purpose, orderId: r.order_id, userId: r.user_id, provider: r.provider, methodId: r.method_id,
  status: r.status, baseAmountMinor: Number(r.base_amount_minor), amountMinor: Number(r.amount_minor), currency: r.currency,
  cardId: r.card_id, providerRef: r.provider_ref, expiresAt: new Date(r.expires_at), verifiedAt: r.verified_at ? new Date(r.verified_at) : null,
  verifiedBy: r.verified_by, createdAt: new Date(r.created_at),
});

export const toBankTxn = (r: Row): BankTransaction => ({
  id: r.id, source: r.source, cardId: r.card_id, amountMinor: Number(r.amount_minor), currency: r.currency,
  occurredAt: new Date(r.occurred_at), raw: r.raw, status: r.status, paymentId: r.payment_id, note: r.note, createdAt: new Date(r.created_at),
});
