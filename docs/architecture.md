# Architecture

```
apps/telegram-bot ─┐
apps/miniapp (next)├──> packages/core ──> Postgres
website (later)   ─┘
```

Every client is a thin adapter. Business rules live in `packages/core`, so the bot, the Mini App and the website all quote, price and track orders the same way.

## Core (`packages/core`)

`createPaychi({ db, config, encryptionKey })` returns:

| Service | Does |
| --- | --- |
| `users` | One user per platform identity (`telegram`, `miniapp`, `web`), language, role (`customer`, `operator`, `admin`). |
| `finance_entries`, `finance_settings` | The books: purchases with currency, rate, income and a snapshot of the profit split; partners and usual profit percent. Not a ledger of cash movements (that is `gateway/ledger.ts`). |
| `orders` | Intake for both flows, quoting, payment method choice, receipts, operator actions, credentials. Emits an event on every status change. |
| `catalog` | Categories, products, optional fixed-price variants, popularity, auto-promotion of completed orders. |
| `rates` | FX rates. `refresh()` pulls them from free sources (tgju `call1.tgju.org/ajax.json`, Nobitex `market/stats`), trying each pair's sources in order and ignoring readings that jump more than `fx.maxJumpPercent`. Operators can override. Inverse and via-rial cross rates are derived. |

### Order lifecycle

```
submitted ──> quoted ──> awaiting_payment ──> payment_submitted ──> paid ──> completed
    │            │              │  ^                  │               │
    └────────────┴──────────────┴──┴── rejected / cancelled ──────────┘
```

- **submitted**: user sent a link/invoice/details (custom) or picked a product (catalog).
- **quoted**: price + fee known. In `quoteMode: "manual"` (default) an operator confirms every quote; the bot shows them the computed fee and what each payment method would cost. In `"auto"`, orders with a known price and available FX rates are quoted immediately.
- **awaiting_payment**: user picked a payment method; the amount in that currency is locked until `paymentWindowMinutes`. After the deadline, picking a method again re-prices at current rates.
- **payment_submitted** → **paid**: operator checks the receipt. A bad receipt goes back to awaiting_payment with a note.
- **completed**: operator delivers a note, code or file. The order is then recorded in the catalog (below).

Status changes use an optimistic lock (`WHERE status = <what we read>`), so two operators can't act on the same order twice.

### Fees and payment methods

The standard fee is 14%: a 10% service tier plus two `components` (2% broker/wallet swap, 2% international bank charges). Customers see one fee line; operators see the split in the quote preview.

`computeFee` picks a tier by order value in `baseCurrency`, applies `percent` + `fixed`, then `min`. Categories can have their own rules (`fees.byCategory`). `quoteMethods` converts the total into each enabled method's currency, adds the method's surcharge and rounds up (`roundTo`, e.g. 10,000 rials). Methods without a rate are shown to operators as unavailable.

Amounts are integers in minor units everywhere.

### Catalog (built from paid orders)

Nothing is added by hand. The catalog starts empty; when an operator completes a custom order (that is, after Paychi has paid the merchant), the merchant domain of its link (e.g. `udemy.com`) becomes a product (`source = 'promoted'`), or bumps `times_ordered` on the product that already covers that domain. New links to that domain are matched to the product at intake. Orders without a link (invoice only) don't create products.

Admins manage the list with `/products` in the bot: pin (⭐) products to the customers' main menu and reorder them, hide/show, and rename (English | Persian; new products are named after their domain). Customers see pinned products as buttons on the main menu, and the full visible list under "Popular services" (pinned first, then by number of completed orders). `catalog.storefront()` / `catalog.featured()` are what the Mini App and website will read too. `catalog.autoPublish: false` keeps new products hidden until an admin shows them.

### Price detection

When a request comes in, `pricing.detectForOrder` looks for the price and stores it on the order (`detected_*`) as a suggestion; the operator alert and the admin order view show it, with a one-tap "Quote at detected price".

