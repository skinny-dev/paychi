// Builds the static site into ./site from the templates below and src/data.mjs.
// Run: node build.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { TEAM } from './src/team.mjs';
import { categories, services, faq, LOGINS, LOGIN_TEXT } from './src/data.mjs';

// Service logos synced from svgl.app by scripts/sync-logos.mjs (npm run logos).
// Anything without a logo falls back to a letter tile.
const LOGOS = existsSync('src/logos.json') ? JSON.parse(readFileSync('src/logos.json', 'utf8')) : {};
const logoImg = (key, base = '') => LOGOS[key] ? `<img src="${base}${LOGOS[key].light}" alt="" loading="lazy" decoding="async">` : '';

// While no backend is connected, the site shows a demo notice and the request
// and tracking pages simulate responses. Set to false once they're wired up.
const DEMO = true;

const AVAILABILITY = 'Availability depends on your location, the service, and applicable requirements.';

/* ---------- icons ---------- */
const icon = {
  link: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3.3-3.3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0L5 13.3A4 4 0 0 0 10.7 19l1-1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  invoice: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l4 4v14H7z M14 3v4h4 M10 12h5 M10 16h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  cart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h2l2 10h10l2-7H7.2 M10 19.5h.01 M17 19.5h.01" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z M9 12l2 2 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  receipt: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14v16l-3-2-2 2-2-2-2 2-2-2-3 2z M9 9h6 M9 13h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  globe: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3 12h18 M12 3c2.5 2.7 3.6 5.7 3.6 9s-1.1 6.3-3.6 9c-2.5-2.7-3.6-5.7-3.6-9S9.5 5.7 12 3z" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M20 20l-4-4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 4L3 11l7 2.5L12.5 21z M10 13.5L21 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5a8.5 8.5 0 0 0-7.4 12.7L3.5 20.5l4.4-1.1A8.5 8.5 0 1 0 12 3.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  mail: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 6h17v12h-17z M4 6.5l8 6.5 8-6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 11h12v9H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  note: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14v16H5z M8.5 9h7 M8.5 13h7 M8.5 17h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  person: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  chevron: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 7.5 10 12l4.5-4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  grid: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  logout: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
  info: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 9v5M10 6.2v.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  arrow: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h11M11 5.5 15.5 10 11 14.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  menu: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
};
const brandMark = '<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#0b57d0"/><path d="M11 23V9h6.2a4.6 4.6 0 0 1 0 9.2H11" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/* ---------- team login ---------- */
// Same normalisation as login.html: digits only, Iranian local formats become 98…
const normPhone = v => {
  let d = String(v).replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 11 && d[0] === '0') d = '98' + d.slice(1);
  if (d.length === 10 && d[0] === '9') d = '98' + d;
  return d;
};
const TEAM_PUBLIC = TEAM.map(m => {
  const d = normPhone(m.phone);
  return { h: createHash('sha256').update(d).digest('hex'), name: m.name, nameFa: m.nameFa, role: m.role, masked: `+${d.slice(0, 2)} ${d.slice(2, 5)} ••• ${d.slice(-4)}` };
});

/* ---------- shared pieces ---------- */
// Public navigation. The dashboard is not listed: signed-in team members
// reach it from their profile menu.
const nav = [
  ['how-it-works.html', 'How it works', 'how'],
  ['faq.html', 'FAQ', 'faq'],
];

