import { describe, expect, it } from 'vitest';
import { extractUrls } from '../src/links.ts';
import { extractFromSource, extractPlans, normalizePlanName, pricingCandidates } from '../src/pricing/plans.ts';
import { isInvoiceLink, planSourceFor } from '../src/pricing/sources.ts';
import { PriceDetector } from '../src/pricing/detector.ts';
import { setup } from './helpers.ts';

const SPOTIFY_LIKE = `
<html><body>
<h1>Premium plans</h1>
<div><h3>Individual</h3><p>$11.99 / month</p><ul><li>1 account</li></ul></div>
<div><h3>Duo</h3><p>$16.99 per month</p></div>
<div><h3>Family</h3><p>Up to 6 accounts</p><p>$19.99/mo</p></div>
<div><h3>Student</h3><p>$5.99 / month</p></div>
<h2>Questions</h2><p>Cancel anytime.</p>
</body></html>`;

describe('extractPlans', () => {
  it('pairs plan headings with their prices and billing period', () => {
    expect(extractPlans(SPOTIFY_LIKE).map(p => `${p.name}=${p.amountMinor}${p.currency}`)).toEqual([
      'Individual · monthly=1199USD', 'Duo · monthly=1699USD', 'Family · monthly=1999USD', 'Student · monthly=599USD',
    ]);
  });
  it('ignores FAQ answers, add-ons and lone prices', () => {
    const html = `<h2>Plus</h2><p>$20 / month</p><h2>Pro</h2><p>$200 / month</p>
      <h3>API credits</h3><p>$5 / month</p><h3>Extra storage</h3><p>$2 per GB/month</p>
      <h2>Frequently asked questions</h2><h3>Can I switch plans?</h3><p>Yes, Pro is $100 off a year.</p>`;
    expect(extractPlans(html).map(p => p.name)).toEqual(['Plus · monthly', 'Pro · monthly']);
    expect(extractPlans('<h2>Watch anywhere</h2><p>Plans from €4.99 a month</p>')).toEqual([]);
  });
  it('reads multiple schema.org offers', () => {
    const html = `<script type="application/ld+json">{"@type":"Product","name":"Pro","offers":[
      {"@type":"Offer","name":"Pro monthly","price":"20","priceCurrency":"USD"},
      {"@type":"Offer","name":"Pro yearly","price":"200","priceCurrency":"USD"}]}</script>`;
    expect(extractPlans(html).map(p => p.name)).toEqual(['Pro monthly', 'Pro yearly']);
  });
  it('finds pricing pages on the same site only', () => {
    const html = `<a href="/en/pricing">Pricing</a><a href="https://evil.com/plans">Plans</a><a href="https://help.example.com/upgrade">Upgrade</a><a href="/blog">Blog</a>`;
    expect(pricingCandidates(html, 'https://www.example.com/')).toEqual([
      'https://www.example.com/en/pricing', 'https://help.example.com/upgrade',
      'https://www.example.com/pricing', 'https://www.example.com/plans', 'https://www.example.com/premium', 'https://www.example.com/subscribe',
    ]);
  });
});