1. Fetch the link (public http(s) only) and read structured price data: schema.org JSON-LD offers, `product:price` / `og:price` meta tags, microdata. Free and reliable on most shops.
2. If there's none, or only ambiguous price text, Claude reads the page text (`ClaudePriceReader`, structured output, low effort, server-side fallbacks on).
3. For invoice photos/PDFs, Claude reads the file.

AI steps run only when `ANTHROPIC_API_KEY` is set. Pages that render prices with JavaScript only (many checkout pages, Stripe invoices) usually come back empty; the customer's invoice screenshot is the better input there.

`pricing.recheckOpenOrders` (hourly in the bot, structured page data only, never AI) re-reads links of quoted / awaiting-payment orders and reports price moves above 1% once per new price. Operators get "Re-quote at new price"; a re-quote reaches the customer as an updated quote.

### Plans from a link

When a customer sends a site link, `pricing.plansFor(url)` looks for the site's plans: the page itself, then same-site pricing pages (`/pricing`, `/plans`, `/premium`, links that mention pricing or plans). Plans come from schema.org offers or from plan headings followed by a price and billing period, up to 8, cached for 6 hours.

Popular sites have a known price page in `pricing/sources.ts` (e.g. Netflix's US help page, or the US App Store for ChatGPT and Canva, whose own pages don't give servers a price). Any link to such a site reads that page. To add a site, add an entry there and a test.

The reader would rather show nothing than a wrong price: it keeps $0 trials and first-month offers apart from the price (`PlanOption.offer`; also "50% off for 3 months"), notes crossed-out old prices (`wasMinor`), and skips monthly rates that need a yearly payment, the same plan name at two prices, invoice/checkout links, and redirects to another company's site. When nothing is left, the request goes to an operator.

- The bot lists each plan as price + fee = total, plus the amount in the first available payment method.
- ✅ plans are exact: we paid for them before, or an operator approved them (`product_variants.verified_at`). Picking one quotes the order instantly.
- ≈ plans were read from the site or its known price page. The order stays `submitted` until an operator confirms the price; in the order view, "📋 Site plans" shows them and approves them all at once.
- 🎁 offers are shown under the plan. A customer who asks for one gets no automatic quote: the order carries the offer in its details, without a plan name or amount, so an operator checks eligibility and the offer price is never remembered as the plan's price.
- `/plan <site> <plan name> <amount> <currency>` teaches an exact price before the first order; `/plans <site>` lists and removes them (staff only). Neither puts the site in the customer catalog: that still takes a paid order.
- Many sites (ChatGPT, Netflix, Canva) render prices with scripts or block servers, so customers can always pick "Other amount".

### Talking to customers

Operators can message the customer of an order from the admin view; customers reply with the button under the message or "Message us about this order". Messages are kept in `order_messages` and the last few show in the admin view. After their first order, customers are offered a Telegram "share phone number" button (own number only), shown to operators for calls.

### Credentials

- Encrypted with AES-256-GCM, key from `PAYCHI_ENCRYPTION_KEY` (never stored in the DB). The order ref is bound as associated data, so a ciphertext can't be moved to another order.
- Only operators can decrypt; each read is written to `audit_log`.
- Deleted when the order is completed, rejected or cancelled.
- In Telegram: the customer's message is deleted right after it's captured, the plaintext is dropped from the chat session at submit, and the operator copy is sent as a protected spoiler that self-deletes after 60 seconds. The bot only works in private chats.

## Telegram bot (`apps/telegram-bot`)

grammY, long polling. Session state (half-finished requests) is stored in Postgres (`kv_sessions`) so restarts don't lose it. Customer UI is Persian and English (`src/i18n.ts`); the operator panel is English for now. Core events drive notifications: customers get quotes and outcomes, operators get new requests and receipts (in DMs, or in `OPERATOR_CHAT_ID`).

## Adding the Mini App / website

Build an HTTP API on top of `createPaychi` (same services, `platform: 'miniapp'` or `'web'` users), validate Telegram `initData` for the Mini App, and subscribe to `orders.onEvent` for notifications.
