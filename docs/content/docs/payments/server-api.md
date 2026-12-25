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
| `vite-hub/payments` | `payments`, `definePayments()`, `stripe()`, `paymentsErrors`, and the types. |

## checkout

`payments.checkout(input)` returns `[error, { url, session }]`. Send the buyer to `url`.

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
| `order` | Your order id, 1 to 200 characters, unique per purchase. |
| `amount` | A whole number of 0 or more, in the smallest currency unit, such as cents. Stripe sets the decimals per currency: `500` is 500 JPY, 5.00 EUR, 5.00 HUF, 5 ISK, 5 UGX, or 0.500 KWD. See [Stripe currencies](https://docs.stripe.com/currencies#minor-units). |
| `currency` | A three-letter ISO 4217 code, such as `eur`. |
| `name` | The line that the payer sees. |
| `email` | Optional. Stripe fills it in for the payer. |
| `user` | Optional. The Auth user id. When Auth deletes that user, ViteHub clears `user`, `email`, and `lastError` on their orders and keeps the rows for accounting. Later events and retries cannot restore the email or save `onPaid` error messages, but a currency mismatch can still set `lastError`. |
| `successUrl`, `cancelUrl` | Absolute URLs. `{CHECKOUT_SESSION_ID}` becomes the session id. |
| `stripe` | Optional. Extra [Checkout Session fields](/docs/payments/configure#stripe-checkout-options). |

ViteHub stores the order before calling Stripe and sends an idempotency key. Two calls for the same open order return the same session. After a session fails or Stripe reports it expired, the next call opens a new session. A changed `successUrl`, `email`, or `stripe` option opens a new session only when no session is stored yet.

Each error carries its HTTP status and diagnostic code, so `throw error` in a route answers with that status. See [Payments diagnostics](/docs/payments/diagnostics) for every code and fix.

## get

`payments.get(order)` returns `[error, payment]`. `payment.status` is `open`, `paid`, `fulfilled`, `failed`, or `refunded`. `paid` means `onPaid` has not returned yet. If no order matches, it returns [`PAYMENTS_NOT_FOUND`](/docs/payments/diagnostics/payments_not_found).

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

## The webhook route

`POST /_vitehub/payments/webhook` verifies the `Stripe-Signature` header, then finds the order by its Checkout Session id.

| Status | When |
| --- | --- |
| `200` | ViteHub applied the event, or the event changes nothing (such as a repeat or an unknown session). A paid session in another currency also answers `200`: the order stays `open` with no checkout URL (so `checkout()` returns [`PAYMENTS_PROCESSING`](/docs/payments/diagnostics/payments_processing)), the reason is stored in `lastError`, and `onPaid` does not run. |
| `400` | The signature or the body is invalid. |
| `409` | Another request is running `onPaid` for this order, or took the order after the 5-minute hold ended. Stripe sends the event again later. |
| `500` | `onPaid` threw. Stripe sends the event again later. |
| `503` | `STRIPE_WEBHOOK_SECRET` is not set. |

## CLI and MCP

| Operation | Command | Use |
| --- | --- | --- |
| `payments.list` | `vitehub payments list [--status paid] [--limit 100]` | List orders, newest first. Default limit is `100`, maximum `500`. |
| `payments.get` | `vitehub payments get <order>` | Read one order, including `onPaid` run count and `lastError`. |
| `payments.retry` | `vitehub payments retry <order>` | Run `onPaid` again now for a `paid` order that no request holds. |

`payments.retry` returns a `fulfilled` order unchanged without running `onPaid`. When it cannot run (the order is `open`, `failed`, `refunded`, held by another active 5-minute claim, or lost its claim while `onPaid` ran), it returns [`PAYMENTS_RETRY_REFUSED`](/docs/payments/diagnostics/payments_retry_refused) with the reason. If `onPaid` throws, it returns [`PAYMENTS_ON_PAID_FAILED`](/docs/payments/diagnostics/payments_on_paid_failed) with the error in `cause`.

The MCP server exposes the same operations as tools.
