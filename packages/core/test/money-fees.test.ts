import { describe, expect, it } from 'vitest';
import { parseAmount, formatMoney, convertMinor, roundUp } from '../src/money.ts';
import { computeFee, quoteMethods } from '../src/fees.ts';
import { configSchema, defaultConfig } from '../src/config.ts';
import { SecretBox } from '../src/crypto.ts';
import { extractUrls, hostOf, rootDomain } from '../src/links.ts';

const rates = (m: Record<string, number>) => (a: string, b: string) => (a === b ? 1 : m[`${a}/${b}`]);

describe('money', () => {
  it('parses Latin and Persian digits', () => {
    expect(parseAmount('20', 'USD')).toBe(2000);
    expect(parseAmount('19.99', 'USD')).toBe(1999);
    expect(parseAmount('۲۰٫۵', 'USD')).toBe(2050);
    expect(parseAmount('1,500,000', 'IRR')).toBe(1_500_000);
    expect(parseAmount('1.5', 'IRR')).toBeNull();
    expect(parseAmount('abc', 'USD')).toBeNull();
    expect(parseAmount('0', 'USD')).toBeNull();
  });
  it('converts and rounds up', () => {
    expect(convertMinor(2000, 'USD', 'IRR', 1_000_000)).toBe(20_000_000);
    expect(roundUp(20_003_000, 10_000)).toBe(20_010_000);
    expect(formatMoney(2000, 'USD')).toBe('20.00 USD');
  });
});

describe('fees', () => {
  const config = configSchema.parse({
    ...defaultConfig,
    paymentMethods: defaultConfig.paymentMethods.map(m => ({ ...m, enabled: true })),
    gateway: { offerWithoutCards: true },
    fees: {
      default: { tiers: [{ upTo: 50, percent: 10, fixed: 2 }, { percent: 5, fixed: 0 }], min: 3 },
      byCategory: { 'gift-cards': { tiers: [{ percent: 3 }], min: 0 } },
    },
  });
  it('picks the tier by value in base currency', () => {
    expect(computeFee(config, 2000, 'USD', rates({}))).toMatchObject({ feeMinor: 400, totalMinor: 2400 });
    expect(computeFee(config, 10000, 'USD', rates({}))).toMatchObject({ feeMinor: 500, totalMinor: 10500 });
  });
  it('applies the minimum', () => {
    expect(computeFee(config, 500, 'USD', rates({}))?.feeMinor).toBe(300);
  });
  it('uses category rules', () => {
    expect(computeFee(config, 10000, 'USD', rates({}), 'gift-cards')?.feeMinor).toBe(300);
  });
  it('converts fixed fees for other item currencies and needs a rate', () => {
    expect(computeFee(config, 2000, 'EUR', rates({}))).toBeNull();
    expect(computeFee(config, 2000, 'EUR', rates({ 'EUR/USD': 1, 'USD/EUR': 1 }))?.feeMinor).toBe(400);
  });
  it('charges the standard 14% by default, split into its parts', () => {
    const r = computeFee(defaultConfig, 10000, 'USD', rates({}))!;
    expect(r.feeMinor).toBe(1400);
    expect(r.breakdown).toEqual([{ id: 'service', minor: 1000 }, { id: 'exchange', minor: 200 }, { id: 'bank', minor: 200 }]);
  });
  it('offers only the Paychi Gateway by default', () => {
    expect(defaultConfig.paymentMethods.filter(m => m.enabled).map(m => m.id)).toEqual(['card_irr']);
  });
  it('prices each payment method', () => {
    const q = quoteMethods(config, 2400, 'USD', rates({ 'USD/IRR': 1_000_000 }));
    const irr = q.find(m => m.method.id === 'card_irr')!;
    expect(irr.available).toBe(true);
    expect(irr.payAmountMinor).toBe(24_000_000);
    const usdt = q.find(m => m.method.id === 'usdt_trc20')!;
    expect(usdt).toMatchObject({ available: false, reason: 'rate_missing' });
  });
});

describe('SecretBox', () => {
  it('round-trips and binds to the order ref', () => {
    const box = new SecretBox(SecretBox.generateKey());
    const enc = box.encrypt('user: a@b.c / pass: hunter2', 'PC-ABC123');
    expect(enc).not.toContain('hunter2');
    expect(box.decrypt(enc, 'PC-ABC123')).toBe('user: a@b.c / pass: hunter2');
    expect(() => box.decrypt(enc, 'PC-OTHER1')).toThrow();
  });
});

describe('links', () => {
  it('extracts hosts', () => {
    expect(extractUrls('pay this https://www.chatgpt.com/#pricing please')).toEqual(['https://www.chatgpt.com/#pricing']);
    expect(hostOf('https://www.Spotify.com/ir/premium')).toBe('spotify.com');
    expect(rootDomain('pay.openai.com')).toBe('openai.com');
    expect(rootDomain('shop.example.co.uk')).toBe('example.co.uk');
  });
});

describe('loadConfig', () => {
  it('uses defaults when the file is missing and refuses a file it cannot read', async () => {
    const { mkdtempSync, writeFileSync, chmodSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { loadConfig, defaultConfig } = await import('../src/config.ts');
    const dir = mkdtempSync(join(tmpdir(), 'cfg-'));
    expect(loadConfig(join(dir, 'nope.json'))).toEqual(defaultConfig);
    const file = join(dir, 'paychi.json');
    writeFileSync(file, JSON.stringify(defaultConfig));
    expect(loadConfig(file).paymentMethods.length).toBe(defaultConfig.paymentMethods.length);
    // chmod can't make a file unreadable on Windows, or for root.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      chmodSync(file, 0o000);
      expect(() => loadConfig(file)).toThrow(/can't be read/);
    }
  });
});