describe('plan lookup and approval', () => {
  const site = (pages: Record<string, string>) => async (url: string) => pages[url] ? { html: pages[url]!, contentType: 'text/html' } : null;

  it('follows the link to the pricing page', async () => {
    const d = new PriceDetector(null, site({
      'https://www.tunes.example/': '<a href="/premium">Premium</a><h1>Music for everyone</h1>',
      'https://www.tunes.example/premium': SPOTIFY_LIKE,
    }));
    const r = await d.plansFromUrl('https://www.tunes.example/');
    expect(r?.pageUrl).toBe('https://www.tunes.example/premium');
    expect(r?.plans).toHaveLength(4);
  });

  it('turns an operator-confirmed plan into an instant price for the next customer', async () => {
    const pageFetch = site({ 'https://www.tunes.example/premium': SPOTIFY_LIKE });
    const { paychi, customer, operator } = await setup({}, { pageFetch });
    await paychi.rates.set('USD', 'IRR', 1_000_000, 't');

    const first = await paychi.pricing.plansFor('https://www.tunes.example/premium');
    expect(first.verified).toEqual([]);
    const duo = first.drafted.find(p => p.name.startsWith('Duo'))!;

    // First customer: estimate only; operator confirms.
    const o1 = await paychi.orders.createCustom(customer.id, { details: 'https://www.tunes.example/premium', planName: duo.name, itemAmountMinor: duo.amountMinor, itemCurrency: duo.currency });
    expect(o1).toMatchObject({ status: 'submitted', planName: 'Duo · monthly', title: 'tunes.example · Duo · monthly' });
    await paychi.orders.setQuote(o1.ref, operator.id, { itemAmountMinor: duo.amountMinor, itemCurrency: 'USD' });

    // Not on the customer list yet (nothing paid), but the plan is now verified.
    expect(await paychi.catalog.storefront()).toEqual([]);
    const second = await paychi.pricing.plansFor('https://www.tunes.example/premium');
    expect(second.verified.map(p => p.name)).toEqual(['Duo · monthly']);
    expect(second.drafted.map(p => p.name)).not.toContain('Duo · monthly');

    // Next customer picking it is quoted immediately, even in manual mode.
    const o2 = await paychi.orders.createCustom(customer.id, { details: 'https://tunes.example/premium', planName: 'Duo · monthly', itemAmountMinor: 1699, itemCurrency: 'USD' });
    expect(o2).toMatchObject({ status: 'quoted', feeMinor: 238, totalMinor: 1937 });

    // A different price for the same plan name is not trusted.
    const o3 = await paychi.orders.createCustom(customer.id, { details: 'https://tunes.example/premium', planName: 'Duo · monthly', itemAmountMinor: 999, itemCurrency: 'USD' });
    expect(o3.status).toBe('submitted');
  });

  it('lets operators approve all plans of a site at once', async () => {
    const { paychi, operator, customer } = await setup({}, { pageFetch: site({ 'https://www.tunes.example/premium': SPOTIFY_LIKE }) });
    const { drafted } = await paychi.pricing.plansFor('https://www.tunes.example/premium');
    await expect(paychi.pricing.approvePlans('tunes.example', customer.id, drafted)).rejects.toMatchObject({ code: 'forbidden' });
    await paychi.pricing.approvePlans('tunes.example', operator.id, drafted);
    expect((await paychi.pricing.plansFor('https://open.tunes.example/x')).verified).toHaveLength(4);
  });
});

const show = (plans: { name: string; amountMinor: number; currency: string }[]) => plans.map(p => `${p.name}=${p.amountMinor}${p.currency}`);

describe('regular prices only', () => {
  it('keeps free trials and first-month offers apart from the price, and adds yearly plans', () => {
    const plans = extractPlans(`
      <h3>Individual</h3><p>$0 for 3 months</p><p>$12.99 / month after</p>
      <h3>Starter</h3>Billed monthly $1 first month <p>Then $6 per month</p> Billed yearly, $60 a year
      <h3>Scale</h3>Billed monthly $299 /mo Billed yearly, $2,990 a year
      <h3>Family</h3><p>3 months free for new subscribers, then $19.99/month.</p>`);
    expect(show(plans)).toEqual([
      'Individual · monthly=1299USD', 'Starter · monthly=600USD', 'Starter · yearly=6000USD',
      'Scale · monthly=29900USD', 'Scale · yearly=299000USD', 'Family · monthly=1999USD']);
    expect(plans.map(p => p.offer ?? null)).toEqual([
      { amountMinor: 0, currency: 'USD', length: '3 months' }, { amountMinor: 100, currency: 'USD', length: 'first month' }, null,
      null, null, { amountMinor: 0, currency: 'USD', length: '3 months' }]);
  });
  it('reads percentage deals and crossed-out prices', () => {
    const plans = extractPlans(`
      <h3>Solo</h3><p>$20 / month</p><p>50% off for 3 months</p>
      <h3>Duo</h3><p><del>$30 / month</del> $24 / month</p>
      <h3>Family</h3><span class="price line-through">$40</span><span>$35 /mo</span>
      <h3>Team</h3><p>$50 / month</p><p>Save 20% with yearly billing</p>`);
    expect(show(plans)).toEqual(['Solo · monthly=2000USD', 'Duo · monthly=2400USD', 'Family · monthly=3500USD', 'Team · monthly=5000USD']);
    expect(plans.map(p => p.offer ?? p.wasMinor ?? null)).toEqual([{ amountMinor: 1000, currency: 'USD', length: '3 months' }, 3000, 4000, null]);
  });
  it('does not mistake credits or savings for a yearly price', () => {
    expect(show(extractPlans('<h3>Max</h3>$100 per month, with $900 a year in credits<h3>Pro</h3>$20 /month, save $40 a year')))
      .toEqual(['Max · monthly=10000USD', 'Pro · monthly=2000USD']);
  });
  it('does not pass off a yearly commitment as a monthly price', () => {
    expect(show(extractPlans(`
      <h3>Pro</h3><p>$17</p><p>Per month with annual subscription discount ($200 billed up front). $20 if billed monthly.</p>
      <h3>Team</h3><p>$20</p>Per seat / month if billed annually. $25 if billed monthly.
      <h3>Org</h3><p>$55 /mo billed annually</p>`)))
      .toEqual(['Pro · monthly=2000USD', 'Pro · yearly=20000USD', 'Team · monthly per seat=2500USD']);
  });
  it('drops a plan name that appears at two prices', () => {
    expect(show(extractPlans('<h3>Seat</h3>$16 /mo<h3>Seat</h3>$55 /mo<h3>Solo</h3>$5 /mo<h3>Duo</h3>$9 /mo')))
      .toEqual(['Solo · monthly=500USD', 'Duo · monthly=900USD']);
  });
});

