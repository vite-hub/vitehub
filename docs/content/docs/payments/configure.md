---
title: Payments configuration
description: Set the Stripe keys, write the paid hook, and pass Stripe Checkout options.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## The Definition file

`server/payments.ts` default-exports `definePayments()`. It has no `vitehub()` option.

| Field | Use |
| --- | --- |
| `provider` | `stripe()`. It is the only provider. |
| `onPaid(payment)` | Runs for each paid order until it returns. See [onPaid](#onpaid). |

## Stripe keys

`stripe()` reads `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` on the server at runtime.

A build needs no key. On the dev server without a secret key, `checkout()` returns the local checkout page.

## onPaid

`onPaid` receives the paid order with the fields of [`payments.get()`](/docs/payments/server-api). These are the fields that fulfilment usually reads:

| Field | Value |
| --- | --- |
| `order` | The order id that you passed to `checkout()`. |
| `amount` | The price that you passed to `checkout()`. |
| `paidAmount` | The amount that Stripe took, in the smallest currency unit. A discount makes it less than `amount`. It is `0` for an order that needs no payment. |
| `currency` | The lowercase ISO 4217 code, such as `eur`. |
| `email` | The email of the payer, or `null`. |
| `name` | The line that the payer saw. |
| `attempts` | `1` on the first run, then `2`, `3`, and so on. |

ViteHub marks the order `fulfilled` when `onPaid` returns. When `onPaid` throws, the webhook answers 500, and Stripe sends the event again later. When the process stops inside `onPaid`, ViteHub holds the order for 5 minutes, then the next Stripe retry runs `onPaid` again. So make `onPaid` safe to run twice for the same order. An `onPaid` that runs longer than 5 minutes can run two times at the same moment. Read [Limits and errors](/docs/payments/limits-and-errors#long-onpaid-runs).

## Stripe Checkout options

Pass more Checkout Session fields in `stripe`. ViteHub sends them as they are:

```ts [server/api/buy.post.ts] fragment
await payments.checkout({
  order: 'order-42', amount: 1990, currency: 'eur', name: 'Printed book',
  successUrl: 'https://shop.example/thanks?session={CHECKOUT_SESSION_ID}',
  cancelUrl: 'https://shop.example/cart',
  stripe: { locale: 'de', allow_promotion_codes: true },
})
```

ViteHub always sets `mode`, `line_items`, `client_reference_id`, `success_url`, `cancel_url`, and `customer_email`. Your values for these fields do not apply, also in nested or bracket form such as `line_items[1]`. ViteHub also sets the `vitehub_order` and `vitehub_created_at` keys of `metadata` and of `payment_intent_data[metadata]`, so that a refund finds its order. You cannot change or clear these keys. Your other `metadata` and `payment_intent_data` keys go to Stripe.
