import { describe, expect, it } from 'vitest';
import { extractFromHtml, fromText } from '../src/pricing/extract.ts';
import { PriceDetector, isFetchableUrl } from '../src/pricing/detector.ts';
import type { AiPriceReader } from '../src/pricing/ai.ts';
import { setup } from './helpers.ts';

describe('extractFromHtml', () => {
  it('reads schema.org JSON-LD offers', () => {
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Course",
      "offers":{"@type":"Offer","price":"19.99","priceCurrency":"USD"}}</script>`;
    expect(extractFromHtml(html)).toMatchObject({ amountMinor: 1999, currency: 'USD', source: 'jsonld', confidence: 'high' });
  });
  it('reads @graph arrays', () => {
    const html = `<script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":"Offer","price":49,"priceCurrency":"eur"}]}</script>`;
    expect(extractFromHtml(html)).toMatchObject({ amountMinor: 4900, currency: 'EUR' });
  });
  it('reads product meta tags', () => {
    const html = `<meta property="product:price:amount" content="1.299,00"><meta property="product:price:currency" content="TRY">`;
    expect(extractFromHtml(html)).toMatchObject({ amountMinor: 129900, currency: 'TRY', source: 'meta' });
  });
  it('reads microdata', () => {
    const html = `<span itemprop="price" content="7.50">$7.50</span><meta itemprop="priceCurrency" content="USD">`;
    expect(extractFromHtml(html)).toMatchObject({ amountMinor: 750, source: 'microdata' });
  });
  it('falls back to text patterns', () => {
    expect(fromText('Pro plan $20.00 / month. Billed today: $20.00')).toMatchObject({ amountMinor: 2000, currency: 'USD', confidence: 'medium' });
    expect(fromText('Basic $10, Pro $20, Team $30 per seat')).toMatchObject({ confidence: 'low' });
    expect(fromText('Total 25 EUR')).toMatchObject({ amountMinor: 2500, currency: 'EUR' });
    expect(fromText('no prices here')).toBeNull();
  });
  it('ignores garbage', () => {
    expect(extractFromHtml('<script type="application/ld+json">{broken</script><p>hello</p>')).toBeNull();
  });
});

describe('PriceDetector', () => {
  const page = (html: string) => async () => ({ html, contentType: 'text/html' });
  const ai = (result: any): AiPriceReader & { calls: string[] } => {
    const calls: string[] = [];
    return {
      calls,
      fromPage: async url => { calls.push('page:' + url); return result; },
      fromFile: async (_b, mime) => { calls.push('file:' + mime); return result; },
    };
  };

  it('uses structured data without calling AI', async () => {
    const reader = ai(null);
    const d = new PriceDetector(reader, page('<meta property="og:price:amount" content="10"><meta property="og:price:currency" content="USD">'));
    expect(await d.fromUrl('https://shop.example/x')).toMatchObject({ amountMinor: 1000 });
    expect(reader.calls).toEqual([]);
  });

  it('asks AI when the page has no clear price', async () => {
    const reader = ai({ amountMinor: 2000, currency: 'USD', source: 'ai-page', confidence: 'medium', note: 'Plus plan' });
    const d = new PriceDetector(reader, page('<p>Plans: Free, Plus $20/mo, Pro $200/mo. Choose the plan that suits you best.</p>'));
    expect(await d.fromUrl('https://chatgpt.com/pricing')).toMatchObject({ amountMinor: 2000, source: 'ai-page' });
    expect(reader.calls).toEqual(['page:https://chatgpt.com/pricing']);
  });

  it('skips AI when asked (hourly re-checks)', async () => {
    const reader = ai({ amountMinor: 2000, currency: 'USD', source: 'ai-page', confidence: 'medium' });
    const d = new PriceDetector(reader, page('<p>Plans: Plus $20/mo, Pro $200/mo. Choose the plan that suits you best.</p>'));
    await d.fromUrl('https://x.com', { allowAi: false });
    expect(reader.calls).toEqual([]);
  });

  it('refuses internal addresses', () => {
    expect(isFetchableUrl('http://127.0.0.1/admin')).toBe(false);
    expect(isFetchableUrl('http://localhost:5432')).toBe(false);
    expect(isFetchableUrl('file:///etc/passwd')).toBe(false);
    expect(isFetchableUrl('https://store.steampowered.com/app/1')).toBe(true);
  });
});