describe('comparison tables', () => {
  it('reads plans from the column heads', () => {
    const html = `<h2>Find the right plan</h2><table><thead><tr><th>Features</th><th><div>Free</div><div>$0/mo</div></th>
      <th><div>Google AI<br>Plus</div><div>$4.99/mo</div></th><th><div>Google AI<br>Pro</div><div>$19.99/mo</div></th>
      <th><div>Google AI<br>Ultra 20x</div><div>$199.99/mo</div></th></tr></thead>
      <tbody><tr><th>Cloud credits</th><td>$10 monthly credits</td></tr></tbody></table>`;
    expect(show(extractPlans(html))).toEqual(['Google AI Plus · monthly=499USD', 'Google AI Pro · monthly=1999USD', 'Google AI Ultra 20x · monthly=19999USD']);
  });
});

describe('known price pages', () => {
  const HELP = `<h3>Pricing (Euro)</h3><li><p><b>Standard</b>: 15.99€ / month</p></li>
    <h3>Pricing (US Dollar)</h3><ul><li><p><b>Standard with ads</b>: $8.99 / month</p></li>
    <li><p><b>Standard</b>: $19.99 / month</p><ul><li><p>Add 1 extra member for $7.99 / month with ads</p></li></ul></li>
    <li><p><b>Premium</b>: $26.99 / month</p></li></ul>`;
  const iap = (...items: string[]) => `<dt>In-App Purchases</dt><dd><ul>${items.map(i => `<li><span>${i.split('|')[0]}</span> <span>${i.split('|')[1]}</span></li>`).join('')}</ul></dd><li>Other $5.00</li>`;

  it('covers every domain of a site but not its API console', () => {
    expect(planSourceFor('help.openai.com')?.domains[0]).toBe('chatgpt.com');
    expect(planSourceFor('platform.openai.com')).toBeNull();
    expect(planSourceFor('notnetflix.com')).toBeNull();
  });
  it('reads US plans from a help page list, without extra members', () => {
    expect(show(extractFromSource(HELP, planSourceFor('netflix.com')!)))
      .toEqual(['Standard with ads · monthly=899USD', 'Standard · monthly=1999USD', 'Premium · monthly=2699USD']);
    expect(extractFromSource('<li>Standard: $19.99 / month</li>', planSourceFor('netflix.com')!)).toEqual([]);
  });
  it('reads App Store plans, without credits', () => {
    expect(show(extractFromSource(iap('ChatGPT Plus|$19.99', 'ChatGPT Go|$8.00', '100 Credits|$4.00', 'ChatGPT Plus|$200.00'), planSourceFor('chatgpt.com')!)))
      .toEqual(['ChatGPT Plus · monthly=1999USD', 'ChatGPT Plus · yearly=20000USD', 'ChatGPT Go · monthly=800USD']);
    expect(show(extractFromSource(iap('Canva Pro - Monthly|$14.99', 'Canva Pro - Monthly|$18.00', 'Canva Credit|$1.99', 'Canva Pro - Yearly|$119.99'), planSourceFor('canva.com')!)))
      .toEqual(['Canva Pro · monthly=1499USD', 'Canva Pro · yearly=11999USD']);
  });
  it('leaves out an App Store plan whose period is unclear', () => {
    expect(extractFromSource(iap('ChatGPT Plus|$10.00', 'ChatGPT Plus|$20.00', 'ChatGPT Plus|$90.00'), planSourceFor('chatgpt.com')!)).toEqual([]);
  });
  it('reads the known page whatever link was sent, and shows nothing when it fails', async () => {
    const asked: string[] = [];
    const d = new PriceDetector(null, async url => { asked.push(url); return url.includes('help.netflix.com') ? { html: HELP, contentType: 'text/html' } : null; });
    expect((await d.plansFromUrl('https://www.netflix.com/title/123'))?.plans).toHaveLength(3);
    expect((await d.plansFromUrl('https://netflix.com'))?.plans).toHaveLength(3);
    expect(asked).toEqual(['https://help.netflix.com/en/node/24926/us']); // second one came from the cache
    expect(await d.plansFromUrl('https://www.canva.com/pricing/')).toBeNull();
  });
  it('ignores prices after a redirect to another site', async () => {
    const d = new PriceDetector(null, async () => ({ html: SPOTIFY_LIKE, contentType: 'text/html', url: 'https://other.example/pricing' }));
    expect(await d.plansFromUrl('https://tool.dev/pricing')).toBeNull();
  });
  it('does not list plans for an invoice or checkout link', async () => {
    for (const u of ['https://pay.openai.com/c/1', 'https://invoice.stripe.com/i/x', 'https://www.netflix.com/checkout?id=1']) expect(isInvoiceLink(u)).toBe(true);
    expect(isInvoiceLink('https://www.paypal.com/pricing')).toBe(false);
    const d = new PriceDetector(null, async () => ({ html: SPOTIFY_LIKE, contentType: 'text/html' }));
    expect(await d.plansFromUrl('https://pay.openai.com/c/1')).toBeNull();
  });
  it('writes plan names one way', () => {
    expect(['Duo monthly', 'Canva Pro - Yearly', 'Telegram Premium (1 Year)', 'Pro Monthly Subscription', 'Duo · monthly', 'Gift 50'].map(n => normalizePlanName(n)))
      .toEqual(['Duo · monthly', 'Canva Pro · yearly', 'Telegram Premium · yearly', 'Pro · monthly', 'Duo · monthly', 'Gift 50']);
  });
});

