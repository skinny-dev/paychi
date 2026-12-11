export type PaychiErrorCode =
  | 'not_found'
  | 'forbidden'
  | 'invalid_transition'
  | 'invalid_input'
  | 'rate_missing'
  | 'method_unavailable'
  | 'payment_window_expired'
  | 'no_secret_key';

export class PaychiError extends Error {
  constructor(readonly code: PaychiErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'PaychiError';
  }
}