describe('PricingService', () => {
  it('saves a detected price on the order and reads invoice files with AI', async () => {
    let html = '<script type="application/ld+json">{"@type":"Offer","price":"25.00","priceCurrency":"USD"}</script>';
    const reader: AiPriceReader = {
      fromPage: async () => null,
      fromFile: async () => ({ amountMinor: 4200, currency: 'EUR', source: 'ai-file', confidence: 'high', note: 'Invoice #12' }),
    };
    const { paychi, customer, operator } = await setup({}, { aiPriceReader: reader, pageFetch: async () => ({ html, contentType: 'text/html' }) });

    const linkOrder = await paychi.orders.createCustom(customer.id, { details: 'https://shop.example/item' });
    await paychi.pricing.detectForOrder(linkOrder.ref);
    expect((await paychi.orders.get(linkOrder.ref)).detected).toMatchObject({ amountMinor: 2500, currency: 'USD', source: 'jsonld' });

    const fileOrder = await paychi.orders.createCustom(customer.id, { details: 'invoice attached', files: [{ platform: 'telegram', fileRef: 'photo:abc' }] });
    await paychi.pricing.detectForOrder(fileOrder.ref, async () => ({ bytes: Buffer.from('x'), mime: 'image/jpeg' }));
    expect((await paychi.orders.get(fileOrder.ref)).detected).toMatchObject({ amountMinor: 4200, currency: 'EUR', note: 'Invoice #12' });

    // Price moves after quoting: reported once.
    await paychi.rates.set('USD', 'IRR', 1_000_000, 't');
    await paychi.orders.setQuote(linkOrder.ref, operator.id, { itemAmountMinor: 2500, itemCurrency: 'USD' });
    expect(await paychi.pricing.recheckOpenOrders()).toEqual([]);
    html = html.replace('25.00', '29.00');
    const changes = await paychi.pricing.recheckOpenOrders();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ previous: { amountMinor: 2500 }, current: { amountMinor: 2900 } });
    expect(await paychi.pricing.recheckOpenOrders()).toEqual([]);
  });

  it('keeps a per-order conversation', async () => {
    const { paychi, customer, operator } = await setup();
    const o = await paychi.orders.createCustom(customer.id, { details: 'x' });
    await paychi.orders.operatorMessage(o.ref, operator.id, 'Which plan?');
    await paychi.orders.customerMessage(o.ref, customer.id, 'Yearly');
    await expect(paychi.orders.operatorMessage(o.ref, customer.id, 'hack')).rejects.toMatchObject({ code: 'forbidden' });
    expect((await paychi.orders.messages(o.id)).map(m => `${m.sender}:${m.text}`)).toEqual(['operator:Which plan?', 'customer:Yearly']);
  });
});

describe('Persian prices', () => {
  it('reads prices typed with Persian digits and currency names', async () => {
    const { fromText, normalizePersianPrice } = await import('../src/pricing/extract.ts');
    expect(fromText(normalizePersianPrice('۲۰ دلار، پلن پرو سالانه'))).toMatchObject({ amountMinor: 2000, currency: 'USD' });
    expect(fromText(normalizePersianPrice('شارژ ۱۹٫۹۹ یورو'))).toMatchObject({ amountMinor: 1999, currency: 'EUR' });
    expect(fromText(normalizePersianPrice('50 دلار کردیت'))).toMatchObject({ amountMinor: 5000, currency: 'USD' });
  });
});

describe('guessRequest', () => {
  it('knows a name being typed or misspelt', async () => {
    const { guessRequest } = await import('../src/pricing/intent.ts');
    const url = (t: string, extra: { url: string; names: string[] }[] = []) => guessRequest(t, extra)?.url ?? null;
    expect(url('ChatGP')).toBe('https://chatgpt.com');
    expect(url('spoti')).toBe('https://spotify.com');
    expect(url('netflx premium')).toBe('https://netflix.com');
    expect(url('اسپاتیف')).toBe('https://spotify.com');
    expect(url('midjurney')).toBe('https://midjourney.com');
    // Names from the database count too.
    expect(url('aez', [{ url: 'https://aeza.net', names: ['Aeza'] }])).toBe('https://aeza.net');
    expect(guessRequest('ChatGP plus')?.planWords).toEqual(['plus']);
  });
  it('stays quiet when nothing or more than one service fits', async () => {
    const { guessRequest } = await import('../src/pricing/intent.ts');
    expect(guessRequest('hello there')).toBeNull();
    expect(guessRequest('ab')).toBeNull();
    expect(guessRequest('i need to pay an invoice')).toBeNull();
  });
});