describe('links in messages', () => {
  it('accepts domains typed without https://', () => {
    expect(extractUrls('spotify.com')).toEqual(['https://spotify.com']);
    expect(extractUrls('اشتراک www.Netflix.com، لطفا')).toEqual(['https://www.Netflix.com']);
    expect(extractUrls('plus plan at chatgpt.com/pricing?x=1. thanks')).toEqual(['https://chatgpt.com/pricing?x=1']);
    expect(extractUrls('https://a.example/x and https://a.example/x')).toEqual(['https://a.example/x']);
  });
  it('leaves emails, file names and numbers alone', () => {
    expect(extractUrls('john.me@gmail.com invoice.pdf v2.0 19.99 node.js ok.thanks')).toEqual([]);
  });
});

describe('Google AI plans', () => {
  it('reads Gemini / AI Studio links from the Google US subscriptions page, AI plans only', async () => {
    const { planSourceFor } = await import('../src/pricing/sources.ts');
    const { extractFromSource } = await import('../src/pricing/plans.ts');
    const src = planSourceFor('aistudio.google.com')!;
    expect(src.url).toContain('gemini.google/us/');
    const html = '<h3>Basic</h3><p>$1.99 / month</p><h3>Premium</h3><p>$9.99 / month</p><h3>Google AI Pro</h3><p>$19.99 / month</p><h3>Google AI Ultra</h3><p>$249.99 / month</p>';
    expect(extractFromSource(html, src).map(p => p.name)).toEqual(['Google AI Pro · monthly', 'Google AI Ultra · monthly']);
  });
});

