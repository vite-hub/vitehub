---
title: Payments
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Take one-time payments with Stripe Checkout or your own payment provider, keep each order in your Database, and run your paid hook until it succeeds.
navigation.order: 1
icon: i-lucide-credit-card
---

::product-hero{install="vitehub add payments" headline="Take one-time payments with Stripe Checkout." tagline="Add `server/payments.ts`, call `payments.checkout()`, and ViteHub runs `onPaid` until it returns, skipping repeat events."}
  :landing-demo{name="payments"}
::

## Use it when

| You need | Use |
| --- | --- |
| One-time Stripe Checkout payments for orders that your app owns | Payments |
| Another payment service, such as a bank that gives a QR code | Payments with [your own provider](/docs/payments/configure#your-own-provider) |
| A paid hook that runs until it succeeds and skips repeats after it returns | Payments |
| Subscriptions and their billing portal | [`stripe()` from `@better-auth/stripe`](/docs/auth/configure#add-fields-and-plugin-tables) in Auth |
| Invoices | The Stripe API |
| Webhooks from other services | [Webhooks](/docs/webhooks) |

## Hosts

::support-matrix{rows="payments"}
::

Payments runs on every host with a ViteHub [Database](/docs/database). Read [Payments hosts](/docs/payments/hosts).

## What you get

- [`payments.checkout()`](/docs/payments/server-api#checkout) opens one payment session per order, even under concurrent requests.
- Signed webhook at `/_vitehub/payments/webhook` runs [`onPaid`](/docs/payments/configure#onpaid) until it returns, then ignores repeats.
- Local pay page in dev so you can pay with no Stripe account.
- A Console view lists orders; the `vitehub payments` CLI and `payments.retry` MCP tool inspect and retry them.
- [Diagnostics](/docs/payments/diagnostics) for each error.

## Limits

- One-time payments only. Use [`stripe()` from `@better-auth/stripe`](/docs/auth/configure#add-fields-and-plugin-tables) in Auth for subscriptions, and refund at your payment provider.
- `onPaid` runs at least once: it can run again after a crash, error, or 5-minute timeout. Make fulfilment safe to run twice, [keyed by the order](/docs/payments/configure#onpaid).

See [Limits and errors](/docs/payments/limits-and-errors).

## Next

- [Take your first payment](/docs/payments/get-started)
- [Read the server API](/docs/payments/server-api)

::agent-only
Use Payments for one-time Stripe Checkout payments. Install it with `vitehub add payments`. It writes `server/payments.ts` with `definePayments({ provider: stripe(), onPaid })` and turns the Database on. Run `vitehub database generate` for the `vitehub_payments` and `vitehub_payment_sessions` tables. For another payment service, pass an object of the type `PaymentProvider` as `provider`: `{ id, createSession, readSession, webhook }`.

Call `payments.checkout({ order, amount, currency, name, successUrl, cancelUrl, user })` from `vite-hub/payments` in server code. It returns `[error, { url, qr, session, expiresAt }]`. With `stripe()`, `qr` is `null`: send the buyer to `url`. With a QR provider, `url` is `null`: draw a QR code from the text in `qr`. `order` is 1 to 200 characters, unique per purchase. `amount` is in the smallest currency unit, such as cents. Pass `user` for a signed-in Auth user so deleting their account clears `user`, `email`, and `lastError` from their orders. The same `order` gives the same session until it expires.

On the dev server without `STRIPE_SECRET_KEY`, `checkout()` returns a local pay page with no Stripe account. To test real Stripe webhooks locally, set a test `STRIPE_SECRET_KEY` (`sk_test_...`), run `stripe listen --forward-to localhost:3000/_vitehub/payments/webhook`, and put its printed signing secret in `STRIPE_WEBHOOK_SECRET`. In production, set both variables and point the Stripe Dashboard webhook at `<origin>/_vitehub/payments/webhook` with `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, and `charge.refunded`.

`onPaid(payment)` is at-least-once: it runs after the provider confirms the payment until it returns, then repeats are ignored. If it throws, the process stops, or a run lasts over 5 minutes, the next retry runs it again. Key fulfilment by `payment.order` so running it twice is safe. A paid session in another currency, or of another amount with a provider that does not set `allowAmountDifference`, answers 200, skips `onPaid`, and holds the order `open` with the reason in `lastError`. `vitehub payments retry <order>` runs `onPaid` again for an unheld `paid` order, returns a `fulfilled` order unchanged, and returns `PAYMENTS_RETRY_REFUSED` with the reason for an `open`, `failed`, `refunded`, or held order.

For subscriptions, use the `stripe()` plugin from `@better-auth/stripe` in `server/auth.ts` with its own webhook endpoint and secret.
::
