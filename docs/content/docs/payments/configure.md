---
title: Payments configuration
description: Set the Stripe keys, write crash-safe fulfilment in onPaid, pass Stripe Checkout options, and pair with Better Auth subscriptions.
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

`stripe()` reads `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` from the server environment at runtime.

A build needs no key. On the dev server without `STRIPE_SECRET_KEY`, `checkout()` returns the local pay page.

## Use it with Better Auth subscriptions

Payments takes one-time payments. For subscriptions, use the `stripe()` plugin from `@better-auth/stripe` in [Auth](/docs/auth/configure#add-fields-and-plugin-tables). An app can use both.

- Each one needs its own Stripe webhook endpoint: `/_vitehub/payments/webhook` for Payments, and `/api/auth/stripe/webhook` for the plugin, below the Auth Base Path.
- Each endpoint has its own signing secret. `STRIPE_WEBHOOK_SECRET` belongs to Payments. Give the plugin another variable, such as `STRIPE_AUTH_WEBHOOK_SECRET`.
- If both read the same secret, one endpoint answers 400 to every event because the signature does not match.
- Each one ignores the events of the other. Payments ignores sessions that it did not create, and the plugin ignores sessions that are not subscriptions.

Declare the variables in [Env](/docs/env):

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    env: {
      server: {
        stripe: {
          authWebhookSecret: env({ secret: true, source: env.source('STRIPE_AUTH_WEBHOOK_SECRET') }),
          secretKey: env({ secret: true, source: env.source('STRIPE_SECRET_KEY') }),
        },
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      server: {
        stripe: {
          authWebhookSecret: env({ secret: true, source: env.source('STRIPE_AUTH_WEBHOOK_SECRET') }),
          secretKey: env({ secret: true, source: env.source('STRIPE_SECRET_KEY') }),
        },
      },
    },
  })],
})
```
:::
::

Read the keys in the Auth callback and enable subscriptions so the plugin saves subscription updates. Replace `price_pro` and `price_team` with the Stripe price IDs for your recurring plans.

```ts [server/auth.ts]
import { stripe } from '@better-auth/stripe'
import Stripe from 'stripe'
import { defineAuth } from 'vite-hub/auth'
import { authDatabase } from 'vite-hub/auth/database'

export default defineAuth(({ env }) => ({
  database: authDatabase(),
  plugins: [
    stripe({
      stripeClient: new Stripe(env.stripe.secretKey.unseal()),
      stripeWebhookSecret: env.stripe.authWebhookSecret.unseal(),
      subscription: {
        enabled: true,
        plans: [
          { name: 'pro', priceId: 'price_pro' },
          { name: 'team', priceId: 'price_team' },
        ],
      },
    }),
  ],
}))
```

Run `pnpm vitehub database generate` to create the migration for the Auth tables, including `subscription`. Review the migration, then run `pnpm vitehub database migrate` to apply it.

To read the user's subscription from the generated `subscription` table as their plan in Quotas, see [Plan from a Better Auth subscription](/docs/quotas/configure#plan-from-a-better-auth-subscription).

## onPaid

`onPaid` receives the paid order with the fields of [`payments.get()`](/docs/payments/server-api#get). These are the fields that fulfilment usually reads:

| Field | Value |
| --- | --- |
| `order` | The order id passed to `checkout()`. |
| `amount` | The price passed to `checkout()`. |
| `paidAmount` | The amount that Stripe took, in the smallest currency unit. A discount makes it less than `amount`. It is `0` for an order that needs no payment. |
| `currency` | The lowercase ISO 4217 code, such as `eur`. |
| `email` | The email of the payer, or `null`. |
| `user` | The Auth user id passed to `checkout()`, or `null` if omitted or deleted. |
| `name` | The line that the payer saw. |
| `attempts` | `1` on the first run, then `2`, `3`, and so on. |

ViteHub marks the order `fulfilled` when `onPaid` returns, and ignores repeated Stripe events after that. When `onPaid` throws, ViteHub releases the claim right away, the webhook answers `500`, and the next Stripe retry or `payments retry` runs `onPaid` again. Only when the process crashes inside `onPaid` does ViteHub hold the order for 5 minutes before the next retry can run it again. An `onPaid` that runs longer than 5 minutes can also overlap the next retry. See [Long `onPaid` runs](/docs/payments/limits-and-errors#long-onpaid-runs).

Because a crash or timeout can run `onPaid` a second time, write fulfilment that is safe to run twice, keyed by `payment.order`:

```ts [server/databases/default.ts]
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { defineDatabase } from 'vite-hub/database'

export default defineDatabase({
  schema: {
    entitlements: sqliteTable('entitlements', {
      order: text('order_id').primaryKey(),
      userId: text('user_id'),
      paidAmount: integer('paid_amount').notNull(),
    }),
  },
})
```

Run `pnpm vitehub database generate` after you add `entitlements`. Restart the dev server to apply the migration before you test `onPaid`.

```ts [server/payments.ts]
import { useDatabase } from 'vite-hub/database'
import { definePayments, stripe } from 'vite-hub/payments'

export default definePayments({
  provider: stripe(),
  async onPaid(payment) {
    const { db, schema } = useDatabase('default')
    await db
      .insert(schema.entitlements)
      .values({
        order: payment.order,
        userId: payment.user,
        paidAmount: payment.paidAmount,
      })
      .onConflictDoNothing()
  },
})
```

For external calls such as email or shipping APIs, pass `payment.order` as that provider's idempotency key.

## Stripe Checkout options

Pass extra Checkout Session fields in `stripe`. ViteHub sends them as form fields to Stripe:

```ts [server/api/buy.post.ts]
import { payments } from 'vite-hub/payments'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async () => {
  const [error, checkout] = await payments.checkout({
    order: `order-${crypto.randomUUID()}`,
    amount: 1990,
    currency: 'eur',
    name: 'Printed book',
    successUrl: 'https://shop.example/thanks?session={CHECKOUT_SESSION_ID}',
    cancelUrl: 'https://shop.example/cart',
    stripe: { locale: 'de', allow_promotion_codes: true },
  })
  if (error) throw error
  return checkout
})
```

ViteHub always sets `mode`, `line_items`, `client_reference_id`, `success_url`, `cancel_url`, and `customer_email`, and drops `after_expiration` (Stripe's session recovery creates a new session id that ViteHub does not track). Your values for these fields do not apply, including nested or bracket forms such as `line_items[1]` or `after_expiration[recovery]`. ViteHub also sets the `vitehub_order` and `vitehub_created_at` keys of `metadata` and `payment_intent_data[metadata]` so refunds find their order. You cannot change or clear these keys. Other `metadata` and `payment_intent_data` keys pass through to Stripe.
