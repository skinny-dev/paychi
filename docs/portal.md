# Client portal (my.paychi.com)

The portal is where customers manage their Paychi orders in the browser, without Telegram:
sign up / sign in, turn a request from the front page into an order, pay, follow the status,
message support, add account login details, cancel. Telegram is one more way in, not a requirement.

## Where it runs

- Same process and database as the website (`apps/web`). Page: `apps/web/public/my.html`. API: `/api/my/*` (`apps/web/src/portal.ts`).
- Served at `/my` on the website (now: `http://<server>:8324/my`) and at `/` when the Host is `PORTAL_HOST`.
- For `my.paychi.com`: point the DNS name at the server, put an https proxy in front of the web container (it must pass `Host` and `X-Forwarded-Proto`), and set `PORTAL_HOST=my.paychi.com`, `PORTAL_URL=https://my.paychi.com/`, `SITE_URL=https://paychi.com/`, `TRUST_PROXY=1`. Over https the session cookie is marked `Secure`.

## Signing in (signing up is the same step)

| Way | Needs | Account it opens |
|---|---|---|
| Phone + SMS code | `PORTAL_SMS=kavenegar` or `smsir` with its key and template | The account that already has this phone (a phone shared with the bot counts), else a new one |
| Email + code | `SMTP_URL`, `MAIL_FROM` | The account with this verified email, else a new one |
| Google | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, a domain (Google refuses IP addresses) | Same Google account, else the account with that verified email, else a new one |
| Telegram | nothing extra | The Telegram account from the bot. The page shows a code, the bot asks “log in?” with the same code |
| Bot link | `PORTAL_URL` | `/panel` (or the Web panel button) in the bot sends a one-time link |
| Telegram widget | `PORTAL_TELEGRAM_WIDGET=1` + `/setdomain` in @BotFather | The Telegram account |

Codes: 5 digits, 5 minutes, 5 tries, one per minute, 3 per 10 minutes, 10 a day per phone/email. Only hashes are stored (`portal_codes`).
Sessions: random token in an HttpOnly, SameSite=Lax cookie, hash in `portal_sessions`, 30 days from last use. POSTs need the `x-paychi: 1` header (CSRF).

## Orders from the front page

`POST /api/requests` returns `portalUrl` (`<PORTAL_URL or /my/>?request=<token>`). The portal keeps the token through sign-in,
then calls `POST /api/my/requests/claim`, which creates the order on that account and opens its page.

## What customers never see

Stored login details (write-only: `POST /api/my/orders/:ref/credentials`, encrypted, operators reveal them in the bot),
operator notes on status changes, detected prices, and other customers' orders (they look like a missing order).

## Telegram side

The bot and the website are separate processes. When a customer acts on the portal, the website writes to `outbox`;
the bot reads it every `OUTBOX_POLL_SECONDS` and alerts operators (messages, cancellations) as it does for bot actions.
Customers with a Telegram account still get quote/paid/completed messages there. Website-only customers see updates on the portal.

## Not done yet

- Receipt upload on the website (card-to-card is matched automatically; receipts still go through the bot).
- Linking a website account to a Telegram account that later shares a different phone (they stay separate accounts).
- Email/SMS notifications to website-only customers when an order changes.
