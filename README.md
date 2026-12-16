# Razorpay Payment Integration

Cards, Google Pay, Apple Pay and UPI through Razorpay: a small, production-shaped integration in **TypeScript**: an Express API
and a React (Vite) checkout page. It shows the parts that matter in a real
payment integration:

- **Server-side orders.** The browser sends only a product id. The server sets
  the price and creates the Razorpay order.
- **Payment signature verification.** HMAC-SHA256 of `order_id|payment_id` with
  the key secret, compared in constant time against the order id *the server
  stored*.
- **Webhooks.** Signature check over the raw body, idempotency on
  `x-razorpay-event-id`, out-of-order safety (a late `payment.failed` never
  downgrades a paid order) and an amount check before marking an order paid.
- **Method-first checkout.** The customer picks Card, Google Pay, Apple Pay or
  UPI (QR / intent / UPI ID) and Razorpay Checkout opens on that method through
  `config.display` blocks.
- **Success, failure and cancelled states**, plus a live "webhook confirmed"
  indicator on the success screen.

> **Test mode only.** The server refuses to start with `rzp_live_` keys. No real
> money can move.

```
web/     React 19 + Vite checkout page (loads checkout.js on demand)
server/  Express 5 API: orders, verification, webhooks; memory or MongoDB store
```

## Quick start

Requirements: Node.js 22+ and a free Razorpay account (Test Mode).

```bash
npm install
cp server/.env.example server/.env   # then fill in your test keys
npm run dev                          # API on :4000, checkout on :5173
```

Open http://localhost:5173. Without keys the page still loads and says which
keys are missing; the Pay button stays disabled.

### Keys (`server/.env`)

| Variable | Where to find it |
| --- | --- |
| `RAZORPAY_KEY_ID` | Dashboard, **Test Mode**, Account & Settings → API Keys (`rzp_test_…`) |
| `RAZORPAY_KEY_SECRET` | Shown once when you generate the test key |
| `RAZORPAY_WEBHOOK_SECRET` | The secret you type when adding a webhook (it is *not* the key secret) |
| `MONGODB_URI` | Optional. Without it, orders live in memory and reset on restart |

`.env` files are gitignored; only `server/.env.example` is committed. The key
secret and webhook secret are read only by the server. The browser receives the
public key id and nothing else.

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | API (tsx watch) and Vite dev server together |
| `npm test` | Vitest: signature unit tests and API tests (orders, verify, webhooks) |
| `npm run typecheck` | `tsc --noEmit` for both packages |
| `npm run build` then `npm start` | Builds both; the API then also serves `web/dist` on :4000 |

## Payment methods, honestly

| Method | How it is configured | Works in test mode? |
| --- | --- | --- |
| **Card** | Block with `{ method: 'card' }` | Yes, with the test cards below |
| **UPI: QR** | `{ method: 'upi', flows: ['qr'] }` | Razorpay's test-mode docs don't say; try it with test keys |
| **UPI: intent** | `{ method: 'upi', flows: ['intent'] }` | Only on Android mobile web (Chrome), where Razorpay supports intent |
| **UPI: UPI ID (collect)** | `{ method: 'upi', flows: ['collect'] }` | Yes, with `success@razorpay` / `failure@razorpay` |
| **Google Pay** | `{ method: 'upi', flows: ['intent', 'qr'], apps: ['google_pay'] }` | As UPI above |
| **Apple Pay** | No block: Checkout opens with its default methods | **No.** Razorpay says Apple Pay does not work in test mode |

Notes:

- **Google Pay on Razorpay is UPI.** Standard Checkout lists Google Pay under
  UPI; it opens Google Pay by intent on Android mobile web. This project does
  not offer "Google Pay cards" (tokenised cards in the Google Pay sheet),
  because Razorpay Standard Checkout does not document it.
- **Apple Pay** needs, on the live account: international payments activated,
  Apple Pay enabled in the Dashboard (Account & Settings → International
  payments), and the domain verified. Apple fetches
  `https://<your-domain>/.well-known/apple-developer-merchantid-domain-association`
  and expects HTTP 200, `text/plain`, no redirects. Put the file Razorpay gives
  you in `server/well-known/` (gitignored) and the API serves it at that path.
  Razorpay documents no `config.display` instrument for Apple Pay: it shows up in
  Checkout by itself on Safari on Apple devices with Apple Pay set up. The Apple
  Pay tile in this demo therefore explains that, and opens the default method
  list.
- **UPI collect** is being phased out by NPCI (Razorpay cites 28 February 2026,
  with exemptions such as iOS app and mobile-web traffic). Prefer QR and intent
  in new integrations.

## Test data

