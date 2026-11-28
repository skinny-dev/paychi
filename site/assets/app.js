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

  /* Mobile menu */
  var menuBtn = $('.menu-btn');
  if (menuBtn) {
    menuBtn.addEventListener('click', function () {
      var open = document.body.classList.toggle('menu-open');
      menuBtn.setAttribute('aria-expanded', String(open));
    });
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
    if (query.get('link')) $('#r-link').value = query.get('link');
    if (query.get('item')) $('#r-details').value = query.get('item');
    if (query.get('type') === 'invoice') $('input[name="type"][value="Invoice"]', form).checked = true;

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
        var link = $('#r-link').value.trim();
        ok = showError('r-link', !/^https?:\/\/\S+\.\S+/.test(link)) && ok;
        ok = showError('r-details', !$('#r-details').value.trim()) && ok;
      }
      if (n === 2) ok = showError('r-contact', !$('#r-contact').value.trim()) && ok;
      if (n === 3) ok = showError('r-agree', !$('#r-agree').checked) && ok;
      if (!ok) { var bad = $('[aria-invalid="true"]', form); if (bad) bad.focus(); }
      return ok;
    };

    var summary = function () {
      var svc = serviceSel.options[serviceSel.selectedIndex];
      var rows = [
        ['Service', serviceSel.value ? svc.text : 'Not specified'],
        ['Type', $('input[name="type"]:checked', form).value],
        ['Link', $('#r-link').value.trim()],
        ['Details', $('#r-details').value.trim()],
        ['Contact', $('#r-method').value + ': ' + $('#r-contact').value.trim()]
      ];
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
      // TODO: replace with a real submission when the backend exists.
      var ref = 'PC-' + String(Math.floor(1000 + Math.random() * 9000));
      var svc = serviceSel.value ? serviceSel.options[serviceSel.selectedIndex].text : '';
      store.set('paychi:last', { ref: ref, what: [svc, $('#r-details').value.trim()].filter(Boolean).join(' · ') });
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
