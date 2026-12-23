---
title: Payments configuration
description: Set the Stripe key names, write the paid hook, and pass Stripe Checkout options.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## The Definition file

`server/payments.ts` default-exports `definePayments()`. It has no `vitehub()` option.

| Field | Use |
| --- | --- |
| `provider` | `stripe()`. It is the only provider. |
| `onPaid(order)` | Runs once for each paid order. See [onPaid](#onpaid). |

## Stripe keys

`stripe()` reads `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` on the server at runtime. Pass other names when your app uses them:

```ts [server/payments.ts] fragment
export default definePayments({
  provider: stripe({ secretKeyEnv: 'SHOP_STRIPE_KEY', webhookSecretEnv: 'SHOP_STRIPE_WEBHOOK' }),
  async onPaid(order) {},
})
```

A build needs no key. On the dev server without a secret key, `checkout()` returns the local checkout page.

## onPaid

`onPaid` receives the paid order:

| Field | Value |
| --- | --- |
| `order` | The order id that you passed to `checkout()`. |
| `amount` | The amount that Stripe took, in the smallest currency unit. A discount makes it less than the order amount. It is `0` for an order that needs no payment. |
| `currency` | The lowercase ISO 4217 code, such as `eur`. |
| `email` | The email of the payer, or `null`. |
| `name` | The line that the payer saw. |
| `attempt` | `1` on the first run, then `2`, `3`, and so on. |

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

ViteHub always sets `mode`, `line_items`, `client_reference_id`, `metadata[vitehub_order]`, `success_url`, `cancel_url`, and `customer_email`. Your values for these fields do not apply.
