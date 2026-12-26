---
title: Payments limits and errors
description: Know what Payments does not do, how it handles retries, currency holds, and late events, and where to find every error code.
navigation.title: Limits and errors
navigation.order: 6
icon: i-lucide-circle-alert
---

## Limitations

- Payments takes one-time payments with Stripe Checkout or [your own provider](/docs/payments/configure#your-own-provider). It has no subscriptions, invoices, or refund call. For subscriptions, use [`stripe()` from `@better-auth/stripe`](/docs/auth/configure#add-fields-and-plugin-tables) in Auth, with [its own webhook secret](/docs/payments/configure#use-it-with-better-auth-subscriptions). Refund at the provider. A `charge.refunded` event of Stripe records the refunded amount, and a full refund sets the status to `refunded`.
- One order has one amount and one currency. To change them, use a new order id.
- With `stripe()`, ViteHub does not compare `paidAmount` with `amount`. A discount or an order that needs no payment still completes. Compare them inside `onPaid` if you require full price. With your own provider, a payment of another amount does not run `onPaid`, unless the provider sets `allowAmountDifference`.

## Repeated and late events

- A repeated paid event does not run `onPaid` again after it returned.
- An `expired` or `async_payment_failed` event changes only an `open` order with that session. A late one leaves a paid order as it is. A paid event after the failed event of the same session still runs `onPaid`.
- ViteHub keeps every session of an order. When the buyer pays an old session after `checkout()` opened a new one, `onPaid` still runs. When the buyer pays both, `onPaid` runs for the first payment only, and `lastError` names the second one. Refund it at the provider.
- An event for a session that ViteHub did not open answers `200` and changes nothing. So does a `charge.refunded` event for a charge that ViteHub did not open, even when another app on the same Stripe account uses the same order ids.
- A refund can arrive before the paid event. After a full refund, the order is `refunded` and the paid event does not run `onPaid`. After a partial refund, the paid event runs `onPaid` with `refundedAmount` set.
- If the provider reports a payment in a currency different from the order's `currency` (for example Stripe with Adaptive Pricing on older API versions), or of an amount that it does not allow, the webhook answers `200`, skips `onPaid`, and holds the order `open` with no URL or QR code and the reason in `lastError`. A new `checkout()` for that order returns [`PAYMENTS_PROCESSING`](/docs/payments/diagnostics/payments_processing) so the buyer is not charged twice. Check the payment at the provider.
- When Auth deletes a user passed in `checkout({ user })`, ViteHub clears `user`, `email`, and `lastError` on their orders and keeps the rows for accounting. Later events and retries cannot restore the email or save `onPaid` error messages. A note about a payment in another currency, of another amount, or a second payment stays in `lastError`. A later `onPaid` run gets `email: null` and `user: null`.
- When the clock says a session expired, `checkout()` asks the provider for the session state before opening a new one. If the session is complete, `checkout()` returns [`PAYMENTS_PROCESSING`](/docs/payments/diagnostics/payments_processing) and keeps the session so its late event still completes the order. If Stripe refuses the call, `checkout()` returns [`PAYMENTS_CHECKOUT_FAILED`](/docs/payments/diagnostics/payments_checkout_failed). If the network fails, it returns [`PAYMENTS_STRIPE_UNREACHABLE`](/docs/payments/diagnostics/payments_stripe_unreachable). If your own provider throws, it returns [`PAYMENTS_PROVIDER_FAILED`](/docs/payments/diagnostics/payments_provider_failed). In each case it changes nothing.
- A bank payment that Stripe is still clearing keeps its session after the session expires. Only an `async_payment_failed` event opens the order again.

## When Stripe stops sending an event

To know at once that `onPaid` failed, list `@payment.failed` in a webhook. ViteHub sends it for the first failed run of an order. See [Failure alerts](/docs/webhooks/failure-alerts#payments).

In live mode, Stripe retries a webhook for up to 3 days. In a sandbox, it retries 3 more times over a few hours. After that:

- If `onPaid` failed each time, the order stays `paid`. `vitehub payments list --status paid` shows it. Fix the cause, then run `vitehub payments retry <order>` to run `onPaid` again. `payments.retry` returns a `fulfilled` order unchanged and returns [`PAYMENTS_RETRY_REFUSED`](/docs/payments/diagnostics/payments_retry_refused) with the reason when the order is `open`, `failed`, `refunded`, or held by another run.
- If your endpoint was down and no paid event arrived, the order stays `open`. Resend its `checkout.session.completed` event from the Stripe Dashboard, or `checkout.session.async_payment_succeeded` for a bank payment that settled later.

## Long `onPaid` runs

ViteHub holds an order for 5 minutes while `onPaid` runs. If the process crashes inside `onPaid`, the next retry after 5 minutes runs `onPaid` again. If `onPaid` is still running after 5 minutes, the next Stripe retry or `payments retry` starts a second `onPaid` for the same order at the same time. Write [idempotent fulfilment keyed by `payment.order`](/docs/payments/configure#onpaid), and keep `onPaid` short or hand long work to a [Queue](/docs/queue).

## Diagnostics

See [Payments diagnostics](/docs/payments/diagnostics) for each error code and how to fix it.
