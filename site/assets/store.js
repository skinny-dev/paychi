/* Shared state for the website and the dashboard.
   Requests live in one list so the two stay in sync: a request submitted on
   the website appears in the dashboard, and a quote sent from the dashboard
   appears on the customer's Requests page.

   Demo only: everything is in this browser's localStorage. With a backend,
   replace these functions with API calls and a server session. */
(function () {
  var KEY = 'paychi:requests', MINE = 'paychi:mine', SESSION = 'paychi:session', WEEK = 7 * 864e5;
  var get = function (k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  var set = function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

  var S = {
    /* null until something has saved requests at least once */
    all: function () { return get(KEY); },
    list: function () { return get(KEY) || []; },
    saveAll: function (list) { set(KEY, list); },
    find: function (ref) { return S.list().filter(function (r) { return r.ref === ref; })[0]; },
    nextRef: function () {
      var max = 4821;
      S.list().forEach(function (r) { var n = +String(r.ref).replace(/\D/g, ''); if (n > max) max = n; });
      return 'PC-' + (max + 1);
    },
    add: function (r) {
      var list = S.list(); list.unshift(r); set(KEY, list);
      var mine = get(MINE) || []; mine.unshift(r.ref); set(MINE, mine.slice(0, 100));
    },
    update: function (ref, fn) {
      var list = S.list();
      list.forEach(function (r) { if (r.ref === ref) fn(r); });
      set(KEY, list);
    },
    /* Requests that belong to this person: theirs when signed in, plus any
       sent from this browser before signing in. */
    mine: function (session) {
      var refs = get(MINE) || [];
      return S.list().filter(function (r) {
        return session ? r.owner === session.h || (!r.owner && refs.indexOf(r.ref) > -1) : !r.owner && refs.indexOf(r.ref) > -1;
      });
    },
    claim: function (h) {
      var refs = get(MINE) || [], list = S.list();
      list.forEach(function (r) { if (!r.owner && refs.indexOf(r.ref) > -1) r.owner = h; });
      set(KEY, list);
    },

    /* Session: { h, phone, masked, name, at }. Team membership is checked
       against the team list on every read rather than trusted from storage. */
    session: function (team) {
      var s = get(SESSION);
      if (!s || !s.h || Date.now() - s.at > WEEK) return null;
      var member = (team || []).filter(function (m) { return m.h === s.h; })[0];
      s.admin = !!member;
      if (member) { s.name = member.name; s.role = member.role; }
      return s;
    },
    setSession: function (s) { set(SESSION, s); },
    clearSession: function () { try { localStorage.removeItem(SESSION); } catch (e) {} }
  };
  window.PaychiStore = S;
})();