function layout({ title, description, active = '', base = '', body, pageClass = '', robots = '' }) {
  const links = nav.map(([href, label, key]) =>
    `<a href="${base}${href}"${key === active ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  const footerServices = services.map(s => `<a href="${base}services/${s.slug}.html">${s.name}</a>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <meta name="description" content="${description}">${robots ? `
  <meta name="robots" content="${robots}">` : ''}
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="${base}assets/styles.css">
</head>
<body class="${pageClass}">
  <a class="skip-link" href="#main">Skip to content</a>
  ${DEMO ? `<div class="demo-bar">Demo site: requests and tracking aren’t connected yet, so nothing you enter is sent.</div>` : ''}
  <header class="site-header">
    <div class="container header-inner">
      <a class="brand" href="${base}index.html" aria-label="Paychi home">${brandMark}<span>Paychi</span></a>
      <nav class="nav" id="site-nav" aria-label="Main">
        <div class="nav-dd">
          <button type="button" class="nav-dd-btn${active === 'services' ? ' is-current' : ''}" aria-expanded="false" aria-controls="nav-services">Services ${icon.chevron}</button>
          <div class="nav-panel" id="nav-services" hidden>
            <div class="nav-panel-grid">
              ${services.map(s => `<a class="nav-svc" href="${base}services/${s.slug}.html">${mono(s, '', base)}<span><b>${s.name}</b><small>${s.tagline}</small></span></a>`).join('\n              ')}
            </div>
            <a class="nav-panel-all" href="${base}services.html">See all services ${icon.arrow}</a>
          </div>
        </div>
        ${links}
        <a class="nav-mobile-only${active === 'requests' ? ' is-current' : ''}" href="${base}requests.html">Your requests<span class="nav-badge" data-req-badge hidden></span></a>
        <a class="nav-mobile-only" href="${base}login.html" data-login-link>Log in</a>
        <a class="btn btn-primary nav-cta-mobile" href="${base}request.html">Submit a request</a>
      </nav>
      <div class="header-actions">
        <a class="nav-login" href="${base}login.html" data-login-link>Log in</a>
        <a class="btn btn-secondary btn-sm nav-req${active === 'requests' ? ' is-current' : ''}" href="${base}requests.html"${active === 'requests' ? ' aria-current="page"' : ''}>${icon.receipt}Requests<span class="nav-badge" data-req-badge hidden></span></a>
        <a class="btn btn-primary btn-sm nav-cta" href="${base}request.html">Submit a request</a>
        <div class="profile" data-profile hidden>
          <button type="button" class="avatar-btn" aria-expanded="false" aria-controls="profile-menu" aria-label="Account menu"><span data-profile-initials></span></button>
          <div class="profile-menu" id="profile-menu" hidden>
            <div class="pm-head"><span class="pm-avatar" data-profile-initials></span><div><b data-profile-name></b><small data-profile-meta></small></div></div>
            <a class="pm-item" href="${base}requests.html">${icon.receipt}Your requests</a>
            <a class="pm-item" href="${base}dashboard.html" data-admin-only hidden>${icon.grid}Dashboard</a>
            <button type="button" class="pm-item" data-logout>${icon.logout}Log out</button>
          </div>
        </div>
        <button class="menu-btn" type="button" aria-controls="site-nav" aria-expanded="false" aria-label="Open menu">${icon.menu}${icon.close}</button>
      </div>
    </div>
  </header>

  <main id="main">
${body}
  </main>

  <footer class="site-footer">
    <div class="container footer-grid">
      <div class="footer-brand">
        <a class="brand" href="${base}index.html" aria-label="Paychi home">${brandMark}<span>Paychi</span></a>
        <p>Tell us what to pay and how to sign in. We review it, quote it, and pay on your behalf.</p>
        <a class="btn btn-primary btn-sm" href="${base}request.html">Submit a request</a>
      </div>
      <nav class="footer-col" aria-label="Services">
        <h2>Services</h2>
        ${footerServices}
      </nav>
      <nav class="footer-col" aria-label="Paychi">
        <h2>Paychi</h2>
        <a href="${base}how-it-works.html">How it works</a>
        <a href="${base}faq.html">FAQ</a>
        <a href="${base}track.html">Track a request</a>
        <a href="${base}request.html">Submit a request</a>
        <a href="${base}requests.html">Your requests</a>
        <a href="${base}login.html" data-team-link>Log in</a>
      </nav>
    </div>
    <div class="container footer-legal">
      <p>${AVAILABILITY} Service names are trademarks of their respective owners. Paychi is not affiliated with or endorsed by them.</p>
      <p>© <span data-year></span> Paychi</p>
    </div>
  </footer>
  <script>window.PAYCHI = { demo: ${DEMO}, base: '${base}', team: ${JSON.stringify(TEAM_PUBLIC)}, services: ${JSON.stringify(services.map(s => ({ slug: s.slug, name: s.name })))} };</script>
  <script src="${base}assets/store.js"></script>
  <script src="${base}assets/app.js"></script>
</body>
</html>
`;
}

const mono = (s, size = '', base = '') => LOGOS[s.slug]
  ? `<span class="mono ${size} has-logo" aria-hidden="true">${logoImg(s.slug, base)}</span>`
  : `<span class="mono ${size}" aria-hidden="true">${s.mono}</span>`;

function serviceCard(s, base = '') {
  const cat = categories.find(c => c.id === s.category);
  return `<a class="card service-card" href="${base}services/${s.slug}.html" data-category="${s.category}">
          <div class="service-card-top">${mono(s, 'mono-lg', base)}<span class="tag">${cat.name}</span></div>
          <h3>${s.name}</h3>
          <p>${s.tagline}</p>
          <span class="card-link">View details ${icon.arrow}</span>
        </a>`;
}

const steps = [
  ['Request', 'Pick a service we’ve paid before and share your login, or send a link. Add a note on what to pay for.'],
  ['Review', 'Our team checks the request and whether we’re able to complete it for your location and the service.'],
  ['Quote', 'We send you a quote for that specific request. Nothing is charged, and you can decline.'],
  ['Payment', 'If you accept, you pay the quoted amount and we complete the payment with the service on your behalf.'],
];
const stepsList = () => `<ol class="steps">
          ${steps.map(([t, d], i) => `<li class="card step"><span class="step-num">${i + 1}</span><h3>${t}</h3><p>${d}</p></li>`).join('\n          ')}
        </ol>`;

const ctaBand = (base = '') => `
    <section class="section">
      <div class="container">
        <div class="cta-band">
          <div>
            <h2>Have something you need paid?</h2>
            <p>Send it to us for review. Submitting a request doesn’t commit you to paying.</p>
          </div>
          <div class="cta-actions">
            <a class="btn btn-primary" href="${base}request.html">Submit a request</a>
            <a class="btn btn-secondary" href="${base}how-it-works.html">How it works</a>
          </div>
        </div>
      </div>
    </section>`;

const faqItem = ([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`;

/* ---------- pages ---------- */
const pages = {};

// Landing page. The hero's primary action is the search box: search a service
// or paste a link. Orbiting tiles and the cards below start common requests.
const TONES = ['#0b57d0', '#146c2e', '#8430ce', '#b3261e', '#006a6a', '#8f4e00', '#3c4043'];
const toneOf = s => TONES[services.indexOf(s) % TONES.length];
const startPass = s => `<a class="pass" style="--tone:${toneOf(s)}" href="request.html#${s.slug}">
            <span class="pass-top">${mono(s)}<span><span class="pass-name">${s.name}</span><small>${categories.find(c => c.id === s.category).name}</small></span></span>
            <span class="pass-bottom"><span>${s.tagline}</span><span class="pass-go">Start ${icon.arrow}</span></span>
          </a>`;

// Tiles that orbit the hero search. slug links them to a service page's
// request form; the rest open the form with "Other" and the name filled in.
// Letter tiles stand in for logos (see README content rules).
const ORBIT = [
  { name: 'Spotify', logo: 'spotify', slug: 'spotify', color: '#15803d', keys: 'music' },
  { name: 'ChatGPT', logo: 'chatgpt', slug: 'chatgpt', color: '#0f766e', keys: 'openai gpt plus pro ai' },
  { name: 'Netflix', logo: 'netflix', color: '#a01010', keys: 'movies tv streaming' },
  { name: 'Claude', logo: 'claude', slug: 'claude', color: '#c2410c', keys: 'anthropic claude code ai' },
  { name: 'PlayStation', logo: 'playstation', slug: 'gift-cards', color: '#1e40af', glyph: 'PS', keys: 'psn playstation plus gift card' },
  { name: 'YouTube Premium', logo: 'youtube', slug: 'google', color: '#b91c1c', glyph: 'Y', keys: 'youtube music google' },
  { name: 'Cursor', logo: 'cursor', slug: 'cursor', color: '#262626', keys: 'code editor ai' },
  { name: 'Steam', logo: 'steam', slug: 'steam', color: '#1b3a5c', keys: 'valve wallet gift card games' },
  { name: 'Apple Music', logo: 'apple-music', slug: 'apple-music', color: '#be123c', glyph: 'A', keys: 'itunes apple' },
  { name: 'Midjourney', logo: 'midjourney', color: '#3730a3', keys: 'ai images' },
  { name: 'Xbox', logo: 'xbox', slug: 'gift-cards', color: '#166534', glyph: 'X', keys: 'game pass microsoft gift card' },
  { name: 'Google One', logo: 'google', slug: 'google', color: '#1d4ed8', glyph: 'G', keys: 'storage drive google play' },
  { name: 'Fortnite', logo: 'epic-games', slug: 'in-game', color: '#6d28d9', glyph: 'V', keys: 'v-bucks in-game epic' },
  { name: 'GitHub Copilot', logo: 'github-copilot', color: '#24292f', glyph: 'GH', keys: 'github code ai' },
  { name: 'Discord Nitro', logo: 'discord', color: '#4f46e5', glyph: 'D', keys: 'discord' },
  { name: 'Canva', logo: 'canva', color: '#0e7490', keys: 'design' },
];
const orbitHref = o => `request.html?item=${encodeURIComponent(o.name)}${o.logo ? '&account=' + o.logo : ''}${o.slug ? '#' + o.slug : ''}`;
const TILT = [-4, 3, -2, 5, -3, 2, 4, -5];
const orbitTile = (o, i, hidden = false) => `<a class="orbit-tile${LOGOS[o.logo] ? ' has-logo' : ''}" data-name="${o.name}" style="--c:${o.color};--tilt:${TILT[i % 8]}deg" href="${orbitHref(o)}"${hidden ? ' tabindex="-1" aria-hidden="true"' : ''}><span class="orbit-glyph" aria-hidden="true">${logoImg(o.logo) || o.glyph || o.name[0]}</span><span class="orbit-name">${o.name}</span></a>`;
// Each row repeats its tiles once so the scroll loops seamlessly; the copy is hidden from assistive tech.
const marquee = (items, offset, rev) => `<div class="marquee${rev ? ' rev' : ''}"><ul class="marquee-track">${[0, 1].map(copy => items.map((o, i) => `<li>${orbitTile(o, i + offset, copy === 1)}</li>`).join('')).join('')}</ul></div>`;

pages['index.html'] = layout({
  title: 'Paychi — Paste a link and we pay it for you',
  description: `Paste a payment link, invoice, or purchase link. Paychi reviews it, sends you a quote, and pays on your behalf once you accept. ${AVAILABILITY}`,
  pageClass: 'page-home',
  body: `
    <section class="orbit-hero" id="orbit-hero">
      <nav aria-label="Popular services" class="orbit">
        <ul class="orbit-ring" style="--n:${ORBIT.length}">
          ${ORBIT.map((o, i) => `<li style="--i:${i};--d:${[0, 18, -10, 26, 4, -16, 14, -4][i % 8]}px"><span class="orbit-spin">${orbitTile(o, i)}</span></li>`).join('\n          ')}
        </ul>
      </nav>
      ${marquee(ORBIT.slice(0, 8), 0, false)}
      <div class="orbit-center">
        <h1>Your subscriptions,<br>paid for you</h1>
        <form class="hero-search" id="hero-search" action="request.html" role="search" novalidate>
          <div class="hero-search-bar">
            ${icon.search}
            <input id="hs-input" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="Search a service or paste a link"
              role="combobox" aria-label="Search a service or paste a link" aria-autocomplete="list" aria-expanded="false" aria-controls="hs-list" aria-describedby="hs-error">
            <button class="btn btn-primary" type="submit" id="hs-btn">Start</button>
          </div>
          <ul class="hero-suggest" id="hs-list" role="listbox" aria-label="Suggestions" hidden></ul>
          <p class="hero-error" id="hs-error" role="alert" hidden>That doesn’t look like a full link. Paste one starting with http:// or https://</p>
        </form>
        <p class="hero-chat">We reply on
          <span role="img" aria-label="Telegram" title="Telegram" style="background:#229ed9">${icon.send}</span>
          <span role="img" aria-label="WhatsApp" title="WhatsApp" style="background:#1fa855">${icon.chat}</span>
          <span role="img" aria-label="Email" title="Email" style="background:#0b57d0">${icon.mail}</span>
        </p>
        <ul class="hero-trust">
          <li>${icon.person}Reviewed by a person</li>
          <li>${icon.receipt}Quote before you pay</li>
          <li>${icon.shield}No charge until you accept</li>
        </ul>
      </div>
      ${marquee(ORBIT.slice(8), 8, true)}
      <div class="hero-foot">
        <p class="note">${icon.info}${AVAILABILITY}</p>
        <p class="hero-also">Also <a href="request.html?type=invoice">Invoices</a><a href="request.html#gift-cards">Gift cards</a><a href="request.html#in-game">In-game items</a><a href="request.html">Any payment link</a></p>
      </div>
    </section>
    <script>window.PAYCHI_POPULAR = ${JSON.stringify(ORBIT.map(o => ({ name: o.name, color: o.color, glyph: o.glyph || o.name[0], logo: LOGOS[o.logo] ? LOGOS[o.logo].light : '', href: orbitHref(o), keys: o.keys || '' })))};</script>

    <section class="section">
      <div class="container">
        <div class="section-head">
          <p class="eyebrow">Popular requests</p>
          <h2>What people ask us to pay</h2>
          <p class="section-lead">Pick one to start a request. Whether a specific request is possible is confirmed during review.</p>
        </div>
        <div class="pass-grid">
          ${services.map(startPass).join('\n          ')}
        </div>
        <p class="center-link"><a class="btn btn-secondary" href="services.html">See all services</a></p>
      </div>
    </section>

    <section class="section section-alt">
      <div class="container">
        <div class="section-head">
          <p class="eyebrow">How it works</p>
          <h2>Request, review, quote, payment</h2>
          <p class="section-lead">Every request is checked by a person before anything is paid. You decide whether to go ahead after you see the quote.</p>
        </div>
        ${stepsList()}
        <p class="center-link"><a class="text-link" href="how-it-works.html">Read the full process ${icon.arrow}</a></p>
      </div>
    </section>

    <section class="section">
      <div class="container">
        <div class="section-head">
          <p class="eyebrow">What to send</p>
          <h2>A service or a link, and we do the rest</h2>
        </div>
        <div class="grid-3">
          <article class="card feature"><span class="icon-tile">${icon.grid}</span><h3>A service we’ve paid before</h3><p>Pick it from the list and share the login for your account, so we can pay on it.</p></article>
          <article class="card feature"><span class="icon-tile">${icon.link}</span><h3>Or a link</h3><p>Anything else: a payment page, invoice, or checkout link. Once we’ve done it, it joins our services.</p></article>
          <article class="card feature"><span class="icon-tile">${icon.note}</span><h3>A note</h3><p>What to pay for: the plan, amount, region, or anything else that helps.</p></article>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="container narrow">
        <div class="section-head">
          <p class="eyebrow">FAQ</p>
          <h2>Common questions</h2>
        </div>
        <div class="faq">
          ${[faq[2].items[0], faq[2].items[1], faq[0].items[2]].map(faqItem).join('\n          ')}
        </div>
        <p class="center-link"><a class="text-link" href="faq.html">All questions ${icon.arrow}</a></p>
      </div>
    </section>
${ctaBand()}`,
});

pages['services.html'] = layout({
  title: 'Services — Paychi',
  description: 'Subscriptions, gift cards, and in-game purchases people ask Paychi to pay for.',
  active: 'services',
  body: `
    <section class="page-hero">
      <div class="container">
        <p class="eyebrow">Services</p>
        <h1>What people ask us to pay for</h1>
        <p class="lead">These are common examples. Whether we can complete a specific request depends on your location, the service, and applicable requirements, and is confirmed during review.</p>
      </div>
    </section>
    <section class="section section-tight">
      <div class="container">
        <div class="filters" role="group" aria-label="Filter services">
          <button type="button" class="filter is-active" data-filter="all" aria-pressed="true">All</button>
          ${categories.map(c => `<button type="button" class="filter" data-filter="${c.id}" aria-pressed="false">${c.name}</button>`).join('\n          ')}
        </div>
        <div class="service-grid" id="service-grid">
          ${services.map(s => serviceCard(s)).join('\n          ')}
        </div>
        <div class="card not-listed">
          <span class="icon-tile">${icon.link}</span>
          <div>
            <h3>Don’t see what you need?</h3>
            <p>Tell us what it is anyway. We’ll review it and let you know whether we can do it.</p>
          </div>
          <a class="btn btn-primary" href="request.html">Submit a request</a>
        </div>
        <p class="fine">Service names are trademarks of their respective owners. Paychi is not affiliated with or endorsed by these companies.</p>
      </div>
    </section>`,
});

for (const s of services) {
  const cat = categories.find(c => c.id === s.category);
  const related = services.filter(o => o.category === s.category && o.slug !== s.slug).slice(0, 3);
  const others = related.length ? related : services.filter(o => o.slug !== s.slug).slice(0, 3);
  pages[`services/${s.slug}.html`] = layout({
    title: `${s.name} — Paychi`,
    description: `Ask Paychi to review and pay for ${s.name}. ${AVAILABILITY}`,
    active: 'services',
    base: '../',
    body: `
    <section class="page-hero">
      <div class="container">
        <nav class="breadcrumb" aria-label="Breadcrumb"><a href="../services.html">Services</a><span aria-hidden="true">/</span><span>${s.name}</span></nav>
        <div class="detail-head">
          ${mono(s, 'mono-xl', '../')}
          <div>
            <span class="tag">${cat.name}</span>
            <h1>${s.name}</h1>
            <p class="lead">${s.tagline}</p>
          </div>
        </div>
      </div>
    </section>
    <section class="section section-tight">
      <div class="container detail-grid">
        <div class="detail-main">
          <p class="detail-about">${s.about}</p>

          <div class="card detail-block">
            <h2>What to send us</h2>
            <ul class="check-list">
              ${s.send.map(x => `<li>${icon.check}<span>${x}</span></li>`).join('\n              ')}
            </ul>
          </div>

          <div class="card detail-block">
            <h2>What you get</h2>
            <p>${s.receive}</p>
          </div>

          <div class="detail-block plain">
            <h2>How this request works</h2>
            <ol class="mini-steps">
              ${steps.map(([t, d], i) => `<li><span class="step-num sm">${i + 1}</span><div><h3>${t}</h3><p>${d}</p></div></li>`).join('\n              ')}
            </ol>
          </div>
        </div>

        <aside class="detail-side">
          <div class="card side-card">
            <h2>Request ${s.name}</h2>
            <p>We’ll review it and reply with a quote. You only pay if you accept.</p>
            <a class="btn btn-primary btn-block" href="../request.html#${s.slug}">Start a request</a>
            <p class="note">${icon.info}${AVAILABILITY}</p>
          </div>
        </aside>
      </div>
    </section>

    <section class="section section-alt">
      <div class="container">
        <div class="section-head left"><h2>${related.length ? `More ${cat.name.toLowerCase()}` : 'Other services'}</h2></div>
        <div class="service-grid">
          ${others.map(o => serviceCard(o, '../')).join('\n          ')}
        </div>
      </div>
    </section>`,
  });
}

pages['how-it-works.html'] = layout({
  title: 'How it works — Paychi',
  description: 'How a Paychi request works: request, review, quote, payment.',
  active: 'how',
  body: `
    <section class="page-hero">
      <div class="container">
        <p class="eyebrow">How it works</p>
        <h1>From request to completed payment</h1>
        <p class="lead">Every request goes through the same four steps. A person reviews it, you see a quote, and nothing is paid until you accept.</p>
      </div>
    </section>
    <section class="section section-tight">
      <div class="container narrow">
        <ol class="process">
          ${[
            ['Request', 'You send us what you want paid.', ['A service we’ve paid before and the login for it, or a link', 'A note on what to pay for', 'How we can contact you'], ['Receives the request and gives it a reference number']],
            ['Review', 'We check the request before anything else happens.', ['Answer any questions we send you'], ['Checks the plan, item, and price shown by the service', 'Checks whether we can complete it for your location and the service', 'Asks you if anything is unclear']],
            ['Quote', 'You see what this request will cost before paying.', ['Read the quote', 'Accept it, or decline with no charge'], ['Sends a quote specific to your request']],
            ['Payment', 'Once you pay, we complete the purchase.', ['Pay the quoted amount using an option we offer you', 'Send any verification code the service asks for'], ['Confirms your payment', 'Signs in and pays the service on your behalf', 'Sends you the confirmation, code, or instructions']],
          ].map(([t, lede, you, us], i) => `<li class="process-step">
            <span class="step-num">${i + 1}</span>
            <div class="process-body">
              <h2>${t}</h2>
              <p class="process-lede">${lede}</p>
              <div class="process-sides">
                <div><h3>You</h3><ul>${you.map(x => `<li>${x}</li>`).join('')}</ul></div>
                <div class="us"><h3>Paychi</h3><ul>${us.map(x => `<li>${x}</li>`).join('')}</ul></div>
              </div>
            </div>
          </li>`).join('\n          ')}
        </ol>
      </div>
    </section>
    <section class="section section-alt">
      <div class="container">
        <div class="section-head">
          <p class="eyebrow">Good to know</p>
          <h2>What to expect</h2>
        </div>
        <div class="grid-3">
          <article class="card feature"><span class="icon-tile">${icon.shield}</span><h3>A person reviews each request</h3><p>Requests aren’t paid automatically. We check each one first and may ask you questions.</p></article>
          <article class="card feature"><span class="icon-tile">${icon.receipt}</span><h3>You see the quote first</h3><p>Each quote is specific to your request. If you decline it, the request closes and you aren’t charged.</p></article>
          <article class="card feature"><span class="icon-tile">${icon.globe}</span><h3>Not every request is possible</h3><p>${AVAILABILITY} If we can’t help, we’ll tell you instead of sending a quote.</p></article>
        </div>
      </div>
    </section>
${ctaBand()}`,
});

pages['faq.html'] = layout({
  title: 'FAQ — Paychi',
  description: 'Answers to common questions about Paychi requests, quotes, and availability.',
  active: 'faq',
  body: `
    <section class="page-hero">
      <div class="container">
        <p class="eyebrow">FAQ</p>
        <h1>Questions and answers</h1>
        <p class="lead">If your question isn’t here, add it as a note when you submit a request and we’ll reply.</p>
      </div>
    </section>
    <section class="section section-tight">
      <div class="container narrow faq-groups">
        ${faq.map(g => `<div class="faq-group">
          <h2>${g.group}</h2>
          <div class="faq">${g.items.map(faqItem).join('')}</div>
        </div>`).join('\n        ')}
      </div>
    </section>
${ctaBand()}`,
});

// Services we've paid for before: everything on the services pages plus the
// popular extras from the landing page. A request for anything else comes in
// as a link; once it's done, add the service to src/data.mjs or to ORBIT.
const GAME_SLUGS = ['gift-cards', 'in-game'];
const REQUEST_CATALOG = [
  ...services.map(s => ({ id: s.slug, name: s.name, logo: LOGOS[s.slug] ? LOGOS[s.slug].light : '', mono: s.mono, login: s.slug, group: GAME_SLUGS.includes(s.category) ? 'games' : 'subs' })),
  ...ORBIT.filter(o => !(o.slug && o.logo === o.slug) && o.name !== 'Google One').map(o => ({
    id: o.logo, name: o.name, logo: LOGOS[o.logo] ? LOGOS[o.logo].light : '', mono: o.glyph || o.name[0],
    login: { youtube: 'google', fortnite: 'epic-games' }[o.logo] || o.logo, group: GAME_SLUGS.includes(o.slug) ? 'games' : 'subs',
  })),
];
const svcTile = c => `<label class="svc-tile" data-name="${c.name.toLowerCase()}"><input type="radio" name="svc" value="${c.id}"><span class="svc-logo">${c.logo ? `<img src="${c.logo}" alt="" loading="lazy">` : `<b>${c.mono}</b>`}</span><span class="svc-name">${c.name}</span></label>`;

pages['request.html'] = layout({
  title: 'Submit a request — Paychi',
  description: 'Choose a service we’ve paid for before, or send us a payment link. We review it and send a quote before anything is charged.',
  pageClass: 'page-request',
  body: `
    <section class="req-hero">
      <div class="container">
        <p class="eyebrow">Submit a request</p>
        <h1>What do you need paid?</h1>
        <p class="lead">Pick a service we’ve paid for before, or paste a link. We review it and send you a quote. Nothing is charged until you accept.</p>
      </div>
    </section>
    <section class="section section-tight">
      <div class="container req-layout">
        <div class="card wizard" id="wizard">
          <ol class="wizard-steps" aria-label="Progress">
            <li class="is-current" data-step-label="1"><span>1</span>Request</li>
            <li data-step-label="2"><span>2</span>Contact</li>
            <li data-step-label="3"><span>3</span>Review</li>
          </ol>

          <form id="request-form" novalidate>
            <fieldset class="wizard-panel" data-step="1">
              <legend class="sr-only">Request</legend>
              <div class="mode-tabs" role="tablist" aria-label="Request type">
                <button type="button" role="tab" class="mode-tab" id="tab-service" aria-controls="mode-service" aria-selected="true" data-mode="service">${icon.grid}<span><b>A service</b><small>One we’ve paid for before</small></span></button>
                <button type="button" role="tab" class="mode-tab" id="tab-link" aria-controls="mode-link" aria-selected="false" data-mode="link" tabindex="-1">${icon.link}<span><b>A link</b><small>Payment, invoice, or checkout</small></span></button>
              </div>

              <div class="mode-panel" id="mode-service" role="tabpanel" aria-labelledby="tab-service">
                <div class="svc-head">
                  <label class="svc-search">${icon.search}<input id="svc-q" type="search" placeholder="Search services" aria-label="Search services" autocomplete="off"></label>
                </div>
                <div class="svc-recent" id="svc-recent-wrap" hidden>
                  <p class="svc-group">Requested before</p>
                  <div class="svc-chips" id="svc-recent"></div>
                </div>
                <fieldset class="svc-picker" id="svc-picker">
                  <legend class="sr-only">Service</legend>
                  <p class="svc-group" data-group="subs">Subscriptions</p>
                  <div class="svc-grid" data-group="subs">
                    ${REQUEST_CATALOG.filter(c => c.group === 'subs').map(svcTile).join('\n                    ')}
                  </div>
                  <p class="svc-group" data-group="games">Games and gift cards</p>
                  <div class="svc-grid" data-group="games">
                    ${REQUEST_CATALOG.filter(c => c.group === 'games').map(svcTile).join('\n                    ')}
                  </div>
                </fieldset>
                <p class="svc-empty" id="svc-empty" hidden>We haven’t paid for that one before. <button type="button" class="text-btn" data-mode-switch="link">Send it as a link</button> and we’ll review it.</p>
                <p class="field-error" id="svc-error" data-error-for="svc-picker">Choose a service, or send a link instead.</p>

                <div class="login-box" id="r-login" aria-live="polite" hidden>
                  <div class="login-head"><span class="login-logo" id="r-login-logo"></span><h2 id="r-login-title">Your account login</h2><button type="button" class="text-btn" id="r-change">Change</button></div>
                  <div id="r-login-fields"></div>
                  <p class="hint" id="r-login-note"></p>
                  <p class="login-safety">${icon.shield}<span>${LOGIN_TEXT.safety}</span></p>
                </div>
              </div>

              <div class="mode-panel" id="mode-link" role="tabpanel" aria-labelledby="tab-link" hidden>
                <div class="field">
                  <label for="r-link">Link</label>
                  <div class="link-field">
                    ${icon.link}
                    <input id="r-link" name="link" type="url" inputmode="url" dir="ltr" placeholder="https://" autocomplete="off" spellcheck="false">
                    <button type="button" class="btn btn-secondary btn-sm" id="r-paste" hidden>Paste</button>
                  </div>
                  <p class="hint" id="r-link-hint">A payment page, invoice, checkout, or product link. It doesn’t have to be a service we’ve done before.</p>
                  <p class="field-error" data-error-for="r-link">Paste a full link, like https://example.com/checkout</p>
                </div>
              </div>

              <div class="field note-field">
                <label for="r-details"><span id="r-details-label">Note: what should we pay for?</span> <span class="optional" id="r-details-opt" hidden>(optional)</span></label>
                <textarea id="r-details" name="details" rows="3" placeholder="e.g. Premium Individual, 1 month"></textarea>
                <p class="hint">The plan, amount, region, or anything else we need to know.</p>
                <p class="field-error" data-error-for="r-details">Tell us what you want paid.</p>
              </div>
            </fieldset>

            <fieldset class="wizard-panel" data-step="2" hidden>
              <legend class="sr-only">Contact</legend>
              <div class="field">
                <span class="field-label" id="r-method-label">How should we contact you?</span>
                <div class="seg" role="radiogroup" aria-labelledby="r-method-label">
                  <label><input type="radio" name="method" value="Telegram" checked><span>Telegram</span></label>
                  <label><input type="radio" name="method" value="WhatsApp"><span>WhatsApp</span></label>
                  <label><input type="radio" name="method" value="Email"><span>Email</span></label>
                </div>
              </div>
              <div class="field">
                <label for="r-contact" id="r-contact-label">Telegram username</label>
                <input id="r-contact" name="contact" type="text" dir="ltr" placeholder="@username" required>
                <p class="field-error" data-error-for="r-contact">Enter how we can reach you.</p>
              </div>
              <div class="field">
                <label for="r-name">Your name <span class="optional">(optional)</span></label>
                <input id="r-name" name="name" type="text" autocomplete="name">
              </div>
            </fieldset>

            <fieldset class="wizard-panel" data-step="3" hidden>
              <legend class="sr-only">Review</legend>
              <dl class="summary" id="summary"></dl>
              <label class="check">
                <input type="checkbox" id="r-agree" required>
                <span id="r-agree-text"></span>
              </label>
              <p class="field-error" data-error-for="r-agree">Please confirm to continue.</p>
            </fieldset>

            <div class="wizard-nav">
              <button type="button" class="btn btn-secondary" id="w-back" hidden>Back</button>
              <button type="button" class="btn btn-primary" id="w-next">Continue</button>
              <button type="submit" class="btn btn-primary" id="w-submit" hidden>Send request for review</button>
            </div>
          </form>

          <div class="wizard-done" id="w-done" hidden>
            <span class="icon-tile lg">${icon.check}</span>
            <h2>Request received</h2>
            <p>Your reference is <strong class="ref" id="w-ref"></strong>. Keep it to check on your request.</p>
            <ol class="next-list">
              <li>Our team reviews your request.</li>
              <li>We message you if we have questions.</li>
              <li>We send you a quote. You decide whether to go ahead.</li>
            </ol>
            <div class="cta-actions">
              <a class="btn btn-primary" id="w-track" href="track.html">Track this request</a>
              <a class="btn btn-secondary" href="request.html" data-reset>Submit another</a>
            </div>
          </div>
        </div>

        <aside class="req-aside" aria-label="Your request">
          <div class="card req-summary">
            <h2>Your request</h2>
            <div class="rs-item" id="rs-item"><span class="rs-logo" id="rs-logo">${icon.grid}</span><div><b id="rs-title">Nothing chosen yet</b><small id="rs-sub">Pick a service or paste a link</small></div></div>
            <p class="rs-note" id="rs-note" hidden></p>
            <p class="rs-contact" id="rs-contact" hidden></p>
          </div>
          <div class="card req-next">
            <h3>What happens next</h3>
            <ol>
              <li><b>Review.</b> A person checks your request.</li>
              <li><b>Quote.</b> You see the price before paying.</li>
              <li><b>Payment.</b> If you accept, we pay and send you the confirmation.</li>
            </ol>
            <p class="note">${icon.info}${AVAILABILITY}</p>
          </div>
        </aside>
      </div>
    </section>
    <script>window.PAYCHI_REQUEST = ${JSON.stringify({ catalog: REQUEST_CATALOG, logins: LOGINS, text: LOGIN_TEXT })};</script>`,
});

pages['requests.html'] = layout({
  title: 'Your requests — Paychi',
  description: 'See your Paychi requests and answer quotes.',
  active: 'requests',
  pageClass: 'page-requests',
  robots: 'noindex',
  body: `
    <section class="req-hero">
      <div class="container">
        <p class="eyebrow">Requests</p>
        <h1>Your requests</h1>
        <p class="lead">Everything you’ve asked us to pay, where it’s at, and quotes waiting for you.</p>
      </div>
    </section>
    <section class="section section-tight">
      <div class="container">
        <div class="card rq-gate" id="rq-out" hidden>
          <span class="icon-tile lg">${icon.lock}</span>
          <div>
            <h2>Log in to see your requests</h2>
            <p>Use your mobile number. We’ll text you a code. No password needed.</p>
          </div>
          <div class="cta-actions">
            <a class="btn btn-primary" href="login.html?next=requests">Log in</a>
            <a class="btn btn-secondary" href="track.html">Track with a reference</a>
          </div>
        </div>
        <div id="rq-local" hidden>
          <h2 class="rq-sub">Sent from this browser</h2>
        </div>
        <div id="rq-in" hidden>
          <div class="rq-bar">
            <div class="chips" id="rq-filters" role="group" aria-label="Filter requests"></div>
            <a class="btn btn-primary btn-sm" href="request.html">${icon.plus}New request</a>
          </div>
          <div class="card rq-list" id="rq-list"></div>
        </div>
      </div>
    </section>
    <dialog class="rq-dialog" id="rq-dialog" aria-labelledby="rq-d-title"></dialog>
    <script>window.PAYCHI_LOGOS = ${JSON.stringify(dashLogos())};</script>`,
});

pages['login.html'] = layout({
  title: 'Log in — Paychi',
  description: 'Log in to Paychi with your mobile number to see your requests.',
  pageClass: 'page-login',
  robots: 'noindex',
  body: `
    <section class="section login-wrap">
      <div class="container">
        <div class="card login-card">
          <span class="icon-tile lg">${icon.lock}</span>
          <form id="login-form" novalidate>
            <div data-login-step="phone">
              <h1>Log in</h1>
              <p class="login-sub">Use your mobile number to see your requests and answer quotes. You don’t need to log in to <a href="request.html">submit a request</a>.</p>
              <div class="field">
                <label for="l-phone">Mobile number</label>
                <input id="l-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" dir="ltr" placeholder="+98 912 345 6789" required>
                <p class="field-error" data-error-for="l-phone"></p>
              </div>
              <button class="btn btn-primary btn-block" type="submit">Continue</button>
            </div>
            <div data-login-step="code" hidden>
              <h1>Enter your code</h1>
              <p class="login-sub">We sent a 6-digit code to <b class="ref" id="l-masked"></b>.</p>
              <div class="field">
                <label for="l-code">Code</label>
                <input id="l-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" dir="ltr" placeholder="••••••" class="code-input">
                <p class="field-error" data-error-for="l-code">Enter the 6-digit code.</p>
              </div>
              ${DEMO ? '<p class="fine login-demo">Demo: no text message is sent yet, so any 6 digits sign you in.</p>' : ''}
              <button class="btn btn-primary btn-block" type="submit">Log in</button>
              <button class="btn btn-secondary btn-block" type="button" data-login-back>Use a different number</button>
            </div>
          </form>
          <div id="login-done" hidden>
            <h1>You’re signed in</h1>
            <p class="login-sub">Signed in as <b data-profile-name></b>.</p>
            <a class="btn btn-primary btn-block" href="requests.html">${icon.receipt}Your requests</a>
            <a class="btn btn-secondary btn-block" href="dashboard.html" data-admin-only hidden>${icon.grid}Open the dashboard</a>
            <button class="btn btn-secondary btn-block" type="button" data-logout>Log out</button>
          </div>
        </div>
      </div>
    </section>`,
});

pages['track.html'] = layout({
  title: 'Track a request — Paychi',
  description: 'Check the status of your Paychi request with its reference number.',
  active: 'track',
  pageClass: 'page-track',
  body: `
    <section class="page-hero">
      <div class="container narrow">
        <p class="eyebrow">Track a request</p>
        <h1>Check on your request</h1>
        <p class="lead">Enter the reference you received after submitting.</p>
      </div>
    </section>
    <section class="section section-tight">
      <div class="container narrow">
        <form class="card track-form" id="track-form" novalidate>
          <div class="field">
            <label for="t-ref">Reference</label>
            <div class="inline-field">
              <input id="t-ref" name="ref" type="text" placeholder="PC-1234" autocomplete="off" required>
              <button class="btn btn-primary" type="submit">Check status</button>
            </div>
            <p class="field-error" data-error-for="t-ref">Enter a reference like PC-1234.</p>
          </div>
          ${DEMO ? '<p class="fine">Demo: references are looked up in this browser only.</p>' : ''}
        </form>

        <div class="card track-result" id="track-result" hidden>
          <div class="row">
            <div><span class="muted">Reference</span><h2 class="ref" id="t-out-ref"></h2></div>
            <span class="badge badge-blue" id="t-badge">In review</span>
          </div>
          <p class="muted" id="t-out-what"></p>
          <ol class="rc-steps track-steps" id="t-steps">
            <li><span class="dot"></span><div><strong>Request received</strong><span>We have your request.</span></div></li>
            <li><span class="dot"></span><div><strong>In review</strong><span>Our team is checking it. We’ll contact you if we have questions.</span></div></li>
            <li><span class="dot"></span><div><strong>Quote sent</strong><span>You’ll see the amount before paying and can decline.</span></div></li>
            <li><span class="dot"></span><div><strong>Payment completed</strong><span>We pay the service and send you the confirmation.</span></div></li>
          </ol>
          <a class="btn btn-secondary btn-sm" id="t-open" href="requests.html" hidden>See it in your requests</a>
        </div>

        <div class="status-guide">
          <h2>What each status means</h2>
          <dl>
            <div><dt>Received</dt><dd>We have your request and it’s waiting for review.</dd></div>
            <div><dt>In review</dt><dd>Our team is checking the request and whether we can complete it.</dd></div>
            <div><dt>Needs info</dt><dd>We’ve asked you a question. Reply so we can continue.</dd></div>
            <div><dt>Quote sent</dt><dd>Your quote is ready. Accept it to pay, or decline with no charge.</dd></div>
            <div><dt>Completed</dt><dd>We’ve paid the service and sent you the confirmation.</dd></div>
            <div><dt>Closed</dt><dd>The quote was declined, or we weren’t able to complete the request. You weren’t charged.</dd></div>
          </dl>
        </div>
      </div>
    </section>`,
});

// Dashboard logo lookup: names (lower case) that start with an alias get that logo.
function dashLogos() {
  const out = {};
  const add = (alias, key) => { if (LOGOS[key] && !out[alias.toLowerCase()]) out[alias.toLowerCase()] = LOGOS[key].light; };
  services.forEach(s => add(s.name, s.slug));
  ORBIT.forEach(o => { add(o.name, o.logo); add(LOGOS[o.logo] ? LOGOS[o.logo].title : '', o.logo); });
  Object.keys(LOGOS).forEach(k => add(k.replace(/-/g, ' '), k));
  delete out[''];
  return out;
}

// The dashboard is a client-rendered app with its own shell and stylesheet
// (site/assets/dashboard.*). Its text lives in dashboard-i18n.js.
pages['dashboard.html'] = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Dashboard — Paychi</title>
  <meta name="description" content="Manage your Paychi requests, subscriptions, and game purchases.">
  <meta name="robots" content="noindex">
  <script>
    // Team members only. This client-side check hides the page from visitors;
    // real protection needs the backend to verify the session (see README).
    (function () {
      var team = ${JSON.stringify(TEAM_PUBLIC.map(m => m.h))}, s = null;
      try { s = JSON.parse(localStorage.getItem('paychi:session')); } catch (e) {}
      if (!s || Date.now() - s.at > 7 * 864e5) location.replace('login.html?next=dashboard');
      else if (team.indexOf(s.h) < 0) location.replace('requests.html');
    })();
  </script>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500&family=Vazirmatn:wght@400;500&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="assets/dashboard.css">
</head>
<body>
  <div id="app"></div>
  <dialog id="dlg"></dialog>
  <div class="toast" id="toast" role="status" aria-live="polite" hidden></div>
  <noscript><p style="padding:24px">The Paychi dashboard needs JavaScript. <a href="index.html">Back to the website</a></p></noscript>
  <script>window.PAYCHI = { demo: ${DEMO}, services: ${JSON.stringify(services.map(s => ({ slug: s.slug, name: s.name, category: s.category })))}, logos: ${JSON.stringify(dashLogos())}, logins: ${JSON.stringify(LOGINS)}, team: ${JSON.stringify(TEAM_PUBLIC)} };</script>
  <script src="assets/store.js"></script>
  <script src="assets/dashboard-i18n.js"></script>
  <script src="assets/dashboard.js"></script>
</body>
</html>
`;

/* ---------- write ---------- */
mkdirSync('site/services', { recursive: true });
for (const [path, html] of Object.entries(pages)) writeFileSync(`site/${path}`, html);
console.log(`Built ${Object.keys(pages).length} pages into site/`);
