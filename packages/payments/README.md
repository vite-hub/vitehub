# @vite-hub/payments

`@vite-hub/payments` takes one-time payments with Stripe Checkout and runs your fulfilment code once per paid order. See the [Payments docs](https://vitehub.dev/docs/payments) for ViteHub app setup and guides.

## Exports

| Entry | Purpose |
| --- | --- |
| `@vite-hub/payments` | `definePayments()`, `stripe()`, `payments.checkout()`, `payments.get()`, `paymentsErrors` |
| `@vite-hub/payments/database` | `paymentsSchema`, `paymentsPostgresSchema`, `paymentsTableNames`, `createPaymentsStore()` |
| `@vite-hub/payments/runtime` | `createPaymentsRuntime()`, `installPayments()`, `installedPayments()` |
| `@vite-hub/payments/operations` | `paymentsOperations` for `payments.list`, `payments.get`, and `payments.retry` |
| `@vite-hub/payments/vite` | `hubPayments()`, which `vitehub()` adds for you, `usesPayments()`, `paymentsConsoleSection` |

## Server

Default-export a definition from `server/payments.ts`:

```ts [server/payments.ts]
import { definePayments, stripe } from "@vite-hub/payments"

export default definePayments({
  provider: stripe(),
  async onPaid(payment) {
    console.log(`Order ${payment.order} is paid. Attempt ${payment.attempts}.`)
  },
})
```

Open a Checkout Session from a route:

```ts fragment
import { payments } from "@vite-hub/payments"

const [error, checkout] = await payments.checkout({
  order: "order_1",
  amount: 1990,
  currency: "eur",
  name: "The book",
  successUrl: "https://example.com/thanks?session={CHECKOUT_SESSION_ID}",
  cancelUrl: "https://example.com/cart",
})
if (!error) return Response.redirect(checkout.url, 303)
```

## Behavior

- `checkout()` writes the `open` row before it calls Stripe, and sends an `Idempotency-Key` made from a digest of the order, the attempt, and a digest of the request body. A call with other parameters after a lost response gets a new session instead of a Stripe `400`. A second call for an open order reuses its session. A paid order returns `PAYMENTS_ALREADY_PAID`.
- Stripe sends events to `POST <base>_vitehub/payments/webhook`. The route checks the `Stripe-Signature` header with `STRIPE_WEBHOOK_SECRET` and finds the order by its Checkout Session id. An event for an unknown session answers `200`.
- `checkout.session.completed` and `checkout.session.async_payment_succeeded` mark the order `paid` when the payment status is `paid` or `no_payment_required`. The row keeps the amount that Stripe took, so a discount or a free order completes. An event in another currency answers `400` and changes nothing.
- Then `onPaid` runs. While it runs, the row is claimed for 5 minutes, and the same event answers `409`, so Stripe sends it again later. When `onPaid` returns, the order is `fulfilled`. When it throws, or the process stops, the next delivery after the claim ends runs it again with a higher `attempts`. An `onPaid` that runs longer than 5 minutes can run two times at the same moment. Stripe sends an event again for up to 3 days in live mode; after that, `vitehub payments retry <order>` runs `onPaid` for a `paid` order.
- `checkout.session.expired` and `checkout.session.async_payment_failed` mark the order `failed` only while it is `open` with that session. A late event does not change a paid order. A paid event that comes after the failed event of the same session still runs `onPaid`. A new checkout clears the old session, so its events do not change the new attempt.
- When the clock says that a session expired, `checkout()` asks Stripe first. `complete` returns `PAYMENTS_PROCESSING` and keeps the session, `expired` opens a new session, and `open` keeps the session. A processing bank payment keeps its session until `async_payment_failed`.
- `charge.refunded` records the refunded amount, and a full refund marks the order `refunded`. Refunds start in Stripe. The charge carries the order id and the creation time of its row in metadata, so a refund that comes before the paid event still finds the order. After a full refund, the paid event does not run `onPaid`. After a partial one, `onPaid` runs and gets `refundedAmount`. A refund of a charge that ViteHub did not open answers `200` and changes nothing.
- Deleting an Auth user clears the email and the user id of its orders. The rows stay for the accounts, and no later event stores an email on them again.

## Local driver

A development server without `STRIPE_SECRET_KEY` serves a local pay page instead of Stripe. Its **Pay** button calls the same completion code as the webhook route, with no signed event, so `onPaid` runs as in production. A built app never has the local page: without a key, `checkout()` returns `PAYMENTS_NOT_CONFIGURED`.
