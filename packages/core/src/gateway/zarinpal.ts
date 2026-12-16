import type { OnlineProvider } from './provider.ts';
import type { Payment } from './types.ts';

export interface ZarinpalOptions {
  merchantId: string;
  /** sandbox.zarinpal.com: any 36-character merchant id works, no money moves. */
  sandbox?: boolean;
  /** Injected in tests. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Zarinpal REST API v4 (amounts in rials). Docs: https://www.zarinpal.com/docs/paymentGateway/ */
export class ZarinpalProvider implements OnlineProvider {
  readonly id = 'zarinpal';
  private readonly host: string;
  private readonly startHost: string;
  private readonly fetch: typeof fetch;

  constructor(private opts: ZarinpalOptions) {
    if (!/^[0-9a-f-]{36}$/i.test(opts.merchantId)) throw new Error('Zarinpal merchant id must be the 36-character id from the Zarinpal panel');
    this.host = opts.sandbox ? 'https://sandbox.zarinpal.com' : 'https://payment.zarinpal.com';
    this.startHost = opts.sandbox ? 'https://sandbox.zarinpal.com' : 'https://payment.zarinpal.com';
    this.fetch = opts.fetch ?? fetch;
  }

  get sandbox(): boolean {
    return !!this.opts.sandbox;
  }

  payUrl(providerRef: string): string {
    return `${this.startHost}/pg/StartPay/${encodeURIComponent(providerRef)}`;
  }

  async start(payment: Payment, callbackUrl: string): Promise<{ redirectUrl: string; providerRef: string }> {
    const res = await this.post('/pg/v4/payment/request.json', {
      merchant_id: this.opts.merchantId,
      amount: payment.amountMinor,
      currency: 'IRR',
      callback_url: callbackUrl,
      description: `Paychi ${payment.ref}`,
      metadata: { order_id: payment.ref },
    });
    const authority = res?.data?.authority;
    if (res?.data?.code !== 100 || typeof authority !== 'string') throw new Error(`zarinpal request failed: ${describe(res)}`);
    return { providerRef: authority, redirectUrl: this.payUrl(authority) };
  }

  callbackRef(params: Record<string, string>): string | null {
    return params.Authority || params.authority || null;
  }

  async verify(payment: Payment, params: Record<string, string>): Promise<{ ok: boolean; cardMask?: string; trace?: string }> {
    // Status=NOK: the customer cancelled or the bank declined. Verify is still the only proof, but there is nothing to verify.
    if ((params.Status ?? params.status) !== 'OK') return { ok: false };
    const authority = this.callbackRef(params);
    if (!authority || authority !== payment.providerRef) return { ok: false };
    const res = await this.post('/pg/v4/payment/verify.json', { merchant_id: this.opts.merchantId, authority, amount: payment.amountMinor });
    const code = res?.data?.code;
    // 100: verified now; 101: already verified earlier (a reload of the callback page).
    if (code === 100 || code === 101) return { ok: true, cardMask: res.data.card_pan ?? undefined, trace: res.data.ref_id != null ? String(res.data.ref_id) : undefined };
    return { ok: false };
  }

  private async post(path: string, body: unknown): Promise<any> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 15_000);
    try {
      const res = await this.fetch(this.host + path, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      });
      // Errors come back as 4xx with a JSON body that has errors.code.
      return await res.json().catch(() => ({ errors: { message: `HTTP ${res.status}` } }));
    } finally {
      clearTimeout(timer);
    }
  }
}

function describe(res: any): string {
  const e = res?.errors;
  if (e && !Array.isArray(e)) return `${e.code ?? ''} ${e.message ?? ''}`.trim();
  return `code ${res?.data?.code ?? '?'}`;
}
