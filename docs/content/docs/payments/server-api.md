---
title: Payments server API
description: Open a checkout, tie orders to signed-in users, read orders, and retry onPaid from server code, the CLI, or MCP.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `vite-hub/payments` | `payments`, `definePayments()`, `stripe()`, `polar()`, `paymentsErrors`, and the types, such as `PaymentProvider`. |

## checkout

`payments.checkout(input)` returns `[error, checkout]`:

| Field | Value |
| --- | --- |
| `url` | The payment page. Send the buyer to it. It is `null` when the provider gives a QR code. |
| `qr` | The text of the QR code, for a provider that gives one. Draw the code from it. It is `null` when there is a `url`, as with `stripe()`. |
| `session` | The id of the payment session. |
| `expiresAt` | When the session ends, in milliseconds since the epoch, or `null`. |

For a signed-in buyer, pass `user` with their Auth user id so account deletion clears personal data from their orders:

```ts [server/api/buy.post.ts]
import { requireAuth } from 'vite-hub/auth/server'
import { payments } from 'vite-hub/payments'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const [error, checkout] = await payments.checkout({
    order: `order-${crypto.randomUUID()}`,
    amount: 1990,
    currency: 'eur',
    name: 'Printed book',
    email: user.email,
    user: user.id,
    successUrl: 'https://shop.example/thanks?session={CHECKOUT_SESSION_ID}',
    cancelUrl: 'https://shop.example/cart',
  })
  if (error) throw error
  return checkout
})
```

| Field | Value |
| --- | --- |
| `order` | Your order id, 1 to 200 characters, unique per purchase and buyer. |
| `amount` | A whole number of 0 or more, in the smallest currency unit, such as cents. The provider sets the decimals per currency. For Stripe, `500` is 500 JPY, 5.00 EUR, 5.00 HUF, 5 ISK, 5 UGX, or 0.500 KWD. See [Stripe currencies](https://docs.stripe.com/currencies#minor-units). |
| `currency` | A three-letter ISO 4217 code, such as `eur`. |
| `name` | The line that the payer sees. |
| `email` | Optional. Stripe fills it in for the payer. |
| `user` | Optional. The Auth user id. When Auth deletes that user, ViteHub clears `user`, `email`, and `lastError` on their orders and keeps the rows for accounting. Later events and retries cannot restore the email or save `onPaid` error messages. A note about a payment in another currency, of another amount, or a second payment stays in `lastError`. |
| `successUrl`, `cancelUrl` | Absolute URLs. Stripe and the local pay page replace `{CHECKOUT_SESSION_ID}` with the session id. |
| `stripe` | Optional, only with `stripe()`. Extra [Checkout Session fields](/docs/payments/configure#stripe-checkout-options). |

ViteHub stores the order before it calls the provider. `stripe()` sends an idempotency key. Two calls for the same open order return the same session. After a session fails or the provider reports it expired, the next call opens a new session. A changed `successUrl`, `email`, or `stripe` option opens a new session only when no session is stored yet.

Each error carries its HTTP status and diagnostic code, so `throw error` in a route answers with that status. See [Payments diagnostics](/docs/payments/diagnostics) for every code and fix.

## get

`payments.get(order)` returns `[error, payment]`. `payment.provider` is the `id` of the provider, such as `stripe`. `payment.status` is `open`, `paid`, `fulfilled`, `failed`, or `refunded`. `paid` means `onPaid` has not returned yet. If no order matches, it returns [`PAYMENTS_NOT_FOUND`](/docs/payments/diagnostics/payments_not_found).

For orders created with `user` above, check ownership before returning the order status. `payments.get()` does not check who made the request.

```ts [server/api/orders/[order].get.ts]
import { requireAuth } from 'vite-hub/auth/server'
import { payments, paymentsErrors } from 'vite-hub/payments'
import { defineEventHandler, getRouterParam, HTTPError } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const order = getRouterParam(event, 'order')
  if (!order) throw new HTTPError({ status: 400, message: 'Missing order id.' })
  const [error, payment] = await payments.get(order)
  if (error) throw error
  if (payment.user !== user.id) throw paymentsErrors.PAYMENTS_NOT_FOUND({ order })
  return { status: payment.status }
})
```

## sync

Call `await payments.sync(order)` on your server when the buyer returns from checkout. First verify ownership as in [get](#get). Use the order ID from your app. A redirect or a session ID from the browser cannot prove payment.

The result is the same pair as `get()`. Stripe and Polar check the stored session with the provider and apply the current payment and refunds. A confirmed payment can run `onPaid`. Check for `fulfilled` before showing delivery. If a webhook arrives later, Payments skips delivery after a successful run. Keep the webhook enabled for buyers who close the tab.

This follows [Theo’s Stripe guide](https://github.com/t3dotgg/stripe-recommendations) for one-time orders. The stored session links the payment to the order, including for guests. For a signed-in buyer with an existing Stripe customer, pass the server’s customer ID in `stripe.customer` and omit `email`.

## The webhook route

`POST /_vitehub/payments/webhook` lets the provider verify the request, then finds the order by its session id. `stripe()` checks the `Stripe-Signature` header.

| Status | When |
| --- | --- |
| `200` | ViteHub applied the event, or the event changes nothing (such as a repeat or an unknown session). A paid session in another currency, or of another amount when the provider does not [allow it](/docs/payments/configure#your-own-provider), also answers `200`: the order stays `open` with no URL or QR code (so `checkout()` returns [`PAYMENTS_PROCESSING`](/docs/payments/diagnostics/payments_processing)), the reason is stored in `lastError`, and `onPaid` does not run. A second payment of one order answers `200` too, and `lastError` names it. |
| `400` | The signature or the body is invalid. |
| `409` | Another request is running `onPaid` for this order, or took the order after the 5-minute hold ended. The provider sends the event again later. |
| `500` | `onPaid` or the provider threw. The provider sends the event again later. |
| `503` | A key of the provider is not set, such as `STRIPE_WEBHOOK_SECRET`. |

## CLI and MCP

| Operation | Command | Use |
| --- | --- | --- |
| `payments.list` | `vitehub payments list [--status paid] [--limit 100]` | List orders, newest first. Default limit is `100`, maximum `500`. |
| `payments.get` | `vitehub payments get <order>` | Read one order, including `onPaid` run count and `lastError`. |
| `payments.retry` | `vitehub payments retry <order>` | Run `onPaid` again now for a `paid` order that no request holds. |

`payments.retry` returns a `fulfilled` order unchanged without running `onPaid`. When it cannot run (the order is `open`, `failed`, `refunded`, held by another active 5-minute claim, or lost its claim while `onPaid` ran), it returns [`PAYMENTS_RETRY_REFUSED`](/docs/payments/diagnostics/payments_retry_refused) with the reason. If `onPaid` throws, it returns [`PAYMENTS_ON_PAID_FAILED`](/docs/payments/diagnostics/payments_on_paid_failed) with the error in `cause`.

The MCP server exposes the same operations as tools.
