# Payment Gateway (درگاه پرداخت پی‌چی)

The gateway is Paychi's shared money-in layer and the payment method for Paychi orders
(it replaces Fepays). Every product (pay any link, cash-out, catalog, later Subscription
Manager) collects rial through it.

Phase 1 is **card-to-card with automatic matching**. Online Shaparak payment (Zibal,
Zarinpal or a bank IPG) plugs in later through `OnlineProvider` in
`packages/core/src/gateway/provider.ts`, once Paychi has a merchant account.

## How a card-to-card payment works

1. The customer picks the Paychi Gateway. The gateway picks a card (least received today,
   under its `dailyLimit`) and reserves a unique amount: the price rounded to 10,000
   rials plus `slot × uniqueStep` rials (default 1,000 to 99,000 rials).
2. The bot shows the card number, holder, bank and the exact amount.
3. The bank's SMS for that card reaches Paychi (an operator pastes it with `/deposit`, or a
   forwarder app posts it to `/api/gateway/deposits` once the site has https). The bot
   matches amount + card + time window and marks the order paid. The customer gets the
   usual "paid" message.
4. Anything that doesn't match exactly (wrong amount, unreadable SMS, money for a
   cancelled order) goes to operators: `/gateway` lists it, **Match to an order** or **Ignore**.
5. A receipt confirmed by hand (**Payment OK**) also closes the payment and books the rial.

Card-to-card is hidden from customers until at least one enabled card is configured.

## Setup

Cards live in the config file, outside the code folder so deploys never overwrite it.
Docker compose mounts `PAYCHI_DATA_DIR` (default `./data`) read-only at `/data`, and
`PAYCHI_CONFIG=/data/paychi.json`. On the server: `/opt/paychi-data/paychi.json`, folder 750 and file 640, both owned root:1000
(the containers run as uid 1000).
Start from `config/paychi.example.json` and fill in:

```json
"gateway": {
  "cards": [
    { "id": "mellat1", "bank": { "en": "Mellat", "fa": "ملت" }, "number": "6104-33xx-xxxx-xxxx",
      "holder": "Name on card", "smsHints": ["1234"], "dailyLimit": 1000000000 }
  ],
  "uniqueStep": 1000, "uniqueSlots": 99, "graceMinutes": 60
}
```

`smsHints` are digits the bank SMS shows for this card's account (usually the last 4).
Card numbers go on the server only: never in git or chat.

### Automatic SMS intake

Needs https in front of the site (a proxy you run, with `TRUST_PROXY=1`) or a forwarder
on the same machine; plain http is refused so the token can't be sniffed. Set
`PAYCHI_GATEWAY_TOKEN` and point an SMS forwarder app on the phone that receives the
bank SMS at:

```
POST https://<site>/api/gateway/deposits
Authorization: Bearer <PAYCHI_GATEWAY_TOKEN>
{"text": "<the SMS>", "card": "mellat1"}
```

Until then, operators paste SMS into the bot with `/deposit`.

## Online payment (Zarinpal)

Customers pick «پرداخت آنلاین», go to the Shaparak page, and come back to
`/api/gateway/ipg/callback?ref=PY-…`. The callback alone proves nothing: the server calls Zarinpal's
verify (code 100 = paid now, 101 = already verified) and only then pays the order or fills the wallet.
A reload of the callback page is harmless. Money for an order that was cancelled meanwhile goes to the
customer's wallet. The rial is booked on the ledger account `ipg:zarinpal` until Zarinpal settles it to
the bank; sell it for USDT with `/convert ipg:zarinpal <rials> <usdt>`.

Setup (in `.env`, then `docker compose up -d`):

1. `PAYCHI_PUBLIC_URL=https://<site>`: the website address registered in the Zarinpal panel.
2. `PAYCHI_ZARINPAL_SANDBOX=1` and any 36-character `PAYCHI_ZARINPAL_MERCHANT` to try it with test money.
3. With the real merchant id from the Zarinpal panel, set `PAYCHI_ZARINPAL_SANDBOX=` (empty) for real money.

Where it shows up: the bot's order page gets a «💳 پرداخت آنلاین» link button, the portal shows
«پرداخت آنلاین در درگاه بانک» (and goes straight to the bank after the method is picked), and wallet
top-ups offer online payment too. Portal API: `POST /api/my/orders/<ref>/pay-online` → `{ redirectUrl }`.

## Treasury (rial → USDT → HOTLEVER)

Every movement is a balanced ledger group (`ledger_entries`). `/gateway` shows balances.

- `/convert mellat1 120,000,000 1,000`: rial sold from a card, USDT bought at the exchange.
- `/transfer exchange hotlever 1,000 0xTXHASH`: USDT sent on-chain (HOTLEVER accepts USDT BEP-20 only).

The same ledger will carry cash-out (payouts to customers) in the reverse direction.

## Bank SMS parsing

`parseBankSms` looks for a deposit word (واریز, انتقال به, +) next to an amount and skips
balance lines (مانده, موجودی). Withdrawals, purchases and messages with two different
deposit amounts return null and go to an operator. Bank formats were not checked against
real messages yet: add a few real (anonymised) SMS per bank as tests.

## Web API (the website and the coming app use the same gateway)

The token a visitor gets from `POST /api/requests` is their key to that order once it exists:

- `GET /api/requests/<token>/pay`: status, total, the payment options in menu order
  (online, card to card, crypto; `soon: true` for ones not connected yet), demo flag, and,
  once a method is chosen, the reserved exact amount, deadline and card (bank, number, holder).
- `POST /api/requests/<token>/pay` with `{"method": "card_irr"}`: choose a method.
- `POST /api/requests/<token>/demo-pay`: demo mode only, marks the order paid with no money.

## Demo mode

`PAYCHI_PAYMENTS_DEMO=1` (or `gateway.demo: true`): staff only. Operators and admins see every
option, a demo card when no real card is set, and a "demo payment" button; customers see only
real methods and can't demo-pay. `PAYCHI_PAYMENTS_DEMO=all` (`demoFor: "everyone"`): everyone,
including the website's `/demo-pay`; use it only on a demo install.
