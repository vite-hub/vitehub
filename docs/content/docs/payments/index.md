---
title: Payments
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Take one-time payments with Stripe Checkout, Polar, or your own payment provider, keep each order in your Database, and run your paid hook until it succeeds.
navigation.order: 1
icon: i-lucide-credit-card
---

::product-hero{install="vitehub add payments" headline="Take payments by link or QR code." tagline="Add `server/payments.ts`, call `payments.checkout()`, and ViteHub runs `onPaid` until it returns, skipping repeat events."}
  :landing-demo{name="payments"}
::

## How it works

::how-it-works
### [Open a checkout](/docs/payments/server-api#checkout)

Two calls for the same open order return the same session.

```ts [server/api/buy.post.ts] {2} fragment
const [error, checkout] = await payments.checkout({
  order: 'order-42', amount: 1990, currency: 'eur', name: 'Printed book',
  successUrl: 'https://shop.example/thanks', cancelUrl: 'https://shop.example/cart',
})
if (error) throw error
return checkout
```

```json
{ "url": "https://checkout.stripe.com/…", "qr": null, "session": "cs_…", "expiresAt": 1798588800000 }
```

### [Deliver when paid](/docs/payments/configure#onpaid)

A signed webhook runs `onPaid`. If it throws, Stripe sends the event again.

```ts [server/payments.ts] {3} fragment
export default definePayments({
  provider: stripe(),
  async onPaid(order) {
    await sendDownloadLink(order.email, order.order)
  },
})
```

| Webhook event | `onPaid` | Answer | `order-42` |
| --- | --- | --- | --- |
| Paid | Throws | `500` | `paid` |
| Paid, sent again | Runs again and returns | `200` | `fulfilled` |
| Paid, one more time | Does not run | `200` | `fulfilled` |
| Expired, late | Does not run | `200` | `fulfilled` |
::

## Use it when

| You need | Use |
| --- | --- |
| Stripe Checkout or [Polar](/docs/payments/configure#polar) | Payments |
| Bank QR payments | Payments with [your own provider](/docs/payments/configure#your-own-provider) |
| A paid hook with retries | Payments |
| Subscriptions and their billing portal | [`stripe()` from `@better-auth/stripe`](/docs/auth/configure#add-fields-and-plugin-tables) in Auth |
| Invoices | The Stripe API |
| Webhooks from other services | [Webhooks](/docs/webhooks) |

## Hosts

::support-matrix{rows="payments"}
::

Payments needs a ViteHub [Database](/docs/database). Read [Payments hosts](/docs/payments/hosts).

## Limits

- One-time payments only. Use [`stripe()` from `@better-auth/stripe`](/docs/auth/configure#add-fields-and-plugin-tables) in Auth for subscriptions, and refund at your payment provider.
- `onPaid` runs at least once: it can run again after a crash, error, or 5-minute timeout. Make fulfilment safe to run twice, [keyed by the order](/docs/payments/configure#onpaid).

See [Limits and errors](/docs/payments/limits-and-errors).

## Next

- [Take your first payment](/docs/payments/get-started)
- [Read the server API](/docs/payments/server-api)

::agent-only
Use Payments for one-time purchases with Stripe Checkout or Polar. Install it with `vitehub add payments`. It writes `server/payments.ts` with `definePayments({ provider: stripe(), onPaid })` and turns the Database on. Run `vitehub database generate` for the `vitehub_payments` and `vitehub_payment_sessions` tables. For Polar, set `provider: polar()`. For another payment service, pass an object of the type `PaymentProvider` as `provider`: `{ id, createSession, readSession, webhook }`.

Call `payments.checkout({ order, amount, currency, name, successUrl, cancelUrl, user })` from `vite-hub/payments` in server code. It returns `[error, { url, qr, session, expiresAt }]`. With `stripe()`, `qr` is `null`: send the buyer to `url`. With a QR provider, `url` is `null`: draw a QR code from the text in `qr`. `order` is 1 to 200 characters, unique per purchase. `amount` is in the smallest currency unit, such as cents. Pass `user` for a signed-in Auth user so deleting their account clears `user`, `email`, and `lastError` from their orders. The same `order` gives the same session until it expires.

On the dev server without `STRIPE_SECRET_KEY`, `checkout()` returns a local pay page with no Stripe account. To test real Stripe webhooks locally, set a test `STRIPE_SECRET_KEY` (`sk_test_...`), run `stripe listen --forward-to localhost:3000/_vitehub/payments/webhook`, and put its printed signing secret in `STRIPE_WEBHOOK_SECRET`. In production, set both variables and point the Stripe Dashboard webhook at `<origin>/_vitehub/payments/webhook` with `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, and `charge.refunded`.

`onPaid(payment)` is at-least-once: it runs after the provider confirms the payment until it returns, then repeats are ignored. If it throws, the process stops, or a run lasts over 5 minutes, the next retry runs it again. Key fulfilment by `payment.order` so running it twice is safe. A paid session in another currency, or of another amount with a provider that does not set `allowAmountDifference`, answers 200, skips `onPaid`, and holds the order `open` with the reason in `lastError`. `vitehub payments retry <order>` runs `onPaid` again for an unheld `paid` order, returns a `fulfilled` order unchanged, and returns `PAYMENTS_RETRY_REFUSED` with the reason for an `open`, `failed`, `refunded`, or held order.

For subscriptions, use the `stripe()` plugin from `@better-auth/stripe` in `server/auth.ts` with its own webhook endpoint and secret.
::
