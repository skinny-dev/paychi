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
| Dashboard (requests, subscriptions, games, activity, settings) | `site/dashboard.html` |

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

## Account logins

The request form and the dashboard ask for the sign-in fields each platform's own login screen uses (for example Steam account name and password, or just an email for services that sign in with an emailed code). They are defined once in `LOGINS` in `src/data.mjs`; field names are translated in `site/assets/dashboard-i18n.js` (`lg_*` keys).

Before going live:

- Send requests over HTTPS only.
- Encrypt logins at rest, limit who can read them, and delete them once the payment is done.
- Never log them.
- In demo mode nothing is sent, passwords are never written to browser storage, and the dashboard keeps only the account name.

## Logos

`npm run logos` downloads the logos listed in `scripts/sync-logos.mjs` into `site/assets/logos/` and writes `src/logos.json`; run `npm run build` afterwards. It uses the svgl API and falls back to svgl's GitHub repository. Behind a proxy on Node 22, prefix it with `NODE_USE_ENV_PROXY=1`. To add a logo, add `key: 'svgl title'` to the map in that script; a key equal to a service slug in `src/data.mjs` is used for that service everywhere.