describe('understanding written requests', () => {
  it('finds the service and plan in Persian and English messages, without AI', async () => {
    const { matchRequest, planScore } = await import('../src/pricing/intent.ts');
    expect(matchRequest('اشتراک کلاد مکس میخواستم')).toMatchObject({ url: 'https://claude.ai', planWords: ['max'] });
    expect(matchRequest('سلام، اسپاتیفای فمیلی سالانه دارید؟')).toMatchObject({ url: 'https://spotify.com', planWords: ['family', 'yearly'] });
    expect(matchRequest('need ChatGPT Plus')).toMatchObject({ url: 'https://chatgpt.com', planWords: ['plus'] });
    expect(matchRequest('تلگرام پریمیوم میخوام')?.url).toBe('https://telegram.org');
    expect(matchRequest('اشتراک کلاد میخواستیم')?.planWords).toEqual([]); // «تیم» inside a verb is not Team
    expect(matchRequest('پرونده اسپاتیفای من')?.planWords).toEqual([]);
    expect(matchRequest('کلاد تیم یا کلاد پرو')?.planWords).toEqual(['pro', 'team']);
    expect(matchRequest('استیم رو شارژ کن')?.url).toBe('https://store.steampowered.com');
    expect(matchRequest('ما میخواستیم بپرسیم')).toBeNull(); // «استیم» inside a verb is not Steam
    expect(matchRequest('گیم پس اولتیمیت ایکس باکس')?.url).toBe('https://xbox.com');
    expect(matchRequest('پلی استیشن پلاس میخوام')?.url).toBe('https://playstation.com');
    expect(matchRequest('ساندکلاد پرو')?.url).toBe('https://soundcloud.com');
    expect(matchRequest('higgsfield ultimate')?.url).toBe('https://higgsfield.ai');
    expect(matchRequest('سلام وقت بخیر')).toBeNull();
    expect(matchRequest('google account help')).toBeNull(); // "go" inside "google" is not a plan or service
    expect(matchRequest('claude or chatgpt?')).toBeNull(); // two services: let a person ask
    expect(planScore('Max · monthly', ['max'])).toBeGreaterThan(planScore('Pro · monthly', ['max']));
  });

  it('tells an account top-up from a plan, without AI', async () => {
    const { isTopUp } = await import('../src/pricing/intent.ts');
    for (const yes of ['میخوام حساب aeza.net م رو شارژ کنی واسه خرید سرور', '۵۰ دلار شارژ استیم', 'افزایش موجودی حسابم', 'top up my balance', 'need 20$ openai credits', 'recharge my account', 'add funds to hetzner'])
      expect(isTopUp(yes), yes).toBe(true);
    for (const no of ['اشتراک کلاد مکس میخواستم', 'need ChatGPT Plus', 'https://spotify.com/premium', 'پرداخت با کارت اعتباری', 'pay with my credit card'])
      expect(isTopUp(no), no).toBe(false);
  });

  it('asks AI only when the names list finds nothing', async () => {
    const calls: string[] = [];
    const { paychi } = await setup({}, {
      aiRequestReader: { intent: async (text: string) => { calls.push(text); return { url: 'https://example-ai.com', planWords: ['pro'] }; } },
    });
    expect((await paychi.pricing.understand('کلاد پرو'))?.source).toBe('names');
    expect(await paychi.pricing.understand('اون هوش مصنوعی عکس‌ساز')).toMatchObject({ url: 'https://example-ai.com', source: 'ai' });
    expect(calls).toEqual(['اون هوش مصنوعی عکس‌ساز']);
  });
});

describe('interactive request box (clarify)', () => {
  it('answers from the names list, then AI, then a plain question', async () => {
    const seen: unknown[] = [];
    const { paychi } = await setup({}, {
      aiRequestReader: {
        intent: async () => null,
        clarify: async (text: string, history: unknown[]) => {
          seen.push({ text, history });
          return text.includes('عکس')
            ? { reply: 'منظورتان Midjourney است؟', options: ['Midjourney', 'چیز دیگر'], url: null, planWords: [] }
            : { reply: 'باشه، پلن‌های Midjourney را نشان می‌دهم.', options: [], url: 'https://midjourney.com', planWords: ['pro'] };
        },
      },
    });
    const byName = await paychi.pricing.clarify('اشتراک کلاد مکس میخواستم');
    expect(byName.intent).toMatchObject({ url: 'https://claude.ai', planWords: ['max'], source: 'names' });
    const ask = await paychi.pricing.clarify('اون هوش مصنوعی عکس‌ساز');
    expect(ask).toMatchObject({ reply: 'منظورتان Midjourney است؟', options: ['Midjourney', 'چیز دیگر'] });
    expect(ask.intent).toBeUndefined();
    const done = await paychi.pricing.clarify('همون، پرو', [{ role: 'customer', text: 'اون هوش مصنوعی عکس‌ساز' }, { role: 'assistant', text: ask.reply }]);
    expect(done.intent).toMatchObject({ url: 'https://midjourney.com', source: 'ai' });
    expect(seen).toHaveLength(2);

    const plain = await (await setup()).paychi.pricing.clarify('something odd', [], 'en');
    expect(plain).toMatchObject({ reply: expect.stringContaining('Which service'), options: expect.arrayContaining(['Something else']) });
  });
});
