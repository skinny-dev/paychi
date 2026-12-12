import { describe, expect, it } from 'vitest';
import { extractPlans, pricingCandidates } from '../src/pricing/plans.ts';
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
      'https://www.spotify.com/': '<a href="/premium">Premium</a><h1>Music for everyone</h1>',
      'https://www.spotify.com/premium': SPOTIFY_LIKE,
    }));
    const r = await d.plansFromUrl('https://www.spotify.com/');
    expect(r?.pageUrl).toBe('https://www.spotify.com/premium');
    expect(r?.plans).toHaveLength(4);
  });

  it('turns an operator-confirmed plan into an instant price for the next customer', async () => {
    const pageFetch = site({ 'https://www.spotify.com/premium': SPOTIFY_LIKE });
    const { paychi, customer, operator } = await setup({}, { pageFetch });
    await paychi.rates.set('USD', 'IRR', 1_000_000, 't');

    const first = await paychi.pricing.plansFor('https://www.spotify.com/premium');
    expect(first.verified).toEqual([]);
    const duo = first.drafted.find(p => p.name.startsWith('Duo'))!;

    // First customer: estimate only; operator confirms.
    const o1 = await paychi.orders.createCustom(customer.id, { details: 'https://www.spotify.com/premium', planName: duo.name, itemAmountMinor: duo.amountMinor, itemCurrency: duo.currency });
    expect(o1).toMatchObject({ status: 'submitted', planName: 'Duo · monthly', title: 'spotify.com · Duo · monthly' });
    await paychi.orders.setQuote(o1.ref, operator.id, { itemAmountMinor: duo.amountMinor, itemCurrency: 'USD' });

    // Not on the customer list yet (nothing paid), but the plan is now verified.
    expect(await paychi.catalog.storefront()).toEqual([]);
    const second = await paychi.pricing.plansFor('https://www.spotify.com/premium');
    expect(second.verified.map(p => p.name)).toEqual(['Duo · monthly']);
    expect(second.drafted.map(p => p.name)).not.toContain('Duo · monthly');

    // Next customer picking it is quoted immediately, even in manual mode.
    const o2 = await paychi.orders.createCustom(customer.id, { details: 'https://spotify.com/premium', planName: 'Duo · monthly', itemAmountMinor: 1699, itemCurrency: 'USD' });
    expect(o2).toMatchObject({ status: 'quoted', feeMinor: 238, totalMinor: 1937 });

    // A different price for the same plan name is not trusted.
    const o3 = await paychi.orders.createCustom(customer.id, { details: 'https://spotify.com/premium', planName: 'Duo · monthly', itemAmountMinor: 999, itemCurrency: 'USD' });
    expect(o3.status).toBe('submitted');
  });

  it('lets operators approve all plans of a site at once', async () => {
    const { paychi, operator, customer } = await setup({}, { pageFetch: site({ 'https://www.spotify.com/premium': SPOTIFY_LIKE }) });
    const { drafted } = await paychi.pricing.plansFor('https://www.spotify.com/premium');
    await expect(paychi.pricing.approvePlans('spotify.com', customer.id, drafted)).rejects.toMatchObject({ code: 'forbidden' });
    await paychi.pricing.approvePlans('spotify.com', operator.id, drafted);
    expect((await paychi.pricing.plansFor('https://open.spotify.com/x')).verified).toHaveLength(4);
  });
});