From [Razorpay's test card page](https://razorpay.com/docs/payments/payments/test-card-details/)
(check it for the current list). Use any future expiry and any CVV. On the OTP
page, any 4 to 10 digits succeed and fewer than 4 digits fail.

| Card | Number |
| --- | --- |
| Visa (domestic, debit) | `4100 2800 0000 1007` |
| Mastercard (domestic, credit) | `5555 5100 0008 1006` |
| RuPay (credit) | `6527 6589 0000 1005` |
| Visa (international) | `4012 8888 8888 1881` |
| Visa, declined | `4100 2800 0006 0003` |

UPI IDs ([test UPI details](https://razorpay.com/docs/payments/payments/test-upi-details/)):
`success@razorpay` succeeds, `failure@razorpay` fails. In test mode Razorpay
treats a *cancelled* UPI payment as successful, so don't rely on cancel to test
failures.

## Webhooks

1. Expose the API on a public HTTPS URL. Razorpay rejects `localhost` and some
   tunnel and request-bin hosts (its docs name `ngrok.io`, `webhook.site` and
   `requestbin.com`), so use a tunnel on another domain (for example a
   Cloudflare Tunnel) or deploy the API.
2. Dashboard (Test Mode) → Account & Settings → Webhooks → Add:
   URL `https://<public-host>/api/webhooks/razorpay`, a secret of your choice
   (also put it in `RAZORPAY_WEBHOOK_SECRET`), events `payment.authorized`,
   `payment.captured`, `payment.failed`, `order.paid`.
3. Pay on the checkout page. The success screen switches to
   "payment.captured received and verified" when the webhook lands.

What the handler does:

- Reads the **raw** body (`express.raw`) and checks `X-Razorpay-Signature` =
  HMAC-SHA256(raw body, webhook secret). Re-serialised JSON would not match.
- Claims `x-razorpay-event-id` before processing. Retries of the same event
  answer `200 {"status":"duplicate"}`. With `MONGODB_URI`, the claim is an
  insert on a unique `_id`, so it is atomic across instances. If processing
  throws, the claim is released and a 500 lets Razorpay retry.
- Moves order status forward only (`created → attempted → failed/paid`, `paid`
  is final) because events can arrive out of order.
- Marks an order paid only if the captured amount and currency match the order.
- Acknowledges events for orders it does not know (for example payment links on
  the same account) so Razorpay stops retrying.

Try it locally without Razorpay:

```bash
BODY='{"event":"payment.failed","payload":{"payment":{"entity":{"id":"pay_x","order_id":"order_x","amount":4900,"currency":"INR"}}}}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$RAZORPAY_WEBHOOK_SECRET" | awk '{print $2}')
curl -s localhost:4000/api/webhooks/razorpay -H 'content-type: application/json' \
  -H "x-razorpay-signature: $SIG" -H 'x-razorpay-event-id: evt_local_1' -d "$BODY"
```

Send it twice: the second reply is `{"status":"duplicate"}`.

## API

| Route | Purpose |
| --- | --- |
| `GET /api/config` | Public settings: mode, key id, products, whether keys and webhook are set |
| `POST /api/orders` `{ productId }` | Creates a Razorpay order at the server's price (rate limited) |
| `POST /api/payments/verify` | Verifies the Checkout signature and marks the order paid |
| `GET /api/orders/:orderId` | Order status, including whether a webhook confirmed it |
| `POST /api/webhooks/razorpay` | Signed, idempotent webhook receiver |

## Security notes

- Secrets only in `server/.env`; the server never sends them or logs them.
- Live keys are refused at startup.
- Amounts come from the server catalogue; the client cannot set them.
- Verification signs the order id from the server's store, not the browser's.
- Constant-time comparisons (`crypto.timingSafeEqual`) for both signatures.
- Helmet with a CSP that only allows Razorpay's checkout hosts, JSON bodies
  capped at 16 KB, generic error messages (gateway errors are logged, not
  returned).

## Going live

1. Complete KYC and activate the Razorpay account; generate **live** keys.
2. Remove the test-key guard in `server/src/config.ts` deliberately, and keep
   live keys in a secret manager, not in files.
3. Serve the site and API over HTTPS on your own domain; set `CORS_ORIGIN`.
4. Add the live webhook with its own secret; use MongoDB (`MONGODB_URI`) or
   another durable store so orders and processed event ids survive restarts.
5. Decide on capture: Razorpay auto-captures by default; if you turn that off,
   capture authorised payments from the server.
6. Apple Pay: activate international payments, enable Apple Pay, host the domain
   file over HTTPS and verify the domain in the Dashboard.
7. UPI: offer QR and intent; collect only where NPCI's exemptions apply.
8. Reconcile: fetch payments or settlements from the API on a schedule, and
   handle refunds (`refund.processed`) if you offer them.

## References

- Standard Checkout integration: https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/
- Configure payment methods (`config.display`): https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/configure-payment-methods/
- Apple Pay: https://razorpay.com/docs/payments/payment-methods/apple-pay/
- UPI: https://razorpay.com/docs/payments/payment-methods/upi/
- Webhooks: https://razorpay.com/docs/webhooks/validate-test/

## License

MIT
