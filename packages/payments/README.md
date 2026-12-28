# @vite-hub/payments

`@vite-hub/payments` takes one-time payments with Stripe Checkout, Polar, or [your own provider](https://vitehub.dev/docs/payments/configure#your-own-provider), stores each order in your ViteHub Database, and runs `onPaid` until it returns (skipping repeat events after it succeeds). For subscriptions, use the `stripe()` plugin from `@better-auth/stripe` in Auth. See the [Payments docs](https://vitehub.dev/docs/payments) for ViteHub app setup and guides.

## Exports

| Entry | Purpose |
| --- | --- |
| `@vite-hub/payments` | `definePayments()`, `stripe()`, `polar()`, `payments.checkout()`, `payments.sync()`, `payments.get()`, `paymentsErrors`, and the type `PaymentProvider` |
| `@vite-hub/payments/database` | `paymentsSchema`, `paymentsPostgresSchema`, `paymentsTableNames`, `createPaymentsStore()` |
| `@vite-hub/payments/runtime` | `createPaymentsRuntime()`, `installPayments()`, `installedPayments()` |
| `@vite-hub/payments/operations` | `paymentsOperations` for `payments.list`, `payments.get`, and `payments.retry` |
| `@vite-hub/payments/vite` | `hubPayments()`, which `vitehub()` adds for you, `usesPayments()`, `paymentsConsoleSection` |

## Server

Default-export a definition from `server/payments.ts`. Because a crash or a run longer than 5 minutes can run `onPaid` again, make fulfilment safe to run twice, keyed by `payment.order`:

```ts [server/payments.ts]
import { definePayments, stripe } from "@vite-hub/payments"

export default definePayments({
  provider: stripe(),
  async onPaid(payment) {
    console.log(`Order ${payment.order} is paid. Attempt ${payment.attempts}.`)
  },
})
```

Open a checkout from a route. Pass your configured app origin (for example, `http://localhost:3000` in development) as `appOrigin`. Pass a unique `order` id (1 to 200 characters) per purchase, and pass `user` for a signed-in Auth user so deleting their account clears personal data from their orders:

```ts [buy.ts]
import { payments } from "@vite-hub/payments"

export async function startCheckout(appOrigin: string, userId?: string) {
  const [error, checkout] = await payments.checkout({
    order: `order-${crypto.randomUUID()}`,
    amount: 1990,
    currency: "eur",
    name: "The book",
    user: userId,
    successUrl: `${appOrigin}/thanks?session={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${appOrigin}/cart`,
  })
  if (error) return Response.json({ error: error.message }, { status: error.status ?? 500 })
  return checkout.url === null ? Response.json({ qr: checkout.qr }) : Response.redirect(checkout.url, 303)
}
```

`stripe()` always gives a `url`. A provider that shows a QR code gives its text in `qr`, and `url` is `null`.

## Behavior

These are the rules with `stripe()`. Another provider gets the same ones for its sessions and events, and a payment of another amount than `amount` also holds the order, unless the provider sets `allowAmountDifference`.

- `checkout()` writes the `open` row before calling Stripe and sends an `Idempotency-Key` made from a digest of the order, the attempt, and a digest of the request body. A call with other parameters after a lost response gets a new session instead of a Stripe `400`. A second call for an open order reuses its session. A paid order returns `PAYMENTS_ALREADY_PAID`.
- Stripe sends events to `POST <base>_vitehub/payments/webhook`. The route checks the `Stripe-Signature` header with `STRIPE_WEBHOOK_SECRET` and finds the order by its Checkout Session id. An event for an unknown session answers `200`.
- `checkout.session.completed` and `checkout.session.async_payment_succeeded` mark the order `paid` when the payment status is `paid` or `no_payment_required`. The row keeps the amount that Stripe took, so a discount or a free order completes. A paid session in another currency answers `200`, skips `onPaid`, and holds the order `open` with no checkout URL and the reason in `lastError`.
- Then `onPaid` runs. While it runs, the row is claimed for 5 minutes, and the same event answers `409` so Stripe sends it again later. When `onPaid` returns, the order is `fulfilled`. When `onPaid` throws, the claim ends at once and the next delivery runs it again with a higher `attempts`. Only when the process stops inside `onPaid` does the next delivery wait until the 5-minute claim ends. An `onPaid` that runs longer than 5 minutes can run two times at the same moment. Stripe retries an event for up to 3 days in live mode; after that, `vitehub payments retry <order>` runs `onPaid` for an unheld `paid` order, returns a `fulfilled` order unchanged, and returns `PAYMENTS_RETRY_REFUSED` with the reason for an `open`, `failed`, `refunded`, or held order.
- `checkout.session.expired` and `checkout.session.async_payment_failed` mark the order `failed` only while it is `open` with that session. A late event does not change a paid order. A paid event that comes after the failed event of the same session still runs `onPaid`. A late failed event of an old session does not change the new attempt. A paid event of an old session still pays the order, because `vitehub_payment_sessions` keeps every session. When the payer pays two sessions, `onPaid` runs for the first one, and `lastError` names the second one.
- When the clock says a session expired, `checkout()` asks Stripe first. `complete` returns `PAYMENTS_PROCESSING` and keeps the session, `expired` opens a new session, and `open` keeps the session. A processing bank payment keeps its session until `async_payment_failed`.
- `charge.refunded` records the refunded amount, and a full refund marks the order `refunded`. Refunds start in Stripe. The charge carries the order id and the creation time of its row in metadata, so a refund that comes before the paid event still finds the order. After a full refund, the paid event does not run `onPaid`. After a partial one, `onPaid` runs and gets `refundedAmount`. A refund of a charge that ViteHub did not open answers `200` and changes nothing.
- When `onPaid` throws for the first time for an order, a webhook that lists `@payment.failed` gets an alert with the order and the error code, but not the message, which can quote customer data. Later runs of the same order send none. See [Failure alerts](https://vitehub.dev/docs/webhooks/failure-alerts).
- Deleting an Auth user clears `user`, `email`, and `lastError` on their orders. The rows stay for accounting. Later events and retries cannot restore the email or save `onPaid` error messages. A note about a payment in another currency, of another amount, or a second payment stays in `lastError`.

## Polar

Use `provider: polar({ sandbox: true })` with a one-time product in [Polar Sandbox](https://sandbox.polar.sh). Set `POLAR_PRODUCT_ID`, `POLAR_ACCESS_TOKEN`, and `POLAR_WEBHOOK_SECRET` on the server. [Configure webhooks](https://vitehub.dev/docs/payments/configure#polar) before taking payments. Use `polar()` with production credentials for live orders.

For both Stripe and Polar, call `payments.sync(order)` on the server after checking the returning buyer owns that order. This reads the provider's current payment and refund data. The signed webhook handles buyers who never return.

## Local driver and webhook testing

A development server without `STRIPE_SECRET_KEY` serves a local pay page instead of Stripe, returning an absolute `checkout.url` (also when the provider of the app gives a QR code) on the origin of `successUrl`. Its **Pay** button calls the same completion code as the webhook route, with no signed event, so `onPaid` runs as in production. To test real Stripe webhooks locally, set a test `STRIPE_SECRET_KEY` (`sk_test_…`), run `stripe listen --forward-to localhost:3000/_vitehub/payments/webhook`, and put the printed signing secret in `STRIPE_WEBHOOK_SECRET`. A built app never has the local page: without a key, `checkout()` returns `PAYMENTS_NOT_CONFIGURED`.
