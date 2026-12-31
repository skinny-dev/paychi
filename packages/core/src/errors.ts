export type PaychiErrorCode =
  | 'not_found'
  | 'forbidden'
  | 'invalid_transition'
  | 'invalid_input'
  | 'rate_missing'
  | 'method_unavailable'
  | 'payment_window_expired'
  | 'no_secret_key'
  /** Not enough in the Paychi Wallet. */
  | 'insufficient_balance'
  /** Pinning to the popular section needs a brand with a .png icon. */
  | 'brand_icon_required'
  /** Portal sign-in codes: not configured, asked again too soon / too often, wrong, or expired. */
  | 'unavailable'
  | 'too_soon'
  | 'too_many'
  | 'bad_code'
  | 'code_expired'
  | 'send_failed';

export class PaychiError extends Error {
  constructor(readonly code: PaychiErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'PaychiError';
  }
}
