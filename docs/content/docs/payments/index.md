---
title: Payments
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Take one-time payments with Stripe Checkout, keep each order in your Database, and run your paid hook once for each order.
navigation.order: 1
icon: i-lucide-credit-card
---

::product-hero{install="vitehub add payments" headline="Take a payment and fulfil it once." tagline="Add `server/payments.ts`, call `payments.checkout()`, and ViteHub runs `onPaid` once when Stripe says the order is paid."}
  :landing-demo{name="payments"}
::

## Use it when

| You need | Use |
| --- | --- |
| One-time Stripe Checkout payments for orders that your app owns | Payments |
| A paid hook that runs once, even when Stripe sends an event again | Payments |
| Subscriptions and their billing portal | [`stripe()` from `@better-auth/stripe`](/docs/auth/configure#add-fields-and-plugin-tables) in Auth |
| Invoices | The Stripe API |
| Webhooks from other services | [Webhooks](/docs/webhooks) |

## Hosts

::support-matrix{rows="payments"}
::

Payments runs on every host with a ViteHub [Database](/docs/database). Read [Payments hosts](/docs/payments/hosts).

## What you get

- [`payments.checkout()`](/docs/payments/server-api#checkout) opens one Stripe Checkout Session for each order, also when two requests start at the same time.
- A signed webhook route at `/_vitehub/payments/webhook`. It runs [`onPaid`](/docs/payments/configure#onpaid) for each paid order until `onPaid` returns.
- A local checkout page on the dev server, so you can pay with no Stripe account.
- The `vitehub payments` commands, MCP tools, and a Console section that list orders and run `onPaid` again.
- [Diagnostics](/docs/payments/diagnostics) for each error.

## Limits

- Payments takes one-time payments. It does not do subscriptions or refunds. It records refunds that you make in Stripe.
- `onPaid` must be safe to run again for the same order. A crash inside `onPaid` makes ViteHub run it again later.

See [Limits and errors](/docs/payments/limits-and-errors).

## Next

- [Take your first payment](/docs/payments/get-started)
- [Read the server API](/docs/payments/server-api)

::agent-only
Use Payments for one-time Stripe Checkout payments. Install it with `vitehub add payments`. It writes `server/payments.ts` with `definePayments({ provider: stripe(), onPaid })` and turns the Database on. Run `vitehub database generate` for the `vitehub_payments` table.

Call `payments.checkout({ order, amount, currency, name, successUrl, cancelUrl })` from `vite-hub/payments` in server code. It returns `[error, { url, session }]`. Send the buyer to `url`. `amount` is in the smallest currency unit, such as cents. The same `order` gives the same session until it expires.

Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` on the server. Point the Stripe webhook at `<origin>/_vitehub/payments/webhook` with the events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, and `charge.refunded`. On the dev server without `STRIPE_SECRET_KEY`, `checkout()` returns a local page that pays the order.

`onPaid(payment)` runs after Stripe confirms the payment, until it returns. It gets the stored order, and `paidAmount` is what the payer paid. If it throws or the process stops, the webhook answers 500 or 409, and the next Stripe retry runs it again. Make it safe to repeat. `vitehub payments retry <order>` runs it again for a paid order.

For subscriptions, use the `stripe()` plugin from `@better-auth/stripe` in `server/auth.ts`. Auth generates its tables.
::
