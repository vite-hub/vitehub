---
title: Payments server API
description: Open a checkout, read an order, and run the paid hook again from server code, the CLI, or MCP.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `vite-hub/payments` | `payments`, `definePayments()`, `stripe()`, and the types. |

## checkout

`payments.checkout(input)` returns `[error, { url, session }]`. Send the buyer to `url`.

| Field | Value |
| --- | --- |
| `order` | Your order id, 1 to 200 characters. |
| `amount` | A whole number of 0 or more, in the smallest currency unit, such as cents. Stripe sets the decimals per currency: `500` is 500 JPY, 5.00 EUR, 5.00 HUF, 5 ISK, 5 UGX or 0.500 KWD. See [Stripe currencies](https://docs.stripe.com/currencies#minor-units). |
| `currency` | A three-letter ISO 4217 code, such as `eur`. |
| `name` | The line that the payer sees. |
| `email` | Optional. Stripe fills it in for the payer. |
| `user` | Optional. The user id. Deleting that user clears the email of the order, and no later event stores it again. |
| `successUrl`, `cancelUrl` | Absolute URLs. `{CHECKOUT_SESSION_ID}` becomes the session id. |
| `stripe` | Optional. More [Checkout Session fields](/docs/payments/configure#stripe-checkout-options). |

ViteHub stores the order before it calls Stripe, and sends an idempotency key. Two calls for the same order give the same session. After the session fails, or Stripe says that it expired, the next call opens a new one. A changed `successUrl`, `email`, or `stripe` option on the next call opens a new session only when no session is stored yet.

| Error code | Status | When |
| --- | --- | --- |
| `PAYMENTS_INPUT_INVALID` | 400 | An input field is missing or wrong. |
| `PAYMENTS_ALREADY_PAID` | 409 | The order is paid. |
| `PAYMENTS_ORDER_CHANGED` | 409 | The order exists with another amount or currency. Use a new order id. |
| `PAYMENTS_PROCESSING` | 409 | Stripe is still clearing a bank payment for the order, or the session is complete and its event did not arrive yet. |
| `PAYMENTS_NOT_CONFIGURED` | 503 | A built app has no secret key. |
| `PAYMENTS_CHECKOUT_FAILED` | 502 | Stripe refused the session. |
| `PAYMENTS_STRIPE_UNREACHABLE` | 502 | The server could not reach Stripe. |

Each error has its HTTP status, so `throw error` in a route answers with that status.

## get

`payments.get(order)` returns `[error, payment]`. `payment.status` is `open`, `paid`, `fulfilled`, `failed`, or `refunded`. `paid` means that `onPaid` has not finished yet.

## The webhook route

`POST /_vitehub/payments/webhook` checks the `Stripe-Signature` header, then finds the order by its session id.

| Answer | When |
| --- | --- |
| 200 | ViteHub applied the event, or the event changes nothing, such as a repeat or an unknown session. A paid session in another currency also gets 200: the order stays open with the reason in `lastError`, and `onPaid` does not run. |
| 400 | The signature or the body is wrong. |
| 409 | Another request runs `onPaid` for the order now, or took the order after the 5-minute hold ended. Stripe sends the event again later. |
| 500 | `onPaid` threw. Stripe sends the event again later. |
| 503 | The webhook secret is not set. |

## CLI and MCP

| Operation | Command | Use |
| --- | --- | --- |
| `payments.list` | `vitehub payments list --status paid` | List orders, newest first. |
| `payments.get` | `vitehub payments get <order>` | Read one order. |
| `payments.retry` | `vitehub payments retry <order>` | Run `onPaid` again for a paid order that no request holds. A fulfilled order is returned unchanged. An open, failed, refunded, or held order is an error that says why. |

The MCP server has the same operations as tools.
