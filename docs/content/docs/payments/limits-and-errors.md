---
title: Payments limits and errors
description: Know what Payments does not do, how it handles repeated and late events, and which errors it returns.
navigation.title: Limits and errors
navigation.order: 6
icon: i-lucide-circle-alert
---

## Limitations

- Payments takes one-time payments with Stripe Checkout. It has no subscriptions, invoices, or refund call. For subscriptions, use [`stripe()` from `@better-auth/stripe`](/docs/auth/configure#add-fields-and-plugin-tables) in Auth, with [its own webhook secret](/docs/payments/configure#use-it-with-better-auth-subscriptions). Refund in Stripe. A `charge.refunded` event records the refunded amount, and a full refund sets the status to `refunded`.
- One order has one amount and one currency. To change them, use a new order id.
- ViteHub does not compare the paid amount with the order amount. A discount or an order that needs no payment still completes. Compare `paidAmount` with `amount` in `onPaid`.

## Repeated and late events

- A repeated paid event does not run `onPaid` again after it returned.
- An `expired` or `async_payment_failed` event changes only an open order with that session. A late one leaves a paid order as it is. A paid event after the failed event of the same session still runs `onPaid`.
- An event for a session that ViteHub did not open answers 200 and changes nothing. So does a `charge.refunded` event for a charge that ViteHub did not open, also when another app on the same Stripe account uses the same order ids.
- A refund can come before the paid event. After a full refund, the order is `refunded` and the paid event does not run `onPaid`. After a partial refund, the paid event runs `onPaid`, and the payment has the `refundedAmount`.
- After you delete the user of an order, no later event or retry stores an email on that order, and `onPaid` gets `email: null`.
- When the clock says that a session expired, `checkout()` asks Stripe for the state of the session before it opens a new one. If Stripe completed the session, `checkout()` returns `PAYMENTS_PROCESSING` and keeps the session, so its late event still completes the order. If Stripe refuses the call, `checkout()` returns `PAYMENTS_CHECKOUT_FAILED`. If the network fails, it returns `PAYMENTS_STRIPE_UNREACHABLE`. In both cases it changes nothing.
- A bank payment that Stripe is still clearing keeps its session after the session expires. Only an `async_payment_failed` event opens the order again.

## When Stripe stops sending an event

In live mode, Stripe sends an event again for up to 3 days. In a sandbox, it tries 3 more times in a few hours. After that:

- If `onPaid` failed each time, the order stays `paid`. `vitehub payments list --status paid` shows it. Fix the cause, then run `vitehub payments retry <order>` to run `onPaid` again.
- If your endpoint was down and no paid event arrived, the order stays `open`. Resend its `checkout.session.completed` event from the Stripe Dashboard.

## Long `onPaid` runs

ViteHub holds an order for 5 minutes while `onPaid` runs. If `onPaid` is still running after 5 minutes, the next Stripe retry or `payments retry` starts a second `onPaid` for the same order at the same time. Keep `onPaid` short, or send long work to a [Queue](/docs/queue).

## Errors

Each runtime error has a code and a fix. See [Payments diagnostics](/docs/payments/diagnostics). When the `vitehub_payments` table is missing, `PAYMENTS_STORE_FAILED` asks you to run `vitehub database generate` and apply the migration.
