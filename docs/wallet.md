# Paychi Wallet

One balance per customer and currency, shared by every Paychi product (Paychi, Cashchi, Waychi,
Subchi, Hesabchi, Shopchi) and every client (Telegram bot, website portal `/my`, the coming app).
Code: `packages/core/src/wallet/service.ts` (`paychi.wallet`).

## Money flows

| What | How | Ledger (real money only) |
|---|---|---|
| Top-up | Paychi Gateway payment with purpose `wallet_topup`: card-to-card gets a unique amount on a Paychi card and is matched from the bank SMS like an order. The customer gets exactly what arrived. | `card:<id>` +, `wallet:<user>` − |
| Pay an order | `wallet` is one more payment method at the payment step (`orders.paymentOptions`). Choosing it takes the price and marks the order paid at once. | `wallet:<user>` +, `customers` − |
| Other products | `wallet.spend(userId, { amountMinor, product, idemKey })` and `wallet.refund(...)`. | `wallet:<user>` ⇄ `product:<name>` |
| Order rejected after payment | Paid amount goes back to the wallet automatically (`wallet.refundOnReject`). | `customers` +, `wallet:<user>` − |
| Late payment | Money that arrives for an order that was closed meanwhile goes to the wallet (`wallet.orphansToWallet`). | same |
| Cash-out | Customer asks (bot or portal): amount is held, operators get an alert, then Sent (`card:<id>` or `exchange`) or Reject (money back). | `wallet:<user>` +, `payouts` −, then `payouts` +, source − |

`wallet:*` accounts are summed into one `wallets` line in `/gateway`.

## Demo money

Demo top-ups (`PAYCHI_PAYMENTS_DEMO`) add *demo* balance: it pays test orders (they get the usual
TEST alert) but is never booked and can never be cashed out. Before real customers, an operator
runs `/walletdemo reset` to remove every demo balance.

## Where customers see it

- Bot: 👛 Wallet in the main menu and `/wallet`: balance, top-up (presets or any amount), cash-out,
  history. At the payment step the wallet is the first option, or "top up X" with the missing amount.
- Portal: balance chip in the header, wallet card on the orders page, `#/wallet` page (top-up,
  cash-out, history), and "Pay from wallet" on an order's payment step.
- The anonymous request-link pay API never offers or accepts the wallet: only signed-in customers.

## Operators

`/payouts` (or Admin → 💸 Cash-outs) lists cash-outs waiting; Sent asks for the source account and the
bank tracking number. `/walletdemo reset` clears demo balances.

## Config (`wallet` in paychi.json, all optional)

`enabled` (true), `currencies` (["IRR"]; add "USDT" later), `roundTo` (10000), `minTopUp`
(1,000,000 rial), `maxTopUp` (100,000,000 rial), `minPayout` (5,000,000 rial), `refundOnReject`, `orphansToWallet`.
