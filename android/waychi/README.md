# Waychi (Android)

Card-to-card for the Paychi Gateway. Install it on the phone that receives the bank's
deposit SMS for the card customers pay to. Each deposit SMS is sent to the gateway
(`POST /api/gateway/deposits`), which matches the exact amount to the customer's payment
and confirms it without a receipt.

- Sends only deposit messages (واریز / انتقال / +amount). One-time passwords and personal
  messages never leave the phone. Optionally limit it to the bank's sender numbers.
- https only: the gateway token never travels in clear text (the server refuses it too).
- Messages wait in a queue on the phone when there is no internet and go out later.
  The server ignores duplicates.
- Android 6+. Not for Google Play (SMS permission); install the APK directly.

## Setup on the phone

1. Install the APK (GitHub → Actions → "Waychi Android" → Artifacts → `waychi-apk`).
2. Allow "receive SMS" when asked. On Xiaomi/Huawei/Samsung also turn off battery
   optimisation for Waychi, or the phone may stop it in the background.
3. Enter the gateway address (`https://<site>`), the token (`PAYCHI_GATEWAY_TOKEN` from the
   server's `.env`), and optionally the card id from `paychi.json` (e.g. `mellat1`).
4. Tap "بررسی اتصال". The log shows every message sent.

## Build

`gradle assembleDebug` with the Android SDK (compileSdk 35), or let the GitHub workflow
build it. Release signing comes from CI secrets; never commit a keystore (the repo is public).
