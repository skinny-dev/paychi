# Paychi web

Static website for Paychi: users submit a payment link, invoice, or purchase link; Paychi reviews it, sends a quote, and pays on their behalf once accepted.

## Pages

| Page | File |
| --- | --- |
| Home | `site/index.html` |
| Services catalog (with category filter) | `site/services.html` |
| One page per service | `site/services/<slug>.html` |
| How it works | `site/how-it-works.html` |
| FAQ | `site/faq.html` |
| Submit a request (3-step form) | `site/request.html` |
| Track a request | `site/track.html` |
| Dashboard, team only (requests, subscriptions, games, activity, settings) | `site/dashboard.html` |
| Log in (customers and team) | `site/login.html` |
| Your requests | `site/requests.html` |

## Editing

Pages are generated. Don't edit the HTML in `site/` directly; edit the source and rebuild:

- `src/data.mjs` holds the services, categories, and FAQ
- `build.mjs` holds the shared layout and page templates
- `site/assets/styles.css` and `site/assets/app.js` are edited directly

```
npm run build   # or: node build.mjs
```

Then open `site/index.html` in a browser, or serve the `site/` folder with any static host.

## Dashboard

`site/dashboard.html` is a client-rendered app in a Material-style design, separate from the marketing pages:

- `site/assets/dashboard.js` holds the views and actions, `dashboard.css` the light and dark tokens
- `site/assets/dashboard-i18n.js` holds every string. Languages: English, Persian, Arabic (both right-to-left), Turkish, Russian. To add one, add a block there and an entry to `LANGS` in `dashboard.js`; missing keys fall back to English
- All data is sample data kept in the browser's `localStorage`. New requests stay at "Received" because nothing reviews them. Backend hooks are marked `TODO`

## Demo mode

There's no backend yet. With `DEMO = true` in `build.mjs`, every page shows a demo notice, the request form makes up a reference number instead of sending anything, and the tracking page shows an example status. To go live, connect the submit handler and the tracking lookup in `site/assets/app.js` (marked `TODO`), then set `DEMO = false` and rebuild.

## Content rules

- No invented fees, processing times, testimonials, licenses, partnerships, or customer counts.
- Always state that availability depends on location, service, and applicable requirements.
- Don't promise sanctions bypass or universal availability.
- Service logos come from [svgl](https://svgl.app) and sit on neutral white surfaces. Anything without a logo shows a letter tile.

## Request form

A request is one of two things:

- **A service we’ve paid for before.** The customer picks it from the list, enters that platform’s login fields, and adds a note on what to pay for.
- **A link.** For anything else: a payment page, invoice, or checkout link, with an optional note.

The list is every service in `src/data.mjs` plus the extra landing-page tiles in `ORBIT` (`build.mjs`). When a link request is completed for something new, add it to one of them and rebuild. It then appears as a service. Services a visitor has requested appear first under "Requested before"; only their names are saved in the browser.

## Log in, requests, and the dashboard

- **Log in** (`login.html`): anyone signs in with their mobile number and a 6-digit code. Numbers listed in `src/team.mjs` are the team; only a hash of each number ships with the site.
- **Your requests** (`requests.html`, the "Requests" button in the header): a customer's requests, with status, quotes to accept or decline, and a badge when a quote is waiting. Requests sent before logging in are added to the account when they log in.
- **Dashboard** (`dashboard.html`): team only. Customers who open it are sent to their requests. The team sends quotes and marks requests completed from a request's details.
- **One request list:** the website and the dashboard share it through `site/assets/store.js`, so:
  1. a request submitted on the website appears in the dashboard;
  2. a quote sent from the dashboard shows up for the customer;
  3. their answer shows up back in the dashboard.

  The track page looks references up in the same list.

This is demo-grade:

- No text message is sent, and any 6 digits are accepted.
- Sessions and requests live in the browser's `localStorage`.

Before real use, replace `store.js` with calls to a backend that:

- sends and verifies the codes;
- issues an httpOnly session cookie;
- only returns a customer's own requests, and dashboard data to the team.

## Account logins

The request form and the dashboard ask for the sign-in fields each platform's own login screen uses (for example Steam account name and password, or just an email for services that sign in with an emailed code). They are defined once in `LOGINS` in `src/data.mjs`; field names are translated in `site/assets/dashboard-i18n.js` (`lg_*` keys).

Before going live:

- Send requests over HTTPS only.
- Encrypt logins at rest, limit who can read them, and delete them once the payment is done.
- Never log them.
- In demo mode nothing is sent, passwords are never written to browser storage, and the dashboard keeps only the account name.

## Logos

`npm run logos` downloads the logos listed in `scripts/sync-logos.mjs` into `site/assets/logos/` and writes `src/logos.json`; run `npm run build` afterwards. It uses the svgl API and falls back to svgl's GitHub repository. Behind a proxy on Node 22, prefix it with `NODE_USE_ENV_PROXY=1`. To add a logo, add `key: 'svgl title'` to the map in that script; a key equal to a service slug in `src/data.mjs` is used for that service everywhere.
