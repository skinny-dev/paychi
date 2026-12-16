import type { Payment } from './types.ts';

/**
 * An online payment provider (Shaparak IPG through an aggregator such as Zibal
 * or Zarinpal, or a bank's own gateway). Card-to-card is handled by the
 * gateway itself, because its confirmation comes from bank messages, not a callback.
 *
 * Every Iranian IPG follows the same three steps: register the payment and get a
 * redirect URL, receive the customer back on the callback URL, then call verify
 * from the server before trusting the result. Only verify decides.
 */
export interface OnlineProvider {
  readonly id: string;
  /** Test environment: no real money. */
  readonly sandbox?: boolean;
  /** Registers the payment with the provider. */
  start(payment: Payment, callbackUrl: string): Promise<{ redirectUrl: string; providerRef: string }>;
  /** The bank page for a payment that was already registered. */
  payUrl(providerRef: string): string;
  /** Reads the provider reference out of the callback request's query or body. */
  callbackRef(params: Record<string, string>): string | null;
  /** Asks the provider whether the money really arrived. Must be idempotent. */
  verify(payment: Payment, params: Record<string, string>): Promise<{ ok: boolean; cardMask?: string; trace?: string }>;
}
