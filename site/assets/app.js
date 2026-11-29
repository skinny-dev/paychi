(function () {
  var P = window.PAYCHI || { demo: true, services: [] };
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var store = {
    get: function (k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };
  var hash = function () { return decodeURIComponent((location.hash || '').slice(1)); };

  $$('[data-year]').forEach(function (el) { el.textContent = new Date().getFullYear(); });

  /* Navigation: services menu, mobile drawer, account menu */
  var closeAll = function (except) {
    $$('.nav-dd-btn[aria-expanded="true"], .avatar-btn[aria-expanded="true"]').forEach(function (btn) {
      if (btn === except || btn.classList.contains('menu-btn')) return;
      btn.setAttribute('aria-expanded', 'false');
      var panel = document.getElementById(btn.getAttribute('aria-controls'));
      if (panel) panel.hidden = true;
    });
  };
  $$('.nav-dd-btn, .avatar-btn').forEach(function (btn) {
    var panel = document.getElementById(btn.getAttribute('aria-controls'));
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = btn.getAttribute('aria-expanded') !== 'true';
      closeAll(btn);
      btn.setAttribute('aria-expanded', String(open));
      panel.hidden = !open;
    });
  });
  document.addEventListener('click', function (e) { if (!e.target.closest('.nav-panel, .profile-menu')) closeAll(); });

  var menuBtn = $('.menu-btn');
  var setMenu = function (open) {
    var header = $('.site-header');
    if (open && header) document.documentElement.style.setProperty('--drawer-top', Math.max(0, header.getBoundingClientRect().bottom) + 'px');
    document.body.classList.toggle('menu-open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  };
  if (menuBtn) {
    menuBtn.addEventListener('click', function () { setMenu(!document.body.classList.contains('menu-open')); });
    window.matchMedia('(min-width: 861px)').addEventListener('change', function (m) { if (m.matches) setMenu(false); });
  }
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var open = $('.nav-dd-btn[aria-expanded="true"], .avatar-btn[aria-expanded="true"]');
    if (open) { closeAll(); open.focus(); return; }
    if (menuBtn && document.body.classList.contains('menu-open')) { setMenu(false); menuBtn.focus(); }
  });

  /* Session and shared requests (assets/store.js). TODO: replace with a
     server session (httpOnly cookie) and API calls once the backend exists. */
  var Store = window.PaychiStore, team = P.team || [];
  var STATUS = { received: 'Received', review: 'In review', info: 'Needs info', quote: 'Quote ready', accepted: 'Accepted', completed: 'Completed', closed: 'Closed' };
  var OPEN = ['received', 'review', 'info', 'quote', 'accepted'];
  var personIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  var getSession = function () { return Store.session(team); };
  var initials = function (name) { return name.split(/\s+/).map(function (w) { return w.charAt(0); }).join('').slice(0, 2).toUpperCase(); };
  var showSession = function () {
    var s = getSession();
    $$('[data-profile]').forEach(function (el) { el.hidden = !s; });
    $$('[data-login-link]').forEach(function (el) { el.hidden = !!s; });
    $$('[data-admin-only]').forEach(function (el) { el.hidden = !(s && s.admin); });
    $$('[data-team-link]').forEach(function (a) {
      a.hidden = !!s && !s.admin;
      a.textContent = s ? 'Dashboard' : 'Log in';
      a.href = (P.base || '') + (s ? 'dashboard.html' : 'login.html');
    });
    // Badge: quotes waiting for this person's answer.
    var waiting = Store.mine(s).filter(function (r) { return r.status === 'quote'; }).length;
    $$('[data-req-badge]').forEach(function (b) { b.hidden = !waiting; b.textContent = waiting; b.title = waiting + ' quote' + (waiting > 1 ? 's' : '') + ' to review'; });
    if (!s) return;
    $$('[data-profile-initials]').forEach(function (el) { if (s.admin) el.textContent = initials(s.name); else el.innerHTML = personIcon; });
    $$('[data-profile-name]').forEach(function (el) { el.textContent = s.admin ? s.name : 'Your account'; });
    $$('[data-profile-meta]').forEach(function (el) { el.textContent = (s.admin ? s.role + ' · ' : '') + s.masked; });
  };
  $$('[data-logout]').forEach(function (b) {
    b.addEventListener('click', function () {
      Store.clearSession();
      if ($('#login-form') || $('#rq-in')) location.reload(); else { closeAll(); showSession(); }
    });
  });
  window.addEventListener('storage', function (e) { if (e.key === 'paychi:requests' || e.key === 'paychi:session') showSession(); });
  showSession();

  /* Log in: mobile number, then a code. Team numbers also get the dashboard. */
  var lform = $('#login-form');
  if (lform) {
    var phoneIn = $('#l-phone'), codeIn = $('#l-code'), pending = null;
    var setErr = function (input, msg) {
      var el = $('[data-error-for="' + input.id + '"]');
      if (msg) el.textContent = msg;
      el.classList.toggle('show', !!msg);
      input.setAttribute('aria-invalid', String(!!msg));
      if (msg) input.focus();
    };
    var step = function (name) {
      $$('[data-login-step]').forEach(function (el) { el.hidden = el.dataset.loginStep !== name; });
      (name === 'code' ? codeIn : phoneIn).focus();
    };
    var norm = function (v) {
      var d = String(v).replace(/\D/g, '');
      if (d.indexOf('00') === 0) d = d.slice(2);
      if (d.length === 11 && d.charAt(0) === '0') d = '98' + d.slice(1);
      if (d.length === 10 && d.charAt(0) === '9') d = '98' + d;
      return d;
    };
    var sha256 = function (text) {
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (buf) {
        return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      });
    };
    var done = function () {
      var s = getSession(), next = new URLSearchParams(location.search).get('next');
      if (next === 'dashboard' && s.admin) { location.href = 'dashboard.html'; return; }
      if (next === 'requests' || (next === 'dashboard' && !s.admin)) { location.href = 'requests.html'; return; }
      lform.hidden = true; $('#login-done').hidden = false; showSession();
    };
    if (getSession()) { lform.hidden = true; $('#login-done').hidden = false; }
    lform.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!$('[data-login-step="code"]').hidden) {
        if (!/^\d{6}$/.test(codeIn.value.trim())) { setErr(codeIn, 'Enter the 6-digit code.'); return; }
        // TODO: verify the code on the server. In demo mode any 6 digits pass.
        Store.setSession({ h: pending.h, phone: pending.d, masked: pending.masked, at: Date.now() });
        Store.claim(pending.h);
        done();
        return;
      }
      var d = norm(phoneIn.value);
      if (d.length < 10 || d.length > 15) { setErr(phoneIn, 'Enter your mobile number with its country code, like +98 912 345 6789.'); return; }
      if (!window.crypto || !crypto.subtle) { setErr(phoneIn, 'Open this page over HTTPS to log in.'); return; }
      sha256(d).then(function (h) {
        // TODO: ask the server to text a one-time code to this number.
        pending = { h: h, d: d, masked: '+' + d.slice(0, 2) + ' ' + d.slice(2, 5) + ' ••• ' + d.slice(-4) };
        setErr(phoneIn, '');
        $('#l-masked').textContent = pending.masked;
        codeIn.value = '';
        step('code');
      });
    });
    $('[data-login-back]').addEventListener('click', function () { setErr(codeIn, ''); step('phone'); });
    codeIn.addEventListener('input', function () { codeIn.value = codeIn.value.replace(/\D/g, '').slice(0, 6); });
  }

  /* Your requests: the same list the team works from in the dashboard */
  var rqIn = $('#rq-in');
  if (rqIn) {
    var LOGOS = window.PAYCHI_LOGOS || {}, filter = 'all', dlg = $('#rq-dialog');
    var logoFor = function (r) {
      var n = (r.name || '').toLowerCase(), best = '';
      Object.keys(LOGOS).forEach(function (k) { if (n.indexOf(k) === 0 && k.length > best.length) best = k; });
      return best ? LOGOS[best] : '';
    };
    var hostOf = function (v) { try { return new URL(v).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
    var nameOf = function (r) { return r.name || hostOf(r.link) || 'Request'; };
    var money = function (q) { return new Intl.NumberFormat('en-US', { style: 'currency', currency: q.cur || 'USD' }).format(q.amount); };
    var day = function (ts, long) { return new Intl.DateTimeFormat('en-GB', long ? { day: 'numeric', month: 'long', year: 'numeric' } : { day: 'numeric', month: 'short' }).format(new Date(ts)); };
    var el = function (tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    var icon = function (r) {
      var box = el('span', 'rq-logo'), src = logoFor(r);
      if (src) { var img = el('img'); img.src = src; img.alt = ''; box.appendChild(img); box.classList.add('has-logo'); }
      else if (r.link && !r.service) box.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3.3-3.3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0L5 13.3A4 4 0 0 0 10.7 19l1-1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
      else box.textContent = nameOf(r).charAt(0).toUpperCase();
      return box;
    };
    var chip = function (st) { return el('span', 'status s-' + st, STATUS[st] || st); };
    var FILTERS = [['all', 'All', function () { return true; }], ['open', 'Open', function (r) { return OPEN.indexOf(r.status) > -1; }], ['quote', 'Quote ready', function (r) { return r.status === 'quote'; }], ['done', 'Completed', function (r) { return r.status === 'completed'; }], ['closed', 'Closed', function (r) { return r.status === 'closed'; }]];

    var render = function () {
      var s = getSession(), mine = Store.mine(s);
      $('#rq-out').hidden = !!s;
      // Signed out: still show what was sent from this browser, under the login prompt.
      rqIn.hidden = !s && !mine.length;
      $('#rq-local').hidden = !!s || !mine.length;
      var bar = $('#rq-filters'); bar.innerHTML = '';
      FILTERS.forEach(function (f) {
        var b = el('button', 'chip', f[1] + ' · ' + mine.filter(f[2]).length);
        b.type = 'button'; b.setAttribute('aria-pressed', String(filter === f[0]));
        b.addEventListener('click', function () { filter = f[0]; render(); });
        bar.appendChild(b);
      });
      var list = $('#rq-list'); list.innerHTML = '';
      var rows = mine.filter(FILTERS.filter(function (f) { return f[0] === filter; })[0][2]);
      if (!rows.length) {
        var empty = el('div', 'rq-empty');
        empty.appendChild(el('p', '', mine.length ? 'Nothing here.' : 'You haven’t sent any requests yet.'));
        var a = el('a', 'btn btn-primary btn-sm', 'Submit a request'); a.href = 'request.html'; empty.appendChild(a);
        list.appendChild(empty);
        return;
      }
      rows.forEach(function (r) {
        var b = el('button', 'rq-row' + (r.status === 'quote' ? ' needs-you' : '')); b.type = 'button';
        b.appendChild(icon(r));
        var main = el('span', 'rq-main');
        main.appendChild(el('strong', '', nameOf(r)));
        main.appendChild(el('span', '', r.status === 'quote' && r.quote ? 'Quote ready: ' + money(r.quote) : (r.details || hostOf(r.link) || '').split('\n')[0]));
        b.appendChild(main);
        var end = el('span', 'rq-end'); end.appendChild(chip(r.status)); end.appendChild(el('small', 'ltr', r.ref + ' · ' + day(r.created)));
        b.appendChild(end);
        b.addEventListener('click', function () { detail(r.ref); });
        list.appendChild(b);
      });
    };

    var detail = function (ref) {
      var r = Store.find(ref); if (!r) return;
      dlg.innerHTML = '';
      var wrap = el('div', 'rq-d');
      var head = el('div', 'rq-d-head'); head.appendChild(icon(r));
      var h = el('h2', '', nameOf(r)); h.id = 'rq-d-title'; head.appendChild(h);
      var x = el('button', 'icon-btn'); x.type = 'button'; x.setAttribute('aria-label', 'Close');
      x.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>';
      x.addEventListener('click', function () { dlg.close(); }); head.appendChild(x);
      wrap.appendChild(head);
      wrap.appendChild(chip(r.status));
      if (r.quote && r.status !== 'closed') {
        var q = el('div', 'rq-quote'); q.appendChild(el('span', '', r.status === 'quote' ? 'Your quote' : 'Quote')); q.appendChild(el('b', '', money(r.quote))); wrap.appendChild(q);
      }
      var dl = el('dl', 'rq-kv');
      [['Reference', r.ref, true], ['Submitted', day(r.created, true)], ['Link', r.link, true], ['Account', r.account, true], ['Note', r.details], ['Contact', r.contact ? r.method + ': ' + r.contact : '', true]].forEach(function (row) {
        if (!row[1]) return;
        dl.appendChild(el('dt', '', row[0]));
        var dd = el('dd', row[2] ? 'ltr' : '', row[1]); dl.appendChild(dd);
      });
      wrap.appendChild(dl);
      var pos = { received: 0, review: 1, info: 1, quote: 2, accepted: 2, completed: 3 }[r.status];
      if (pos != null) {
        var ol = el('ol', 'rq-steps');
        ['Received', 'In review', r.status === 'accepted' ? 'Quote accepted' : 'Quote', 'Completed'].forEach(function (label, i) {
          ol.appendChild(el('li', i < pos || r.status === 'completed' ? 'done' : i === pos ? 'now' : '', label));
        });
        wrap.appendChild(ol);
      }
      var acts = el('div', 'rq-actions');
      if (r.status === 'quote') {
        wrap.appendChild(el('p', 'fine', 'Nothing is charged until you accept. Declining is free.' + (P.demo ? ' Demo: accepting doesn’t take a payment.' : '')));
        var dec = el('button', 'btn btn-secondary', 'Decline'); dec.type = 'button';
        dec.addEventListener('click', function () { Store.update(ref, function (x) { x.status = 'closed'; }); render(); showSession(); detail(ref); });
        var acc = el('button', 'btn btn-primary', 'Accept quote'); acc.type = 'button';
        acc.addEventListener('click', function () { Store.update(ref, function (x) { x.status = 'accepted'; }); render(); showSession(); detail(ref); });
        acts.appendChild(dec); acts.appendChild(acc);
      } else {
        if (r.status === 'accepted') wrap.appendChild(el('p', 'fine', 'Thanks. We’ll pay the service and send you the confirmation.'));
        var close = el('button', 'btn btn-secondary', 'Close'); close.type = 'button';
        close.addEventListener('click', function () { dlg.close(); }); acts.appendChild(close);
      }
      wrap.appendChild(acts);
      dlg.appendChild(wrap);
      if (!dlg.open) dlg.showModal();
    };
    dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
    window.addEventListener('storage', function (e) { if (e.key === 'paychi:requests' && !dlg.open) render(); });
    render();
    if (hash() && Store.find(hash())) detail(hash());
  }

  /* Landing page hero: one box to search a service or paste a link */
  var HOSTS = { 'spotify.com': 'spotify', 'music.apple.com': 'apple-music', 'chatgpt.com': 'chatgpt', 'openai.com': 'chatgpt', 'claude.ai': 'claude', 'claude.com': 'claude', 'anthropic.com': 'claude', 'cursor.com': 'cursor', 'google.com': 'google', 'youtube.com': 'google', 'steampowered.com': 'steam', 'steamcommunity.com': 'steam' };
  var guessService = function (link) {
    var h; try { h = new URL(link).hostname; } catch (e) { return ''; }
    for (var k in HOSTS) if (h === k || h.slice(-k.length - 1) === '.' + k) return HOSTS[k];
    return '';
  };
  var looksLikeLink = function (q) { return /^https?:\/\//i.test(q) || /^[^\s/]+\.[a-z]{2,}(\/\S*)?$/i.test(q); };
  var toLink = function (q) { return /^[a-z][a-z0-9+.-]*:/i.test(q) ? q : 'https://' + q; };
  var hs = $('#hero-search');
  if (hs) {
    var hero = $('#orbit-hero'), input = $('#hs-input'), list = $('#hs-list'), btn = $('#hs-btn'), err = $('#hs-error');
    var popular = window.PAYCHI_POPULAR || [], tiles = $$('.orbit-tile'), options = [], active = -1;
    var linkIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3.3-3.3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0L5 13.3A4 4 0 0 0 10.7 19l1-1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    var plusIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
    var linkHref = function (q) { var l = toLink(q), s = guessService(l); return 'request.html?link=' + encodeURIComponent(l) + (s ? '#' + s : ''); };
    var matches = function (q) {
      q = q.toLowerCase();
      return popular.filter(function (p) { return (p.name + ' ' + p.keys).toLowerCase().indexOf(q) > -1; });
    };
    var setActive = function (i) {
      active = i;
      $$('li', list).forEach(function (li, j) { li.setAttribute('aria-selected', String(j === i)); if (j === i) li.scrollIntoView({ block: 'nearest' }); });
      if (i > -1) input.setAttribute('aria-activedescendant', 'hs-opt-' + i); else input.removeAttribute('aria-activedescendant');
    };
    var close = function () { list.hidden = true; input.setAttribute('aria-expanded', 'false'); setActive(-1); };
    var update = function () {
      var q = input.value.trim(), isLink = looksLikeLink(q), found = q && !isLink ? matches(q) : [];
      err.hidden = true; input.removeAttribute('aria-invalid');
      hero.classList.toggle('is-searching', !!q && !isLink);
      tiles.forEach(function (t) { t.classList.toggle('is-match', found.some(function (p) { return p.name === t.dataset.name; })); });
      btn.textContent = isLink ? 'Pay this link' : 'Start';
      options = [];
      if (isLink) options.push({ label: 'Pay this link', sub: q, href: linkHref(q), icon: linkIcon, color: '#0b57d0' });
      else if (q) {
        found.slice(0, 6).forEach(function (p) { options.push({ label: p.name, sub: 'Start a request', href: p.href, glyph: p.glyph, logo: p.logo, color: p.color }); });
        options.push({ label: 'Request “' + q + '”', sub: 'Not listed', href: 'request.html?item=' + encodeURIComponent(q), icon: plusIcon, color: '#444746' });
      }
      list.innerHTML = '';
      options.forEach(function (o, i) {
        var li = document.createElement('li');
        li.id = 'hs-opt-' + i; li.setAttribute('role', 'option');
        var ic = document.createElement('span'); ic.className = 'sg-icon'; ic.style.setProperty('--c', o.color);
        if (o.icon) ic.innerHTML = o.icon;
        else if (o.logo) { var img = document.createElement('img'); img.src = o.logo; img.alt = ''; ic.appendChild(img); ic.classList.add('has-logo'); }
        else ic.textContent = o.glyph;
        var tx = document.createElement('span'); tx.className = 'sg-text'; tx.textContent = o.label;
        var sm = document.createElement('small'); sm.textContent = o.sub;
        li.appendChild(ic); li.appendChild(tx); li.appendChild(sm);
        li.addEventListener('mousedown', function (e) { e.preventDefault(); location.href = o.href; });
        list.appendChild(li);
      });
      list.hidden = !options.length;
      input.setAttribute('aria-expanded', String(!!options.length));
      setActive(options.length && (isLink || found.length) ? 0 : -1);
    };
    input.addEventListener('input', update);
    input.addEventListener('focus', function () { if (input.value.trim()) update(); });
    input.addEventListener('blur', function () { setTimeout(close, 100); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (list.hidden) { update(); return; }
        e.preventDefault();
        var n = options.length; if (!n) return;
        setActive(((active + (e.key === 'ArrowDown' ? 1 : -1)) % n + n) % n);
      } else if (e.key === 'Escape') { close(); }
    });
    hs.addEventListener('submit', function (e) {
      e.preventDefault();
      var q = input.value.trim();
      if (!q) { input.focus(); return; }
      if (active > -1 && options[active]) { location.href = options[active].href; return; }
      if (/^[a-z][a-z0-9+.-]*:/i.test(q) && !/^https?:\/\/\S+\.\S+/i.test(q)) { err.hidden = false; input.setAttribute('aria-invalid', 'true'); return; }
      location.href = 'request.html?item=' + encodeURIComponent(q);
    });
  }

  /* Services filter */
  var grid = $('#service-grid');
  if (grid) {
    var setFilter = function (id) {
      if (!$('.filter[data-filter="' + id + '"]')) id = 'all';
      $$('.filter').forEach(function (b) {
        var on = b.dataset.filter === id;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      $$('.service-card', grid).forEach(function (c) { c.hidden = id !== 'all' && c.dataset.category !== id; });
    };
    $$('.filter').forEach(function (b) { b.addEventListener('click', function () { setFilter(b.dataset.filter); }); });
    if (hash()) setFilter(hash());
  }

  /* Request form. A request is either a service we've paid for before
     (catalog, with that platform's login fields) or a link. Logins are never
     stored; only catalog ids go into "Requested before". */
  var form = $('#request-form');
  if (form) {
    var R = window.PAYCHI_REQUEST || { catalog: [], logins: {}, text: {} };
    var byId = function (id) { return R.catalog.filter(function (c) { return c.id === id; })[0]; };
    var byName = function (n) { n = (n || '').toLowerCase(); return R.catalog.filter(function (c) { return c.name.toLowerCase() === n; })[0]; };
    var step = 1, mode = 'service', chosen = null;
    var panels = $$('.wizard-panel', form);
    var back = $('#w-back'), next = $('#w-next'), submit = $('#w-submit');
    var linkIn = $('#r-link'), noteIn = $('#r-details'), qIn = $('#svc-q');
    var query = new URLSearchParams(location.search);
    var RECENT = 'paychi:recent';

    var showError = function (id, show) {
      var el = $('[data-error-for="' + id + '"]');
      var input = document.getElementById(id);
      if (el) el.classList.toggle('show', show);
      if (input && input.tagName !== 'FIELDSET') input.setAttribute('aria-invalid', String(show));
      return !show;
    };
    var normLink = function (v) {
      v = v.trim();
      if (v && !/^[a-z][a-z0-9+.-]*:/i.test(v) && /^[^\s/]+\.[a-z]{2,}/i.test(v)) v = 'https://' + v;
      return v;
    };
    var hostOf = function (v) { try { return new URL(v).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
    var logoHtml = function (c) {
      return c.logo ? '<img src="' + c.logo + '" alt="">' : '<b>' + c.mono + '</b>';
    };

    /* --- mode tabs --- */
    var setMode = function (m, focus) {
      mode = m;
      $$('.mode-tab', form).forEach(function (t) {
        var on = t.dataset.mode === m;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        if (on && focus) t.focus();
      });
      $('#mode-service').hidden = m !== 'service';
      $('#mode-link').hidden = m !== 'link';
      $('#r-details-label').textContent = m === 'link' ? 'Note' : 'Note: what should we pay for?';
      $('#r-details-opt').hidden = m !== 'link';
      noteIn.placeholder = m === 'link' ? 'Anything we should know, like the plan or the account to use' : 'e.g. Premium Individual, 1 month';
      $$('.field-error.show', form).forEach(function (e) { e.classList.remove('show'); });
      updateAside();
    };
    $$('.mode-tab', form).forEach(function (t) {
      t.addEventListener('click', function () { setMode(t.dataset.mode); });
      t.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); setMode(mode === 'service' ? 'link' : 'service', true); }
      });
    });
    $$('[data-mode-switch]', form).forEach(function (b) {
      b.addEventListener('click', function () {
        if (qIn.value.trim() && !noteIn.value.trim()) noteIn.value = qIn.value.trim();
        setMode('link'); linkIn.focus();
      });
    });

    /* --- service picker --- */
    var eye = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
    var renderLogin = function () {
      var box = $('#r-login');
      box.hidden = !chosen;
      $('#svc-picker').classList.toggle('is-collapsed', !!chosen);
      $('.svc-head', form).hidden = !!chosen;
      $('#svc-recent-wrap').hidden = !!chosen || !recentIds().length;
      if (!chosen) return;
      var def = R.logins[chosen.login] || R.logins.other || { fields: [] };
      $('#r-login-logo').innerHTML = logoHtml(chosen);
      $('#r-login-title').textContent = !def.fields.length ? chosen.name : chosen.login === 'in-game' ? 'Your game account login' : 'Your ' + (def.name || chosen.name) + ' login';
      $('#r-login-note').textContent = def.note ? R.text[def.note] : '';
      $('#r-login-note').hidden = !def.note;
      $('.login-safety', form).hidden = !def.fields.length;
      var fields = $('#r-login-fields');
      fields.innerHTML = '';
      def.fields.forEach(function (f, i) {
        var id = 'r-lg-' + i, pw = f[1] === 'password', text = R.text[f[0]] || f[0];
        var wrap = document.createElement('div'); wrap.className = 'field';
        var label = document.createElement('label'); label.htmlFor = id; label.textContent = text;
        if (f[2]) { var opt = document.createElement('span'); opt.className = 'optional'; opt.textContent = ' (optional)'; label.appendChild(opt); }
        var input = document.createElement('input');
        input.id = id; input.type = pw ? 'password' : f[1] === 'email' ? 'email' : 'text';
        input.dir = 'ltr'; input.dataset.login = text; input.dataset.optional = f[2] ? '1' : '';
        input.autocomplete = pw ? 'new-password' : 'off';
        input.setAttribute('autocapitalize', 'off'); input.spellcheck = false;
        if (pw) input.dataset.secret = '1';
        var err = document.createElement('p'); err.className = 'field-error'; err.dataset.errorFor = id;
        err.textContent = 'Enter your ' + text.replace(/ \(.*/, '').toLowerCase() + '.';
        wrap.appendChild(label);
        if (pw) {
          var row = document.createElement('div'); row.className = 'pw-field';
          var toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'pw-toggle';
          toggle.setAttribute('aria-label', 'Show password'); toggle.setAttribute('aria-pressed', 'false'); toggle.innerHTML = eye;
          toggle.addEventListener('click', function () {
            var showing = input.type === 'text';
            input.type = showing ? 'password' : 'text';
            toggle.setAttribute('aria-pressed', String(!showing));
            toggle.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
          });
          row.appendChild(input); row.appendChild(toggle); wrap.appendChild(row);
        } else wrap.appendChild(input);
        wrap.appendChild(err);
        fields.appendChild(wrap);
      });
    };
    var choose = function (id, focusLogin) {
      chosen = byId(id) || null;
      $$('input[name="svc"]', form).forEach(function (r) { r.checked = chosen && r.value === chosen.id; });
      showError('svc-picker', false);
      renderLogin();
      updateAside();
      if (chosen && focusLogin) {
        var first = $('#r-login-fields input') || noteIn;
        first.focus({ preventScroll: true });
        $('#r-login').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    };
    $$('input[name="svc"]', form).forEach(function (r) { r.addEventListener('change', function () { choose(r.value, true); }); });
    $('#r-change').addEventListener('click', function () {
      chosen = null;
      $$('input[name="svc"]', form).forEach(function (r) { r.checked = false; });
      renderLogin(); updateAside(); qIn.focus();
    });

    qIn.addEventListener('input', function () {
      var q = qIn.value.trim().toLowerCase(), any = false;
      $$('.svc-tile', form).forEach(function (t) { var on = !q || t.dataset.name.indexOf(q) > -1; t.hidden = !on; any = any || on; });
      ['subs', 'games'].forEach(function (g) {
        var visible = $$('.svc-grid[data-group="' + g + '"] .svc-tile:not([hidden])', form).length > 0;
        $$('[data-group="' + g + '"]', form).forEach(function (el) { el.hidden = !visible; });
      });
      $('#svc-empty').hidden = any;
    });
    qIn.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var vis = $$('.svc-tile:not([hidden]) input', form);
      if (vis.length === 1) choose(vis[0].value, true);
    });

    var recentIds = function () { return (store.get(RECENT) || []).filter(byId); };
    var renderRecent = function () {
      var ids = recentIds(), wrap = $('#svc-recent');
      wrap.innerHTML = '';
      ids.forEach(function (id) {
        var c = byId(id), b = document.createElement('button');
        b.type = 'button'; b.className = 'svc-chip';
        b.innerHTML = '<span class="svc-logo">' + logoHtml(c) + '</span>';
        b.appendChild(document.createTextNode(c.name));
        b.addEventListener('click', function () { choose(id, true); });
        wrap.appendChild(b);
      });
      $('#svc-recent-wrap').hidden = !ids.length || !!chosen;
    };

    /* --- link --- */
    if (navigator.clipboard && navigator.clipboard.readText && window.isSecureContext) {
      var paste = $('#r-paste');
      paste.hidden = false;
      paste.addEventListener('click', function () {
        navigator.clipboard.readText().then(function (t) { linkIn.value = t.trim(); linkIn.dispatchEvent(new Event('input')); linkIn.focus(); }, function () { linkIn.focus(); });
      });
    }
    linkIn.addEventListener('input', updateAside);
    linkIn.addEventListener('blur', function () { if (linkIn.value.trim()) linkIn.value = normLink(linkIn.value); updateAside(); });
    noteIn.addEventListener('input', updateAside);

    /* --- contact --- */
    var contactLabels = { Email: ['Email address', 'you@example.com', 'email'], Telegram: ['Telegram username', '@username', 'text'], WhatsApp: ['WhatsApp number', '+98 912 345 6789', 'tel'] };
    var method = function () { return $('input[name="method"]:checked', form).value; };
    $$('input[name="method"]', form).forEach(function (r) {
      r.addEventListener('change', function () {
        var l = contactLabels[method()];
        $('#r-contact-label').textContent = l[0];
        $('#r-contact').placeholder = l[1];
        $('#r-contact').type = l[2];
        updateAside();
      });
    });
    $('#r-contact').addEventListener('input', updateAside);

    /* --- live summary --- */
    function updateAside() {
      var logo = $('#rs-logo'), title = $('#rs-title'), sub = $('#rs-sub');
      var link = normLink(linkIn.value), host = hostOf(link);
      if (mode === 'service' && chosen) {
        logo.innerHTML = logoHtml(chosen); logo.classList.add('has-logo');
        title.textContent = chosen.name; sub.textContent = 'Service we’ve paid for before';
      } else if (mode === 'link' && host) {
        logo.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3.3-3.3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0L5 13.3A4 4 0 0 0 10.7 19l1-1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
        logo.classList.remove('has-logo');
        title.textContent = host; sub.textContent = 'Payment link';
      } else {
        logo.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
        logo.classList.remove('has-logo');
        title.textContent = 'Nothing chosen yet';
        sub.textContent = mode === 'link' ? 'Paste the link to pay' : 'Pick a service or paste a link';
      }
      var note = noteIn.value.trim();
      $('#rs-note').hidden = !note; $('#rs-note').textContent = note;
      var contact = $('#r-contact').value.trim();
      $('#rs-contact').hidden = !contact; $('#rs-contact').textContent = contact ? method() + ': ' + contact : '';
    }

    /* --- steps --- */
    var validate = function (n) {
      var ok = true;
      if (n === 1) {
        if (mode === 'service') {
          if (!chosen) { showError('svc-picker', true); $('#svc-picker').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return false; }
          $$('[data-login]', form).forEach(function (i) { if (!i.dataset.optional) ok = showError(i.id, !i.value.trim()) && ok; });
          ok = showError('r-details', !noteIn.value.trim()) && ok;
        } else {
          linkIn.value = normLink(linkIn.value);
          ok = showError('r-link', !/^https?:\/\/\S+\.\S+/i.test(linkIn.value)) && ok;
          showError('r-details', false);
        }
      }
      if (n === 2) ok = showError('r-contact', !$('#r-contact').value.trim()) && ok;
      if (n === 3) ok = showError('r-agree', !$('#r-agree').checked) && ok;
      if (!ok) { var bad = $('[aria-invalid="true"]', form); if (bad) bad.focus(); }
      return ok;
    };
    var summary = function () {
      var rows = mode === 'service' ? [['Service', chosen.name]] : [['Link', linkIn.value.trim()]];
      if (mode === 'service') $$('[data-login]', form).forEach(function (i) {
        if (i.value.trim()) rows.push([i.dataset.login, i.dataset.secret ? 'Entered (hidden)' : i.value.trim()]);
      });
      if (noteIn.value.trim()) rows.push(['Note', noteIn.value.trim()]);
      rows.push(['Contact', method() + ': ' + $('#r-contact').value.trim()]);
      if ($('#r-name').value.trim()) rows.push(['Name', $('#r-name').value.trim()]);
      var dl = $('#summary');
      dl.innerHTML = '';
      rows.forEach(function (r) {
        var div = document.createElement('div');
        var dt = document.createElement('dt'); dt.textContent = r[0];
        var dd = document.createElement('dd'); dd.textContent = r[1];
        div.appendChild(dt); div.appendChild(dd); dl.appendChild(div);
      });
      $('#r-agree-text').textContent = (mode === 'service' ? 'I’m sharing the login for my own account so Paychi can complete this payment. ' : '') +
        'I understand Paychi reviews the request first, that I only pay if I accept the quote, and that availability depends on location, service, and applicable requirements.';
    };
    var show = function (n) {
      step = n;
      panels.forEach(function (p) { p.hidden = +p.dataset.step !== n; });
      $$('[data-step-label]').forEach(function (li) {
        var i = +li.dataset.stepLabel;
        li.classList.toggle('is-current', i === n);
        li.classList.toggle('is-done', i < n);
      });
      back.hidden = n === 1;
      next.hidden = n === 3;
      submit.hidden = n !== 3;
      if (n === 3) summary();
      if (n === 2) $('#r-contact').focus();
      $('#wizard').scrollIntoView({ block: 'start', behavior: 'smooth' });
    };
    next.addEventListener('click', function () { if (validate(step)) show(step + 1); });
    back.addEventListener('click', function () { show(step - 1); });
    form.addEventListener('input', function (e) {
      if (e.target.getAttribute('aria-invalid') === 'true' && e.target.value.trim()) showError(e.target.id, false);
    });
    form.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.id !== 'svc-q' && step < 3) { e.preventDefault(); next.click(); }
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (step !== 3) { if (validate(step)) show(step + 1); return; }
      if (!validate(3)) return;
      // TODO: send to the backend over HTTPS only. Encrypt the login at rest,
      // limit who can read it, and delete it once the payment is complete.
      // In demo mode nothing leaves the page, and the login is never saved.
      var ref = Store.nextRef(), sess = getSession();
      var account = '';
      $$('[data-login]:not([data-secret])', form).forEach(function (i) { if (!account && i.value.trim()) account = i.value.trim(); });
      Store.add({
        ref: ref, created: Date.now(), status: 'received', owner: sess ? sess.h : null,
        service: mode === 'service' ? chosen.id : '', name: mode === 'service' ? chosen.name : hostOf(linkIn.value),
        link: mode === 'link' ? linkIn.value.trim() : '', account: account, details: noteIn.value.trim(),
        method: method(), contact: $('#r-contact').value.trim(), customer: $('#r-name').value.trim()
      });
      showSession();
      if (mode === 'service') store.set(RECENT, [chosen.id].concat(recentIds().filter(function (id) { return id !== chosen.id; })).slice(0, 6));
      $$('[data-login]', form).forEach(function (i) { i.value = ''; });
      form.hidden = true;
      $('.wizard-steps').hidden = true;
      $('#w-ref').textContent = ref;
      $('#w-track').href = 'requests.html#' + ref;
      $('#w-track').textContent = 'See it in your requests';
      $('#w-done').hidden = false;
      $('#w-done').scrollIntoView({ block: 'center' });
    });
    $$('[data-reset]').forEach(function (a) { a.addEventListener('click', function (e) { e.preventDefault(); location.href = 'request.html'; }); });

    /* --- start state from the URL ---
       #slug or ?account=key  -> that service   ?item=Name -> service by name, else a link request with the name in the note
       ?link=…                -> link mode      ?type=invoice -> link mode */
    var pick = byId(query.get('account')) || byName(query.get('item')) || byId(hash());
    var item = query.get('item');
    if (query.get('link') || query.get('type') === 'invoice' || (item && !pick)) {
      setMode('link');
      if (query.get('link')) linkIn.value = normLink(query.get('link'));
      if (item && !pick) noteIn.value = item;
      if (query.get('type') === 'invoice') linkIn.placeholder = 'https:// link to the invoice';
    } else setMode('service');
    if (pick && !query.get('link')) choose(pick.id, false);
    renderRecent();
    var me = getSession();
    if (me && me.phone) {
      $('input[name="method"][value="WhatsApp"]', form).checked = true;
      $('input[name="method"][value="WhatsApp"]', form).dispatchEvent(new Event('change'));
      $('#r-contact').value = '+' + me.phone;
    }
    updateAside();
    window.addEventListener('hashchange', function () { if (byId(hash())) { setMode('service'); choose(hash(), true); } });
  }

  /* Track by reference, from the shared request list */
  var tform = $('#track-form');
  if (tform) {
    var tIn = $('#t-ref');
    var run = function () {
      var ref = tIn.value.trim().toUpperCase().replace(/^PC(\d)/, 'PC-$1');
      var err = $('[data-error-for="t-ref"]'), r = /^PC-\d{3,}$/.test(ref) ? Store.find(ref) : null;
      err.textContent = !/^PC-\d{3,}$/.test(ref) ? 'Enter a reference like PC-1234.' : r ? '' : 'We couldn’t find ' + ref + '. Check the reference, or log in to see your requests.';
      err.classList.toggle('show', !r);
      tIn.setAttribute('aria-invalid', String(!r));
      $('#track-result').hidden = !r;
      if (!r) return;
      $('#t-out-ref').textContent = r.ref;
      $('#t-out-what').textContent = [r.name, (r.details || '').split('\n')[0]].filter(Boolean).join(' · ');
      $('#t-badge').textContent = STATUS[r.status] || r.status;
      var pos = { received: 0, review: 1, info: 1, quote: 2, accepted: 2, completed: 3, closed: -1 }[r.status];
      $$('#t-steps li').forEach(function (li, i) {
        li.className = r.status === 'completed' || i < pos ? 'done' : i === pos ? 'current' : '';
      });
      $('#t-open').hidden = !Store.mine(getSession()).some(function (x) { return x.ref === r.ref; });
      $('#t-open').href = 'requests.html#' + r.ref;
    };
    tform.addEventListener('submit', function (e) { e.preventDefault(); run(); });
    if (hash()) { tIn.value = hash(); run(); }
    window.addEventListener('hashchange', function () { if (hash()) { tIn.value = hash(); run(); } });
  }
})();
