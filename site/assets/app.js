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

  /* Team session. TODO: replace with a server session (httpOnly cookie) once
     the backend exists; this one only lives in the browser. */
  var SESSION = 'paychi:session', WEEK = 7 * 864e5, team = P.team || [];
  var getSession = function () {
    var s = store.get(SESSION);
    return s && Date.now() - s.at < WEEK && team.some(function (m) { return m.h === s.h; }) ? s : null;
  };
  var initials = function (name) { return name.split(/\s+/).map(function (w) { return w.charAt(0); }).join('').slice(0, 2).toUpperCase(); };
  var showSession = function () {
    var s = getSession();
    $$('[data-profile]').forEach(function (el) { el.hidden = !s; });
    $$('[data-team-link]').forEach(function (a) { a.textContent = s ? 'Dashboard' : 'Team login'; a.href = (P.base || '') + (s ? 'dashboard.html' : 'login.html'); });
    if (!s) return;
    $$('[data-profile-initials]').forEach(function (el) { el.textContent = initials(s.name); });
    $$('[data-profile-name]').forEach(function (el) { el.textContent = s.name; });
    $$('[data-profile-meta]').forEach(function (el) { el.textContent = s.role + ' · ' + s.masked; });
  };
  $$('[data-logout]').forEach(function (b) {
    b.addEventListener('click', function () {
      try { localStorage.removeItem(SESSION); } catch (e) {}
      if ($('#login-form')) location.reload(); else { closeAll(); showSession(); }
    });
  });
  showSession();

  /* Team login page */
  var lform = $('#login-form');
  if (lform) {
    var phoneIn = $('#l-phone'), codeIn = $('#l-code'), member = null;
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
    var finish = function () {
      var next = new URLSearchParams(location.search).get('next');
      if (next === 'dashboard') { location.href = 'dashboard.html'; return; }
      lform.hidden = true; $('#login-done').hidden = false; showSession();
    };
    if (getSession()) { lform.hidden = true; $('#login-done').hidden = false; }
    lform.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!$('[data-login-step="code"]').hidden) {
        if (!/^\d{6}$/.test(codeIn.value.trim())) { setErr(codeIn, 'Enter the 6-digit code.'); return; }
        // TODO: verify the code on the server. In demo mode any 6 digits pass.
        store.set(SESSION, { h: member.h, name: member.name, role: member.role, masked: member.masked, at: Date.now() });
        finish();
        return;
      }
      var d = norm(phoneIn.value);
      if (d.length < 10 || d.length > 15) { setErr(phoneIn, 'Enter your mobile number with its country code, like +98 912 345 6789.'); return; }
      if (!window.crypto || !crypto.subtle) { setErr(phoneIn, 'Open this page over HTTPS to log in.'); return; }
      sha256(d).then(function (h) {
        member = team.filter(function (m) { return m.h === h; })[0];
        if (!member) { setErr(phoneIn, 'This number doesn’t have team access.'); return; }
        // TODO: ask the server to text a one-time code to this number.
        setErr(phoneIn, '');
        $('#l-masked').textContent = member.masked;
        codeIn.value = '';
        step('code');
      });
    });
    $('[data-login-back]').addEventListener('click', function () { setErr(codeIn, ''); step('phone'); });
    codeIn.addEventListener('input', function () { codeIn.value = codeIn.value.replace(/\D/g, '').slice(0, 6); });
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

  /* Request wizard */
  var form = $('#request-form');
  if (form) {
    var step = 1;
    var panels = $$('.wizard-panel', form);
    var back = $('#w-back'), next = $('#w-next'), submit = $('#w-submit');
    var serviceSel = $('#r-service');

    if (hash() && serviceSel.querySelector('option[value="' + hash() + '"]')) serviceSel.value = hash();
    var query = new URLSearchParams(location.search);
    var preNote = [query.get('item'), query.get('link')].filter(Boolean).join('\n');
    if (preNote) $('#r-details').value = preNote + '\n';
    if (query.get('type') === 'invoice' && !serviceSel.value) serviceSel.value = 'other';

    /* Login fields follow the chosen platform's own sign-in screen. Passwords
       stay in the page: they are never stored, and only the account name shows
       in the summary. */
    var LG = window.PAYCHI_LOGINS || { logins: {}, text: {} };
    var accountKey = query.get('type') === 'invoice' ? 'invoice' : query.get('account');
    var loginKey = function () {
      if (accountKey && LG.logins[accountKey]) return accountKey;
      return LG.logins[serviceSel.value] ? serviceSel.value : 'other';
    };
    var eyeIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
    var renderLogin = function () {
      var def = LG.logins[loginKey()] || { fields: [] }, box = $('#r-login-fields');
      var svcName = def.name || (loginKey() === 'other' ? query.get('item') || '' : '');
      $('#r-login-title').textContent = def.fields.length ? (svcName ? 'Your ' + svcName + ' login' : 'Your account login') : 'No login needed';
      $('#r-login-note').textContent = def.note ? LG.text[def.note] : '';
      $('#r-login-note').hidden = !def.note;
      $('.login-safety', form).hidden = !def.fields.length;
      box.innerHTML = '';
      def.fields.forEach(function (f, i) {
        var id = 'r-lg-' + i, pw = f[1] === 'password', text = LG.text[f[0]] || f[0];
        var wrap = document.createElement('div'); wrap.className = 'field';
        var label = document.createElement('label'); label.htmlFor = id; label.textContent = text;
        if (f[2]) { var opt = document.createElement('span'); opt.className = 'optional'; opt.textContent = ' (optional)'; label.appendChild(opt); }
        var input = document.createElement('input');
        input.id = id; input.type = pw ? 'password' : f[1] === 'email' ? 'email' : 'text';
        input.dataset.login = text; input.dataset.optional = f[2] ? '1' : '';
        input.autocomplete = pw ? 'new-password' : 'off';
        input.setAttribute('autocapitalize', 'off'); input.spellcheck = false;
        if (pw) input.dataset.secret = '1';
        var err = document.createElement('p'); err.className = 'field-error'; err.dataset.errorFor = id;
        err.textContent = 'Enter your ' + text.replace(/ \(.*/, '').toLowerCase() + '.';
        wrap.appendChild(label);
        if (pw) {
          var row = document.createElement('div'); row.className = 'pw-field';
          var toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'pw-toggle';
          toggle.setAttribute('aria-label', 'Show password'); toggle.setAttribute('aria-pressed', 'false'); toggle.innerHTML = eyeIcon;
          toggle.addEventListener('click', function () {
            var showing = input.type === 'text';
            input.type = showing ? 'password' : 'text';
            toggle.setAttribute('aria-pressed', String(!showing));
            toggle.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
          });
          row.appendChild(input); row.appendChild(toggle); wrap.appendChild(row);
        } else wrap.appendChild(input);
        wrap.appendChild(err);
        box.appendChild(wrap);
      });
    };
    serviceSel.addEventListener('change', function () { accountKey = null; renderLogin(); });
    form.addEventListener('input', function (e) {
      if (e.target.getAttribute('aria-invalid') === 'true' && e.target.value.trim()) showError(e.target.id, false);
    });
    window.addEventListener('hashchange', function () {
      if (serviceSel.querySelector('option[value="' + hash() + '"]')) { serviceSel.value = hash(); accountKey = null; renderLogin(); }
    });
    renderLogin();

    var contactLabels = { Email: ['Email address', 'you@example.com'], Telegram: ['Telegram username', '@username'], WhatsApp: ['WhatsApp number', '+00 000 000 0000'] };
    $('#r-method').addEventListener('change', function (e) {
      var l = contactLabels[e.target.value];
      $('#r-contact-label').textContent = l[0];
      $('#r-contact').placeholder = l[1];
    });

    var showError = function (id, show) {
      var el = $('[data-error-for="' + id + '"]');
      var input = document.getElementById(id);
      if (el) el.classList.toggle('show', show);
      if (input) input.setAttribute('aria-invalid', String(show));
      return !show;
    };
    var validate = function (n) {
      var ok = true;
      if (n === 1) {
        $$('[data-login]', form).forEach(function (i) { if (!i.dataset.optional) ok = showError(i.id, !i.value.trim()) && ok; });
        ok = showError('r-details', !$('#r-details').value.trim()) && ok;
      }
      if (n === 2) ok = showError('r-contact', !$('#r-contact').value.trim()) && ok;
      if (n === 3) ok = showError('r-agree', !$('#r-agree').checked) && ok;
      if (!ok) { var bad = $('[aria-invalid="true"]', form); if (bad) bad.focus(); }
      return ok;
    };

    var summary = function () {
      var svc = serviceSel.options[serviceSel.selectedIndex];
      var rows = [['Service', serviceSel.value && serviceSel.value !== 'other' ? svc.text : (query.get('item') || 'Something else')]];
      $$('[data-login]', form).forEach(function (i) {
        if (i.value.trim()) rows.push([i.dataset.login, i.dataset.secret ? 'Entered (hidden)' : i.value.trim()]);
      });
      rows.push(['Note', $('#r-details').value.trim()]);
      rows.push(['Contact', $('#r-method').value + ': ' + $('#r-contact').value.trim()]);
      var dl = $('#summary');
      dl.innerHTML = '';
      rows.forEach(function (r) {
        var div = document.createElement('div');
        var dt = document.createElement('dt'); dt.textContent = r[0];
        var dd = document.createElement('dd'); dd.textContent = r[1];
        div.appendChild(dt); div.appendChild(dd); dl.appendChild(div);
      });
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
      var first = $('[data-step="' + n + '"] input, [data-step="' + n + '"] select', form);
      if (first && n !== 1) first.focus();
    };

    next.addEventListener('click', function () { if (validate(step)) show(step + 1); });
    back.addEventListener('click', function () { show(step - 1); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (step !== 3) { if (validate(step)) show(step + 1); return; }
      if (!validate(3)) return;
      // TODO: send to the backend over HTTPS only. Encrypt the login at rest,
      // limit who can read it, and delete it once the payment is complete.
      // In demo mode nothing leaves the page, and the login is never saved.
      var ref = 'PC-' + String(Math.floor(1000 + Math.random() * 9000));
      var svc = serviceSel.value ? serviceSel.options[serviceSel.selectedIndex].text : '';
      store.set('paychi:last', { ref: ref, what: [svc, $('#r-details').value.trim()].filter(Boolean).join(' · ') });
      $$('[data-login]', form).forEach(function (i) { i.value = ''; });
      form.hidden = true;
      $('.wizard-steps').hidden = true;
      $('#w-ref').textContent = ref;
      $('#w-track').href = 'track.html#' + ref;
      $('#w-done').hidden = false;
      $('#w-done').scrollIntoView({ block: 'center' });
    });
    $$('[data-reset]').forEach(function (a) { a.addEventListener('click', function (e) { e.preventDefault(); location.reload(); }); });
  }

  /* Track */
  var tform = $('#track-form');
  if (tform) {
    var input = $('#t-ref');
    var run = function () {
      var ref = input.value.trim().toUpperCase();
      var valid = /^PC-\d{3,}$/.test(ref);
      var err = $('[data-error-for="t-ref"]');
      err.classList.toggle('show', !valid);
      input.setAttribute('aria-invalid', String(!valid));
      if (!valid) { $('#track-result').hidden = true; return; }
      // TODO: look the reference up on the backend instead of showing an example status.
      var last = store.get('paychi:last');
      $('#t-out-ref').textContent = ref;
      $('#t-out-what').textContent = last && last.ref === ref ? last.what : 'Example request';
      $('#track-result').hidden = false;
    };
    tform.addEventListener('submit', function (e) { e.preventDefault(); run(); });
    var initial = hash() || ((store.get('paychi:last') || {}).ref) || '';
    if (initial) { input.value = initial; if (hash()) run(); }
  }
})();
