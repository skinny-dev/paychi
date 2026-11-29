/* Paychi dashboard. Everything here runs in the browser against localStorage;
   there is no backend yet. Places a real API would plug in are marked TODO. */
(function () {
  var P = window.PAYCHI || { demo: true, services: [] };
  var I18N = window.PAYCHI_I18N;
  var KEY = 'paychi:dashboard:v1';
  var DAY = 864e5;
  var LANGS = [
    { id: 'en', name: 'English', dir: 'ltr', locale: 'en-US' },
    { id: 'fa', name: 'فارسی', dir: 'rtl', locale: 'fa-IR' },
    { id: 'ar', name: 'العربية', dir: 'rtl', locale: 'ar' },
    { id: 'tr', name: 'Türkçe', dir: 'ltr', locale: 'tr-TR' },
    { id: 'ru', name: 'Русский', dir: 'ltr', locale: 'ru-RU' }
  ];
  var TONES = ['#0b57d0', '#146c2e', '#8430ce', '#b3261e', '#006a6a', '#8f4e00', '#3c4043'];
  var CURRENCIES = ['USD', 'EUR', 'GBP'];
  var OPEN = ['received', 'review', 'info', 'quote', 'accepted'];
  var GAME_CATS = ['in-game', 'gift-cards'];
  var VIEWS = ['home', 'requests', 'subs', 'games', 'activity', 'settings'];

  var svg = function (d) { return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + d + '"/></svg>'; };
  var ic = {
    home: svg('M4 11l8-7 8 7v9h-5v-6H9v6H4z'),
    requests: svg('M10 14a4 4 0 0 0 5.7 0l3.3-3.3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0L5 13.3A4 4 0 0 0 10.7 19l1-1'),
    subs: svg('M4 9a8 8 0 0 1 14.5-3M20 4v4h-4M20 15a8 8 0 0 1-14.5 3M4 20v-4h4'),
    games: svg('M7 8h10a4 4 0 0 1 4 4v2a3 3 0 0 1-5.4 1.8L15 15H9l-.6.8A3 3 0 0 1 3 14v-2a4 4 0 0 1 4-4zM8 11v2M7 12h2M16 12h.01'),
    activity: svg('M5 4h14v16l-3-2-2 2-2-2-2 2-2-2-3 2zM9 9h6M9 13h4'),
    settings: svg('M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12l2-1.5-2-3.4-2.3.9a7 7 0 0 0-1.7-1L14.6 4h-4l-.4 3a7 7 0 0 0-1.7 1l-2.3-.9-2 3.4L6 12l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 1.7 1l.4 3h4l.4-3a7 7 0 0 0 1.7-1l2.3.9 2-3.4z'),
    globe: svg('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.7 3.6 5.7 3.6 9s-1.1 6.3-3.6 9c-2.5-2.7-3.6-5.7-3.6-9S9.5 5.7 12 3z'),
    sun: svg('M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.600L19 19M5 19l1.4-1.400M17.6 6.400L19 5'),
    moon: svg('M20 14.500A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.500z'),
    plus: svg('M12 5v14M5 12h14'),
    close: svg('M6 6l12 12M18 6L6 18'),
    check: svg('M5 12.500l4.5 4.500L19 7.5'),
    search: svg('M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4'),
    arrow: svg('M19 12H5M11 6l-6 6 6 6'),
    card: svg('M3 6h18v12H3zM3 10h18M7 15h3'),
    lock: svg('M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3'),
    shield: svg('M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6zM9 12l2 2 4-4'),
    eye: svg('M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'),
    gift: svg('M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7c-1.5-3-5-3-5-1s2.5 1 5 1c2.5 0 5 1 5-1s-3.5-2-5 1z')
  };
  var brandMark = '<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#0b57d0"/><path d="M11 23V9h6.200a4.6 4.6 0 0 1 0 9.200H11" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  /* ---------- state ---------- */
  function iso(ts) { var d = new Date(ts); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function seed() {
    var now = Date.now(), ago = function (n) { return now - n * DAY; }, inDays = function (n) { return iso(now + n * DAY); };
    return {
      v: 1, lang: null, theme: 'system', seq: 4822,
      settings: { method: 'Email', contact: '', notifyQuote: true, notifyRenewal: true },
      requests: [
        { ref: 'PC-4821', type: 'purchase', service: 'in-game', link: 'https://store.example.com/battle-pass', details: 'Battle pass · PC', status: 'quote', created: ago(2), quote: { amount: 14.5, cur: 'USD' } },
        { ref: 'PC-4790', type: 'link', service: 'spotify', link: 'https://www.spotify.com/premium/', details: 'Premium Individual · 3 months', status: 'review', created: ago(1) },
        { ref: 'PC-4712', type: 'purchase', service: 'steam', link: 'https://store.steampowered.com/digitalgiftcards/', details: 'Gift card · US account', status: 'completed', created: ago(9), quote: { amount: 23, cur: 'USD' } },
        { ref: 'PC-4655', type: 'invoice', service: '', link: 'https://billing.example.com/invoice/1042', details: 'Hosting invoice #1042', status: 'completed', created: ago(21), quote: { amount: 36, cur: 'USD' } },
        { ref: 'PC-4590', type: 'link', service: 'cursor', link: 'https://cursor.com/pricing', details: 'Pro · yearly', status: 'closed', created: ago(40), quote: { amount: 212, cur: 'USD' } }
      ],
      subs: [
        { id: 's1', tone: 0, service: 'spotify', name: 'Spotify Premium', plan: 'Individual', amount: 11.99, cur: 'USD', cycle: 'month', next: inDays(5), status: 'active' },
        { id: 's2', tone: 1, service: 'claude', name: 'Claude', plan: 'Pro', amount: 20, cur: 'USD', cycle: 'month', next: inDays(12), status: 'active' },
        { id: 's3', tone: 2, service: 'chatgpt', name: 'ChatGPT', plan: 'Plus', amount: 20, cur: 'USD', cycle: 'month', next: inDays(19), status: 'active' },
        { id: 's4', tone: 3, service: 'google', name: 'Google One', plan: '100 GB', amount: 19.99, cur: 'USD', cycle: 'year', next: inDays(140), status: 'active' },
        { id: 's5', tone: 4, service: 'apple-music', name: 'Apple Music', plan: 'Individual', amount: 10.99, cur: 'USD', cycle: 'month', next: inDays(26), status: 'paused' }
      ],
      log: [
        { ts: ago(1), k: 'submitted', name: 'Spotify Premium', ref: 'PC-4790' },
        { ts: ago(1.5), k: 'quote', name: 'In-game purchases', ref: 'PC-4821', amount: 14.5, cur: 'USD' },
        { ts: ago(2), k: 'submitted', name: 'In-game purchases', ref: 'PC-4821' },
        { ts: ago(8), k: 'completed', name: 'Steam gift cards', ref: 'PC-4712', amount: 23, cur: 'USD' },
        { ts: ago(9), k: 'submitted', name: 'Steam gift cards', ref: 'PC-4712' },
        { ts: ago(20), k: 'completed', name: 'billing.example.com', ref: 'PC-4655', amount: 36, cur: 'USD' },
        { ts: ago(38), k: 'declined', name: 'Cursor', ref: 'PC-4590' },
        { ts: ago(45), k: 'sub_added', name: 'Spotify Premium' }
      ]
    };
  }
  var state;
  try { state = JSON.parse(localStorage.getItem(KEY)); } catch (e) { state = null; }
  if (!state || state.v !== 1) state = seed();
  if (!state.lang) {
    var want = (navigator.language || 'en').slice(0, 2).toLowerCase();
    state.lang = I18N[want] ? want : 'en';
  }
  // Requests are shared with the website through PaychiStore (assets/store.js).
  var Store = window.PaychiStore;
  if (Store.all()) state.requests = Store.all(); else Store.saveAll(state.requests);
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
    Store.saveAll(state.requests);
  }
  // Pick up requests sent or answered on the website in another tab.
  window.addEventListener('storage', function (e) {
    if (e.key !== 'paychi:requests' || !e.newValue) return;
    state.requests = Store.all() || state.requests;
    if (!(dlg && dlg.open)) render();
  });

  var ui = { reqFilter: 'all', actQuery: '', menu: false };

  // The signed-in team member (set by login.html). The page's head script has
  // already sent anyone else to the login page.
  var me = (function () {
    var s = null; try { s = JSON.parse(localStorage.getItem('paychi:session')); } catch (e) {}
    var m = s && (P.team || []).filter(function (x) { return x.h === s.h; })[0];
    return m || { name: '', nameFa: '', role: '', masked: '' };
  })();
  function myName() { return (state.lang === 'fa' && me.nameFa) || me.name; }
  function myInitials() { return (me.name || 'P').split(/\s+/).map(function (w) { return w.charAt(0); }).join('').slice(0, 2).toUpperCase(); }

  /* ---------- helpers ---------- */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function lang() { return LANGS.filter(function (l) { return l.id === state.lang; })[0] || LANGS[0]; }
  function t(key, vars) {
    var s = (I18N[state.lang] && I18N[state.lang][key]) || I18N.en[key] || key;
    return vars ? s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; }) : s;
  }
  function money(a, cur) { return new Intl.NumberFormat(lang().locale, { style: 'currency', currency: cur || 'USD' }).format(a); }
  function num(n) { return new Intl.NumberFormat(lang().locale).format(n); }
  function date(ts, opts) { return new Intl.DateTimeFormat(lang().locale, opts || { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(ts)); }
  function parseDay(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function daysUntil(s) { var n = new Date(); n.setHours(0, 0, 0, 0); return Math.round((parseDay(s) - n) / DAY); }
  function rel(days) { return new Intl.RelativeTimeFormat(lang().locale, { numeric: 'auto' }).format(days, 'day'); }
  function service(slug) { return P.services.filter(function (s) { return s.slug === slug; })[0]; }
  function host(link) { try { return new URL(link).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
  function reqName(r) { var s = service(r.service); return s ? s.name : (r.name || host(r.link) || (r.details || '').split(/\n| · /)[0] || t('f_service_other')); }
  function monoOf(name) { return esc((name || '?').trim().charAt(0).toUpperCase()); }
  // App icon for a service: its svgl logo when one is known, otherwise its first letter.
  function logoFor(name, slug) {
    var L = P.logos || {}, sv = service(slug), n = (name || '').toLowerCase();
    if (sv && L[sv.name.toLowerCase()]) return L[sv.name.toLowerCase()];
    var best = '';
    Object.keys(L).forEach(function (a) { if (n.indexOf(a) === 0 && a.length > best.length) best = a; });
    return best ? L[best] : '';
  }
  function mono(name, slug) {
    var src = logoFor(name, slug);
    return src ? '<span class="mono has-logo"><img src="' + esc(src) + '" alt="" loading="lazy"></span>' : '<span class="mono">' + monoOf(name) + '</span>';
  }
  function tone(s) { return TONES[(s.tone || 0) % TONES.length]; }
  function log(k, name, extra) { state.log.unshift(Object.assign({ ts: Date.now(), k: k, name: name }, extra || {})); }
  function statusChip(st) { return '<span class="status s-' + st + '">' + esc(t('st_' + st)) + '</span>'; }
  function monthlyTotals() {
    var sums = {};
    state.subs.forEach(function (s) { if (s.status === 'active') sums[s.cur] = (sums[s.cur] || 0) + (s.cycle === 'year' ? s.amount / 12 : s.amount); });
    var parts = Object.keys(sums).map(function (c) { return money(sums[c], c); });
    return parts.length ? parts.join(' + ') : money(0, 'USD');
  }
  function toast(msg) {
    var el = $('#toast'); el.textContent = msg; el.hidden = false;
    clearTimeout(toast.timer); toast.timer = setTimeout(function () { el.hidden = true; }, 3500);
  }
  function route() { var v = (location.hash || '').replace(/^#\/?/, ''); return VIEWS.indexOf(v) > -1 ? v : 'home'; }

  /* ---------- pieces ---------- */
  function requestRow(r) {
    return '<li><button class="row" data-action="open-request" data-ref="' + esc(r.ref) + '">' +
      mono(reqName(r), r.service) +
      '<span class="row-main"><strong>' + esc(reqName(r)) + '</strong><span>' + esc(r.details || t('type_' + r.type)) + '</span></span>' +
      '<span class="row-end">' + statusChip(r.status) + '<span><span class="ltr">' + esc(r.ref) + '</span> · ' + esc(date(r.created, { day: 'numeric', month: 'short' })) + '</span></span>' +
      '</button></li>';
  }
  function pass(s) {
    var d = daysUntil(s.next);
    var when = s.status === 'paused' ? t('paused') : d < 0 ? t('due') : t('renews', { when: rel(d) });
    return '<button class="pass' + (s.status === 'paused' ? ' is-paused' : '') + '" style="--tone:' + tone(s) + '" data-action="open-sub" data-id="' + esc(s.id) + '">' +
      '<span class="pass-top">' + mono(s.name, s.service) + '<span><span class="pass-name">' + esc(s.name) + '</span><small dir="auto">' + esc(s.plan || '') + '</small></span></span>' +
      '<span class="pass-bottom"><span class="pass-amount">' + esc(money(s.amount, s.cur)) + '</span><small>' + esc(t('cycle_' + s.cycle)) + '<br>' + esc(when) + '</small></span></button>';
  }
  function logRow(e) {
    var end = (e.amount != null ? '<b>' + esc(money(e.amount, e.cur)) + '</b>' : '') + '<span>' + esc(date(e.ts, { day: 'numeric', month: 'short' })) + '</span>';
    var sub = esc(e.name) + (e.ref ? ' · <span class="ltr">' + esc(e.ref) + '</span>' : '');
    var inner = mono(e.name) + '<span class="row-main"><strong>' + esc(t('log_' + e.k)) + '</strong><span>' + sub + '</span></span><span class="row-end">' + end + '</span>';
    return e.ref ? '<li><button class="row" data-action="open-request" data-ref="' + esc(e.ref) + '">' + inner + '</button></li>' : '<li><div class="row">' + inner + '</div></li>';
  }
  function head(title, sub, action) {
    return '<header class="page-head"><div><h1>' + esc(title) + '</h1>' + (sub ? '<p>' + esc(sub) + '</p>' : '') + '</div>' + (action || '') + '</header>';
  }
  var newBtn = function (label, attrs) { return '<button class="btn" data-action="new-request"' + (attrs || '') + '>' + ic.plus + esc(label) + '</button>'; };

  /* ---------- views ---------- */
  var views = {
    home: function () {
      var open = state.requests.filter(function (r) { return OPEN.indexOf(r.status) > -1; });
      var activeSubs = state.subs.filter(function (s) { return s.status === 'active'; });
      var attention = [];
      state.requests.forEach(function (r) {
        if (r.status === 'quote') attention.push('<li><button class="row" data-action="open-request" data-ref="' + esc(r.ref) + '">' + mono(reqName(r), r.service) + '<span class="row-main"><strong>' + esc(t('quote_ready', { amount: money(r.quote.amount, r.quote.cur) })) + '</strong><span>' + esc(reqName(r)) + ' · <span class="ltr">' + esc(r.ref) + '</span></span></span><span class="row-end"><span class="status s-quote">' + esc(t('review_quote')) + '</span></span></button></li>');
      });
      activeSubs.forEach(function (s) {
        var d = daysUntil(s.next);
        if (d <= 7 && !s.pendingRef) attention.push('<li><button class="row" data-action="open-sub" data-id="' + esc(s.id) + '">' + mono(s.name, s.service) + '<span class="row-main"><strong>' + esc(s.name) + '</strong><span>' + esc(d < 0 ? t('due') : t('renews', { when: rel(d) })) + '</span></span><span class="row-end"><b>' + esc(money(s.amount, s.cur)) + '</b></span></button></li>');
      });
      var subs = state.subs.slice().sort(function (a, b) { return a.next < b.next ? -1 : 1; });
      return '<section class="hero"><div><h1>' + esc(t('hello')) + '</h1><p>' + esc(t('home_sub')) + '</p></div>' +
        '<form class="paybar" data-form="quick">' + ic.requests + '<input name="link" type="url" inputmode="url" dir="ltr" aria-label="' + esc(t('f_link')) + '" placeholder="' + esc(t('pay_placeholder')) + '"><button class="btn">' + esc(t('pay_btn')) + '</button></form></section>' +
        '<section class="stats"><div class="stat"><b>' + num(open.length) + '</b><span>' + esc(t('stat_open')) + '</span></div><div class="stat"><b>' + num(activeSubs.length) + '</b><span>' + esc(t('stat_subs')) + '</span></div><div class="stat"><b>' + esc(monthlyTotals()) + '</b><span>' + esc(t('stat_monthly')) + '</span></div></section>' +
        '<section><div class="section-head"><h2>' + esc(t('attention')) + '</h2></div><div class="card flush">' + (attention.length ? '<ul class="list">' + attention.join('') + '</ul>' : '<p class="empty">' + esc(t('nothing_attention')) + '</p>') + '</div></section>' +
        '<section><div class="section-head"><h2>' + esc(t('your_subs')) + '</h2><a class="btn text" href="#/subs">' + esc(t('see_all')) + '</a></div>' + (subs.length ? '<div class="passes">' + subs.map(pass).join('') + '</div>' : '<div class="card empty">' + esc(t('no_subs')) + '</div>') + '</section>' +
        '<section><div class="section-head"><h2>' + esc(t('recent')) + '</h2><a class="btn text" href="#/activity">' + esc(t('see_all')) + '</a></div><div class="card flush">' + (state.log.length ? '<ul class="list">' + state.log.slice(0, 4).map(logRow).join('') + '</ul>' : '<p class="empty">' + esc(t('no_activity')) + '</p>') + '</div></section>' +
        '<p class="fine">' + esc(t('availability')) + '</p>';
    },

    requests: function () {
      var filters = { all: function () { return true; }, open: function (r) { return OPEN.indexOf(r.status) > -1; }, quote: function (r) { return r.status === 'quote'; }, done: function (r) { return r.status === 'completed'; }, closed: function (r) { return r.status === 'closed'; } };
      var list = state.requests.filter(filters[ui.reqFilter]);
      return head(t('requests_title'), t('requests_sub'), newBtn(t('new_request'))) +
        '<div class="chips" role="group">' + Object.keys(filters).map(function (f) { return '<button class="chip" data-action="filter-req" data-f="' + f + '" aria-pressed="' + (ui.reqFilter === f) + '">' + esc(t('f_' + f)) + ' · ' + num(state.requests.filter(filters[f]).length) + '</button>'; }).join('') + '</div>' +
        '<div class="card flush">' + (list.length ? '<ul class="list">' + list.map(requestRow).join('') + '</ul>' : '<p class="empty">' + esc(t('no_requests')) + '</p>') + '</div>';
    },

    subs: function () {
      var subs = state.subs.slice().sort(function (a, b) { return (a.status === 'paused') - (b.status === 'paused') || (a.next < b.next ? -1 : 1); });
      return head(t('subs_title'), t('subs_sub'), '<button class="btn" data-action="add-sub">' + ic.plus + esc(t('add_sub')) + '</button>') +
        '<section class="stats"><div class="stat"><b>' + num(state.subs.filter(function (s) { return s.status === 'active'; }).length) + '</b><span>' + esc(t('stat_subs')) + '</span></div><div class="stat" style="grid-column:span 2"><b>' + esc(monthlyTotals()) + '</b><span>' + esc(t('stat_monthly')) + '</span></div></section>' +
        (subs.length ? '<div class="pass-grid">' + subs.map(pass).join('') + '</div>' : '<div class="card empty">' + esc(t('no_subs')) + '</div>');
    },

    games: function () {
      var tiles = [['in-game', 'games', 'svc_in_game'], ['steam', 'card', 'svc_steam'], ['gift-cards', 'gift', 'svc_gift_cards']];
      var list = state.requests.filter(function (r) { var s = service(r.service); return s && GAME_CATS.indexOf(s.category) > -1; });
      return head(t('games_title'), t('games_sub')) +
        '<div class="tiles">' + tiles.map(function (x) { return '<div class="card tile"><span class="tile-icon">' + ic[x[1]] + '</span><h3>' + esc(t(x[2])) + '</h3><p>' + esc(t(x[2] + '_d')) + '</p><button class="btn tonal" data-action="new-request" data-service="' + x[0] + '">' + esc(t('start_request')) + '</button></div>'; }).join('') + '</div>' +
        '<section><div class="section-head"><h2>' + esc(t('games_recent')) + '</h2></div><div class="card flush">' + (list.length ? '<ul class="list">' + list.map(requestRow).join('') + '</ul>' : '<p class="empty">' + esc(t('no_requests')) + '</p>') + '</div></section>' +
        '<p class="fine">' + esc(t('availability')) + '</p>';
    },

    activity: function () {
      return head(t('activity_title'), t('activity_sub')) +
        '<label class="search">' + ic.search + '<input id="act-q" type="search" value="' + esc(ui.actQuery) + '" placeholder="' + esc(t('search')) + '" aria-label="' + esc(t('search')) + '"></label>' +
        '<div class="card flush" id="act-list">' + activityList() + '</div>';
    },

    settings: function () {
      var s = state.settings;
      var opt = function (v, label, cur) { return '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(label) + '</option>'; };
      return head(t('settings_title')) +
        '<div class="card flush">' +
        '<label class="setting"><div><h3>' + esc(t('language')) + '</h3></div><select data-set="lang">' + LANGS.map(function (l) { return opt(l.id, l.name, state.lang); }).join('') + '</select></label>' +
        '<label class="setting"><div><h3>' + esc(t('theme')) + '</h3></div><select data-set="theme">' + ['system', 'light', 'dark'].map(function (v) { return opt(v, t('theme_' + v), state.theme); }).join('') + '</select></label>' +
        '</div><div class="card flush">' +
        '<label class="setting"><div><h3>' + esc(t('contact_method')) + '</h3></div><select data-set="method">' + ['Email', 'Telegram', 'WhatsApp'].map(function (v) { return opt(v, v, s.method); }).join('') + '</select></label>' +
        '<label class="setting"><div><h3>' + esc(t('contact_value')) + '</h3></div><input type="text" dir="ltr" data-set="contact" value="' + esc(s.contact) + '" autocomplete="off"></label>' +
        '<label class="setting"><div><h3>' + esc(t('notify_quote')) + '</h3></div><input class="switch" type="checkbox" role="switch" data-set="notifyQuote"' + (s.notifyQuote ? ' checked' : '') + '></label>' +
        '<label class="setting"><div><h3>' + esc(t('notify_renewal')) + '</h3></div><input class="switch" type="checkbox" role="switch" data-set="notifyRenewal"' + (s.notifyRenewal ? ' checked' : '') + '></label>' +
        '</div><div class="card flush"><div class="setting"><div class="me"><span class="avatar">' + esc(myInitials()) + '</span><div><h3>' + esc(myName()) + '</h3><p class="muted"><span>' + esc(t('role_' + (me.role || '').toLowerCase())) + '</span> · <span class="ltr">' + esc(me.masked) + '</span></p></div></div><button class="btn outlined" data-action="logout">' + esc(t('log_out')) + '</button></div></div>' +
        '<div class="card flush"><div class="setting"><div><h3>' + esc(t('reset')) + '</h3><p class="muted">' + esc(t('reset_desc')) + '</p></div><button class="btn outlined danger" data-action="reset">' + esc(t('reset')) + '</button></div></div>';
    }
  };

  function activityList() {
    var q = ui.actQuery.trim().toLowerCase();
    var items = state.log.filter(function (e) { return !q || (e.name + ' ' + (e.ref || '') + ' ' + t('log_' + e.k)).toLowerCase().indexOf(q) > -1; });
    if (!items.length) return '<p class="empty">' + esc(t(q ? 'no_results' : 'no_activity')) + '</p>';
    var out = '', last = '';
    items.forEach(function (e) {
      var label = date(e.ts, { month: 'long', year: 'numeric' });
      if (label !== last) { out += (last ? '</ul>' : '') + '<h2 class="group-label">' + esc(label) + '</h2><ul class="list">'; last = label; }
      out += logRow(e);
    });
    return out + '</ul>';
  }

  /* ---------- dialogs ---------- */
  var dlg;
  function openDialog(title, body) {
    dlg.innerHTML = '<div class="dlg"><div class="dlg-head"><h2>' + esc(title) + '</h2><button class="icon-btn" data-action="close-dlg" aria-label="' + esc(t('close')) + '">' + ic.close + '</button></div>' + body + '</div>';
    if (!dlg.open) dlg.showModal();
  }
  function field(label, control, optional, errKey) {
    return '<label class="field"><span>' + esc(label) + (optional ? ' <em>(' + esc(t('optional')) + ')</em>' : '') + '</span>' + control + (errKey ? '<span class="err" hidden>' + esc(t(errKey)) + '</span>' : '') + '</label>';
  }
  function serviceOptions(sel, cats) {
    var cur = '', out = '<option value="">' + esc(t('f_service_other')) + '</option>';
    P.services.filter(function (s) { return !cats || cats.indexOf(s.category) > -1; }).forEach(function (s) {
      if (s.category !== cur) { out += (cur ? '</optgroup>' : '') + '<optgroup label="' + esc(t('cat_' + s.category)) + '">'; cur = s.category; }
      out += '<option value="' + esc(s.slug) + '"' + (s.slug === sel ? ' selected' : '') + '>' + esc(s.name) + '</option>';
    });
    return out + (cur ? '</optgroup>' : '');
  }
  // Sign-in fields follow each platform's own login screen (P.logins, built
  // from src/data.mjs). Passwords are never saved; only the account name is.
  function loginKey(slug, account) {
    var L = P.logins || {};
    if (account && L[account]) return account;
    return L[slug] ? slug : 'other';
  }
  function loginBox(slug, account) {
    var def = (P.logins || {})[loginKey(slug, account)] || { fields: [] };
    var title = def.fields.length ? (def.name ? t('lg_title', { name: def.name }) : t('lg_title_any')) : t('lg_none');
    var html = '<div class="login-head">' + ic.lock + '<h3>' + esc(title) + '</h3></div>';
    def.fields.forEach(function (f, i) {
      var pw = f[1] === 'password', name = 'lg_' + i;
      var input = '<input name="' + name + '" type="' + (pw ? 'password' : f[1] === 'email' ? 'email' : 'text') + '" dir="ltr" autocomplete="' + (pw ? 'new-password' : 'off') + '" autocapitalize="off" spellcheck="false" data-login="' + esc(f[0]) + '"' + (f[2] ? '' : ' data-required="1"') + (pw ? ' data-secret="1"' : '') + '>';
      if (pw) input = '<span class="pw-field">' + input + '<button type="button" class="pw-toggle" data-action="toggle-pw" aria-pressed="false" aria-label="' + esc(t('show_pw')) + '">' + ic.eye + '</button></span>';
      html += field(t('lg_' + f[0]), input, !!f[2], 'f_required');
    });
    if (def.note) html += '<p class="fine">' + esc(t('lg_' + def.note)) + '</p>';
    if (def.fields.length) html += '<p class="login-safety">' + ic.shield + '<span>' + esc(t('lg_safety')) + '</span></p>';
    return html;
  }
  function requestDialog(pre) {
    pre = pre || {};
    openDialog(t('new_request'), '<form class="dlg" style="padding:0" data-form="request" novalidate>' +
      field(t('f_service'), '<select name="service">' + serviceOptions(pre.service) + '</select>') +
      '<div class="login-box" data-login-box aria-live="polite">' + loginBox(pre.service, pre.account) + '</div>' +
      field(t('f_note'), '<textarea name="details" placeholder="' + esc(t('f_details_ph')) + '">' + esc(pre.details || '') + '</textarea>', false, 'f_note_err') +
      '<input type="hidden" name="sub" value="' + esc(pre.sub || '') + '">' +
      '<p class="fine">' + esc(t('accept_note')) + ' ' + esc(t('availability')) + '</p>' +
      '<div class="dlg-actions"><button type="button" class="btn text" data-action="close-dlg">' + esc(t('cancel')) + '</button><button class="btn">' + esc(t('submit')) + '</button></div></form>');
  }
  function requestDetail(ref) {
    var r = state.requests.filter(function (x) { return x.ref === ref; })[0];
    if (!r) return;
    var order = ['received', 'review', 'quote', 'completed'];
    var pos = { received: 0, review: 1, info: 1, quote: 2, accepted: 2, completed: 3, closed: -1 }[r.status];
    var timeline = r.status === 'closed' ? '' : '<ol class="timeline">' + order.map(function (st, i) {
      var label = i === pos ? r.status : st;
      return '<li class="' + (i < pos || r.status === 'completed' ? 'done' : i === pos ? 'now' : '') + '">' + esc(t('st_' + label)) + '</li>';
    }).join('') + '</ol>';
    var safe = /^https?:\/\//i.test(r.link);
    var actions = '<button class="btn text" data-action="close-dlg">' + esc(t('close')) + '</button>';
    if (r.status === 'quote') actions = '<button class="btn outlined" data-action="decline-quote" data-ref="' + esc(r.ref) + '">' + esc(t('decline')) + '</button><button class="btn" data-action="accept-quote" data-ref="' + esc(r.ref) + '">' + esc(t('accept')) + '</button>';
    openDialog(reqName(r), '<div>' + statusChip(r.status) + '</div>' +
      (r.quote && r.status !== 'closed' ? '<div class="quote-box"><span>' + esc(t('d_quote')) + '</span><b>' + esc(money(r.quote.amount, r.quote.cur)) + '</b></div>' : '') +
      '<dl class="kv"><dt>' + esc(t('d_ref')) + '</dt><dd class="ltr">' + esc(r.ref) + '</dd>' + (r.type ? '<dt>' + esc(t('d_type')) + '</dt><dd>' + esc(t('type_' + r.type)) + '</dd>' : '') + '<dt>' + esc(t('d_created')) + '</dt><dd>' + esc(date(r.created)) + '</dd>' +
      (r.account ? '<dt>' + esc(t('d_account')) + '</dt><dd class="ltr">' + esc(r.account) + '</dd>' : '') +
      (r.link ? '<dt>' + esc(t('f_link')) + '</dt><dd class="ltr">' + (safe ? '<a href="' + esc(r.link) + '" target="_blank" rel="noopener noreferrer">' + esc(r.link) + '</a>' : esc(r.link)) + '</dd>' : '') +
      (r.details ? '<dt>' + esc(t('f_note').split(/[:：]/)[0]) + '</dt><dd>' + esc(r.details) + '</dd>' : '') +
      (r.contact ? '<dt>' + esc(t('d_contact')) + '</dt><dd class="ltr">' + esc((r.method ? r.method + ': ' : '') + r.contact) + '</dd>' : '') + '</dl>' + timeline +
      (['received', 'review', 'info'].indexOf(r.status) > -1 ? '<form class="admin-box" data-form="quote" data-ref="' + esc(r.ref) + '" novalidate><div class="grid-2">' +
        field(t('quote_amount'), '<input name="amount" type="number" inputmode="decimal" min="0" step="0.01" dir="ltr">', false, 's_amount_err') +
        field(t('s_currency'), '<select name="cur">' + CURRENCIES.map(function (c) { return '<option>' + c + '</option>'; }).join('') + '</select>') +
        '</div><button class="btn">' + esc(t('send_quote')) + '</button></form>' : '') +
      (r.status === 'accepted' ? '<div class="admin-box"><button class="btn" data-action="mark-completed" data-ref="' + esc(r.ref) + '">' + esc(t('mark_completed')) + '</button></div>' : '') +
      (r.status === 'quote' ? '<p class="fine">' + esc(t('accept_note')) + '</p>' : r.status === 'accepted' && P.demo ? '<p class="fine">' + esc(t('accepted_note')) + '</p>' : '') +
      '<div class="dlg-actions">' + actions + '</div>');
  }
  function subDialog() {
    var opts = function (list, fn) { return list.map(function (v) { return '<option value="' + v + '">' + esc(fn(v)) + '</option>'; }).join(''); };
    openDialog(t('add_sub'), '<form class="dlg" style="padding:0" data-form="sub" novalidate>' +
      field(t('f_service'), '<select name="service">' + serviceOptions('', ['subscriptions']) + '</select>') +
      '<div data-custom>' + field(t('s_custom'), '<input name="name" type="text">', false, 's_name_err') + '</div>' +
      field(t('s_plan'), '<input name="plan" type="text">', true) +
      '<div class="grid-2">' + field(t('s_amount'), '<input name="amount" type="number" inputmode="decimal" min="0" step="0.01" dir="ltr">', false, 's_amount_err') + field(t('s_currency'), '<select name="cur">' + opts(CURRENCIES, String) + '</select>') + '</div>' +
      '<div class="grid-2">' + field(t('s_cycle'), '<select name="cycle">' + opts(['month', 'year'], function (v) { return t('cycle_' + v); }) + '</select>') + field(t('next_renewal'), '<input name="next" type="date" value="' + iso(Date.now() + 30 * DAY) + '">', false, 's_date_err') + '</div>' +
      '<div class="dlg-actions"><button type="button" class="btn text" data-action="close-dlg">' + esc(t('cancel')) + '</button><button class="btn">' + esc(t('save')) + '</button></div></form>');
  }
  function subDetail(id) {
    var s = state.subs.filter(function (x) { return x.id === id; })[0];
    if (!s) return;
    var d = daysUntil(s.next), paused = s.status === 'paused';
    var chip = paused ? '<span class="status">' + esc(t('paused')) + '</span>' : d < 0 ? '<span class="status s-due">' + esc(t('due')) + '</span>' : '<span class="status s-active">' + esc(t('active')) + '</span>';
    var a = function (action, label, cls) { return '<button class="btn ' + cls + '" data-action="' + action + '" data-id="' + esc(s.id) + '">' + esc(label) + '</button>'; };
    openDialog(s.name, '<div>' + chip + '</div>' +
      '<div class="quote-box"><span>' + esc(t('cycle_' + s.cycle)) + '</span><b>' + esc(money(s.amount, s.cur)) + '</b></div>' +
      '<dl class="kv">' + (s.plan ? '<dt>' + esc(t('s_plan')) + '</dt><dd>' + esc(s.plan) + '</dd>' : '') + '<dt>' + esc(t('next_renewal')) + '</dt><dd>' + esc(date(parseDay(s.next))) + (paused ? '' : ' · ' + esc(rel(d))) + '</dd></dl>' +
      (s.pendingRef ? '<p class="fine">' + t('renew_requested', { ref: '<span class="ltr">' + esc(s.pendingRef) + '</span>' }) + '</p>' : '') +
      '<div class="dlg-actions">' + a('remove-sub', t('remove'), 'text danger') + a(paused ? 'resume-sub' : 'pause-sub', t(paused ? 'resume' : 'pause'), 'text') +
      (paused ? '' : a('renewed-sub', t('mark_renewed'), 'outlined') + (s.pendingRef ? '' : a('renew-sub', t('ask_renew'), ''))) + '</div>');
  }

  /* ---------- render ---------- */
  function applyChrome() {
    var l = lang(), root = document.documentElement;
    root.lang = l.id; root.dir = l.dir;
    var dark = state.theme === 'dark' || (state.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    root.dataset.theme = dark ? 'dark' : 'light';
    return dark;
  }
  function render() {
    var dark = applyChrome(), view = route(), l = lang();
    document.title = t('nav_' + view) + ' — Paychi';
    var navItem = function (v) { return '<a href="#/' + v + '"' + (v === view ? ' aria-current="page"' : '') + '>' + ic[v] + '<span>' + esc(t('nav_' + v)) + '</span></a>'; };
    $('#app').innerHTML =
      '<header class="top"><a class="brand" href="#/home" aria-label="Paychi">' + brandMark + '<b>Paychi</b></a><div class="top-actions">' +
      '<button class="icon-btn lang-btn" data-action="lang-menu" aria-haspopup="menu" aria-expanded="' + ui.menu + '" aria-label="' + esc(t('language')) + '">' + ic.globe + '<span>' + esc(l.name) + '</span></button>' +
      '<button class="icon-btn" data-action="theme" aria-label="' + esc(t('theme')) + '">' + (dark ? ic.sun : ic.moon) + '</button>' +
      '<a class="icon-btn" href="#/settings" aria-label="' + esc(t('nav_settings')) + '">' + ic.settings + '</a>' +
      '<a class="avatar" href="#/settings" title="' + esc(myName()) + '" aria-label="' + esc(t('account') + ': ' + myName()) + '">' + esc(myInitials()) + '</a>' +
      (ui.menu ? '<div class="menu" role="menu">' + LANGS.map(function (x) { return '<button role="menuitemradio" aria-checked="' + (x.id === l.id) + '" data-action="set-lang" data-lang="' + x.id + '" lang="' + x.id + '">' + esc(x.name) + (x.id === l.id ? ic.check : '') + '</button>'; }).join('') + '</div>' : '') +
      '</div></header>' +
      (P.demo ? '<p class="demo">' + esc(t('demo')) + '</p>' : '') +
      '<div class="shell"><nav class="rail" aria-label="' + esc(t('menu')) + '">' + VIEWS.slice(0, 5).map(navItem).join('') +
      '<a class="back" href="index.html"><span class="flip">' + ic.arrow + '</span><span>' + esc(t('back_site')) + '</span></a></nav>' +
      '<main id="view" tabindex="-1"><div class="page">' + views[view]() + '</div></main></div>' +
      (view === 'settings' ? '' : '<button class="fab" data-action="new-request">' + ic.plus + esc(t('new_request')) + '</button>');
  }
  function commit() { save(); render(); }

  /* ---------- actions ---------- */
  function findReq(ref) { return state.requests.filter(function (r) { return r.ref === ref; })[0]; }
  function findSub(id) { return state.subs.filter(function (s) { return s.id === id; })[0]; }
  function advance(s) {
    var d = parseDay(s.next), today = new Date();
    do { if (s.cycle === 'year') d.setFullYear(d.getFullYear() + 1); else d.setMonth(d.getMonth() + 1); } while (d <= today);
    s.next = iso(d);
  }
  var actions = {
    'lang-menu': function () { ui.menu = !ui.menu; render(); var f = $('.menu [aria-checked="true"]'); if (f) f.focus(); },
    'set-lang': function (el) { state.lang = el.dataset.lang; ui.menu = false; commit(); $('.lang-btn').focus(); },
    theme: function () { state.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; commit(); },
    'close-dlg': function () { dlg.close(); },
    'toggle-pw': function (el) {
      var input = el.parentNode.querySelector('input'), show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      el.setAttribute('aria-pressed', String(show));
      el.setAttribute('aria-label', t(show ? 'hide_pw' : 'show_pw'));
    },
    'new-request': function (el) { requestDialog({ service: el.dataset.service }); },
    'open-request': function (el) { requestDetail(el.dataset.ref); },
    'filter-req': function (el) { ui.reqFilter = el.dataset.f; render(); },
    // TODO: accepting or declining should call the backend; here it only updates local state.
    'accept-quote': function (el) { var r = findReq(el.dataset.ref); r.status = 'accepted'; log('accepted', reqName(r), { ref: r.ref, amount: r.quote.amount, cur: r.quote.cur }); commit(); requestDetail(r.ref); },
    'mark-completed': function (el) { var r = findReq(el.dataset.ref); r.status = 'completed'; log('completed', reqName(r), { ref: r.ref, amount: r.quote && r.quote.amount, cur: r.quote && r.quote.cur }); commit(); requestDetail(r.ref); },
    'decline-quote': function (el) { var r = findReq(el.dataset.ref); r.status = 'closed'; log('declined', reqName(r), { ref: r.ref }); dlg.close(); commit(); },
    'add-sub': function () { subDialog(); },
    'open-sub': function (el) { subDetail(el.dataset.id); },
    'pause-sub': function (el) { var s = findSub(el.dataset.id); s.status = 'paused'; log('sub_paused', s.name); commit(); subDetail(s.id); },
    'resume-sub': function (el) { var s = findSub(el.dataset.id); s.status = 'active'; log('sub_resumed', s.name); commit(); subDetail(s.id); },
    'renewed-sub': function (el) { var s = findSub(el.dataset.id); advance(s); delete s.pendingRef; log('sub_renewed', s.name); commit(); subDetail(s.id); },
    'remove-sub': function (el) {
      var s = findSub(el.dataset.id);
      if (!confirm(t('confirm_remove', { name: s.name }))) return;
      state.subs = state.subs.filter(function (x) { return x !== s; }); log('sub_removed', s.name); dlg.close(); commit();
    },
    'renew-sub': function (el) { var s = findSub(el.dataset.id); requestDialog({ service: s.service, type: 'purchase', details: [s.name, s.plan, t('cycle_' + s.cycle)].filter(Boolean).join(' · '), sub: s.id }); },
    logout: function () { try { localStorage.removeItem('paychi:session'); } catch (e) {} location.href = 'login.html'; },
    reset: function () { if (!confirm(t('reset_confirm'))) return; var keep = { lang: state.lang, theme: state.theme }; state = Object.assign(seed(), keep); commit(); }
  };

  function invalid(input, bad) {
    input.setAttribute('aria-invalid', String(bad));
    var err = input.parentNode.querySelector('.err'); if (err) err.hidden = !bad;
    return bad;
  }
  var forms = {
    quick: function (f) { requestDialog({ details: f.link.value.trim() }); },
    request: function (f) {
      var bad = Array.prototype.filter.call(f.querySelectorAll('[data-required]'), function (i) { return invalid(i, !i.value.trim()); });
      if (invalid(f.details, !f.details.value.trim())) bad.push(f.details);
      if (bad.length) { bad[0].focus(); return; }
      var account = '';
      Array.prototype.forEach.call(f.querySelectorAll('[data-login]:not([data-secret])'), function (i) { if (!account && i.value.trim()) account = i.value.trim(); });
      // TODO: send the request, including the login, to the backend over HTTPS
      // and use the reference it returns. Only the account name is kept here.
      var r = { ref: Store.nextRef(), service: f.service.value, account: account, details: f.details.value.trim(), status: 'received', created: Date.now() };
      Array.prototype.forEach.call(f.querySelectorAll('[data-login]'), function (i) { i.value = ''; });
      state.requests.unshift(r);
      log('submitted', reqName(r), { ref: r.ref });
      var s = findSub(f.sub.value); if (s) s.pendingRef = r.ref;
      dlg.close(); commit(); toast(t('submitted_toast', { ref: r.ref }));
    },
    quote: function (f) {
      var amount = parseFloat(f.amount.value);
      if (invalid(f.amount, !(amount > 0))) { f.amount.focus(); return; }
      var r = findReq(f.dataset.ref);
      r.quote = { amount: amount, cur: f.cur.value }; r.status = 'quote';
      log('quote', reqName(r), { ref: r.ref, amount: amount, cur: f.cur.value });
      commit(); requestDetail(r.ref);
    },
    sub: function (f) {
      var svc = service(f.service.value), name = svc ? svc.name : f.name.value.trim(), amount = parseFloat(f.amount.value);
      var bad = [!svc && invalid(f.name, !name), invalid(f.amount, !(amount > 0)), invalid(f.next, !f.next.value)];
      if (bad.some(Boolean)) { var el = f.querySelector('[aria-invalid="true"]'); if (el) el.focus(); return; }
      state.subs.push({ id: 's' + Date.now(), tone: state.subs.length, service: f.service.value, name: name, plan: f.plan.value.trim(), amount: amount, cur: f.cur.value, cycle: f.cycle.value, next: f.next.value, status: 'active' });
      log('sub_added', name);
      dlg.close(); commit();
    }
  };

  /* ---------- events ---------- */
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-action]');
    if (ui.menu && !(el && /lang/.test(el.dataset.action))) { ui.menu = false; render(); }
    if (el && actions[el.dataset.action]) actions[el.dataset.action](el);
  });
  document.addEventListener('submit', function (e) {
    var f = e.target.closest('[data-form]');
    if (!f) return;
    e.preventDefault();
    forms[f.dataset.form](f);
  });
  document.addEventListener('input', function (e) {
    if (e.target.id === 'act-q') { ui.actQuery = e.target.value; $('#act-list').innerHTML = activityList(); }
  });
  document.addEventListener('change', function (e) {
    var el = e.target, key = el.dataset.set;
    if (el.name === 'service' && el.form) {
      var box = el.form.querySelector('[data-login-box]'); if (box) box.innerHTML = loginBox(el.value);
      var custom = el.form.querySelector('[data-custom]'); if (custom) custom.hidden = !!svc;
    }
    if (!key) return;
    if (key === 'lang' || key === 'theme') { state[key] = el.value; commit(); $('[data-set="' + key + '"]').focus(); return; }
    state.settings[key] = el.type === 'checkbox' ? el.checked : el.value;
    save(); toast(t('saved'));
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && ui.menu) { ui.menu = false; render(); $('.lang-btn').focus(); } });
  window.addEventListener('hashchange', function () { ui.menu = false; render(); window.scrollTo(0, 0); $('#view').focus({ preventScroll: true }); });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () { if (state.theme === 'system') render(); });

  dlg = $('#dlg');
  dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
  save();
  render();
})();
