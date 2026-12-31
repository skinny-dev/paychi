<p align="center"><img src="branding/paychi-logo-transparent-dark-text.svg" alt="Paychi" height="80"></p>

# Paychi

Paychi pays for foreign services on behalf of people who can't pay directly: users submit a payment link, invoice, or product; Paychi reviews it, sends a quote, and pays once the user has paid through a local rail (rial card-to-card, crypto, ...).

| Part | Where | Status |
| --- | --- | --- |
| Core services (orders, fees, payment methods, catalog) | `packages/core` | Phase 1 |
| Telegram bot with inline buttons (Persian + English) | `apps/telegram-bot` | Phase 1 |
| Telegram Mini App | | Next |
| Website | `build.mjs`, `site/` | Static demo, not wired to the core yet |

See [docs/architecture.md](docs/architecture.md) for how the pieces fit.

## Brand

Logos, the mascot mark, bot avatars and support avatars (SVG + PNG) are in [`branding/`](branding/). Product family (Paychi, Cashchi, Waychi, Subchi, Hesabchi, Shopchi) logos and `tokens.json` are in [`branding/family/`](branding/family/). Logo rule: "pay" in ink or white, "chi" in blue (`#6E6BFF` on dark).

| Role | Color |
| --- | --- |
| Primary | `#0500FF` |
| Secondary | `#CCCBFF` |
| Accent | `#C8FF00` |
| Text (Ink) | `#0D0B33` |
| Dark background | `#07061A` |
| Light background | `#F5F5FF` |

Wordmark font: Outfit 800. Bot profile photo: `branding/paychi-avatar-blue-640.png` (set it in BotFather). Bot "About": *Pays foreign subscriptions, invoices & gift cards for you: ChatGPT, Claude, Spotify & more. Pay locally.* (the bot sets this itself on start, in English and Persian).

## Telegram bot

Needs Node 22+ and Postgres.

```
cp .env.example .env          # fill in BOT_TOKEN, PAYCHI_ENCRYPTION_KEY, ADMIN_TELEGRAM_IDS
npm install
npm run bot                   # migrates the database, starts long polling
```

Or with Docker: `docker compose up -d --build` (starts Postgres and the bot).

Checks: `npm test` (runs against in-process Postgres, no setup needed) and `npm run typecheck`.

Fees, currencies and payment methods live in a JSON file pointed to by `PAYCHI_CONFIG` (start from `config/paychi.example.json`). Defaults: a 14% fee on every order (10% service, 2% broker and wallet swap, 2% international bank charges); Fepays (fepays.com) as the only payment method (card-to-card and USDT are defined but switched off). The Fepays payment details in the instructions are still a placeholder. Exchange rates update every 10 minutes from tgju (free-market dollar and euro) with Nobitex (USDT/IRR) as fallback; operators can refresh or override them with `/rate USD IRR 1000000`.

Prices are detected automatically from links (structured page data) and, with `ANTHROPIC_API_KEY` set, from unclear pages and invoice photos/PDFs using Claude. Operators see the detected price and can quote it in one tap, message customers per order, see their phone number if shared, and get alerts when the price of a quoted order changes.

The service catalog is never filled by hand: every site you complete a paid order for is added automatically, and admins pin the ones shown on the customers' main menu with `/products`.

Operator commands (for ids in `ADMIN_TELEGRAM_IDS`): `/admin` for the queue and order actions, `/products`, `/rate`, `/rates`, `/order PC-XXXXXX`, `/finance`, `/buy`, `/expense`.

The books (`/finance`, in Persian): completing an order offers to record its purchase with the currency, amount and rate filled in; `/buy` records one or many purchases (also from outside the bot) and `/expense` running costs. Profit counts only when the rate is not an estimate and the customer has paid. Partners, their shares and the usual profit percent are settings in the bot (`/finance` → settings), kept in the database; each record keeps the split it was made with. The list exports as CSV.

# Website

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

## Editing

Pages are generated. Don't edit the HTML in `site/` directly; edit the source and rebuild:

- `src/data.mjs` holds the services, categories, and FAQ
- `build.mjs` holds the shared layout and page templates
- `site/assets/styles.css` and `site/assets/app.js` are edited directly

```
npm run build   # or: node build.mjs
```

Then open `site/index.html` in a browser, or serve the `site/` folder with any static host.

## Demo mode

There's no backend yet. With `DEMO = true` in `build.mjs`, every page shows a demo notice, the request form makes up a reference number instead of sending anything, and the tracking page shows an example status. To go live, connect the submit handler and the tracking lookup in `site/assets/app.js` (marked `TODO`), then set `DEMO = false` and rebuild.

## Content rules

- No invented fees, processing times, testimonials, licenses, partnerships, or customer counts.
- Always state that availability depends on location, service, and applicable requirements.
- Don't promise sanctions bypass or universal availability.
- Service logos are shown as neutral letter tiles. Real logos can replace them on the same neutral surfaces.
