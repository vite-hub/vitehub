---
title: Payments configuration
description: Set the Stripe keys, write crash-safe fulfilment in onPaid, pass Stripe Checkout options, write your own provider, and pair with Better Auth subscriptions.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## The Definition file

`server/payments.ts` default-exports `definePayments()`. It has no `vitehub()` option.

| Field | Use |
| --- | --- |
| `provider` | `stripe()`, [`polar()`](#polar), or [your own provider](#your-own-provider). |
| `onPaid(payment)` | Runs for each paid order until it returns. See [onPaid](#onpaid). |

## Stripe keys

`stripe()` reads `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` from the server environment at runtime.

A build needs no key. On the dev server without `STRIPE_SECRET_KEY`, `checkout()` returns the local pay page.

## Polar

Create a one-time product in [Polar Sandbox](https://sandbox.polar.sh). Set `POLAR_PRODUCT_ID` to its ID and `POLAR_ACCESS_TOKEN` to an organization token with `checkouts:write`, `checkouts:read` and `orders:read`. Use a separate database for test orders.

```ts [server/payments.ts]
import { definePayments, polar } from "vite-hub/payments"

export default definePayments({
  provider: polar({ sandbox: true }),
  async onPaid(payment) {
    console.log(payment.order)
  },
})
```

Set a webhook endpoint in Polar with the **Raw** format and your public HTTPS URL ending in `/_vitehub/payments/webhook`. Subscribe to `order.paid`, `order.refunded` and `checkout.updated`. Copy the endpoint secret to `POLAR_WEBHOOK_SECRET`. Keep all three variables on the server.

Polar shows the product name from its catalog. Payments sets a fixed price from the order amount and currency, disables discount codes and checks the subtotal. The paid amount includes tax. Polar replaces `{CHECKOUT_ID}` in the success URL. Payments translates `{CHECKOUT_SESSION_ID}` for you.

For live orders, switch to `polar()` and replace all three values with the ones from your live organization.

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
| `paidAmount` | The amount that the payer paid, in the smallest currency unit. With `stripe()`, a discount makes it less than `amount`, and it is `0` for an order that needs no payment. |
| `currency` | The lowercase ISO 4217 code, such as `eur`. |
| `email` | The email of the payer, or `null`. |
| `user` | The Auth user id passed to `checkout()`, or `null` if omitted or deleted. |
| `name` | The line that the payer saw. |
| `attempts` | `1` on the first run, then `2`, `3`, and so on. |

ViteHub marks the order `fulfilled` when `onPaid` returns, and ignores repeated events after that. When `onPaid` throws, ViteHub releases the claim right away, the webhook answers `500`, and the next retry of the provider or `payments retry` runs `onPaid` again. Only when the process crashes inside `onPaid` does ViteHub hold the order for 5 minutes before the next retry can run it again. An `onPaid` that runs longer than 5 minutes can also overlap the next retry. See [Long `onPaid` runs](/docs/payments/limits-and-errors#long-onpaid-runs).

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

## Your own provider

To take payments through another service, pass an object of the type `PaymentProvider`. It only talks to the service. ViteHub stores the orders, checks the amount and the currency, ignores repeated events, and runs `onPaid`, with the same rules as for Stripe.

This provider shows a QR code of a bank with the API `https://bank.example`:

```ts [server/utils/bank.ts]
import { paymentsErrors, type PaymentProvider } from 'vite-hub/payments'
import { verifyWebhook } from 'vite-hub/env'
import * as v from 'valibot'

const Code = v.object({ id: v.string(), text: v.string(), expiresAt: v.number() })
const State = v.object({ status: v.picklist(['waiting', 'paid', 'expired']) })
const Notice = v.object({ code: v.string(), payment: v.string(), status: v.string(), amount: v.number(), currency: v.string() })

async function call(path: string, init?: RequestInit) {
  const key = process.env.BANK_KEY
  if (!key) throw paymentsErrors.PAYMENTS_NOT_CONFIGURED({ variable: 'BANK_KEY' })
  const response = await fetch(`https://bank.example${path}`, { ...init, headers: { 'authorization': `Bearer ${key}`, 'content-type': 'application/json' } })
  if (!response.ok) throw new Error(`The bank answered ${response.status}.`)
  return await response.json()
}

export const bank: PaymentProvider = {
  id: 'bank',
  async createSession({ order, attempt, amount, currency }) {
    const reference = `${order}:${attempt}`
    const code = v.parse(Code, await call('/codes', { method: 'POST', body: JSON.stringify({ reference, amount, currency }) }))
    return { id: code.id, url: null, qr: code.text, expiresAt: code.expiresAt }
  },
  async readSession(session) {
    const { status } = v.parse(State, await call(`/codes/${encodeURIComponent(session)}`))
    return status === 'waiting' ? 'open' : status === 'paid' ? 'complete' : 'expired'
  },
  async webhook(request) {
    const [error, notice] = await verifyWebhook(request, { provider: 'hmac', header: 'x-bank-signature', schema: Notice, secret: 'BANK_WEBHOOK_SECRET' })
    if (error?.code === 'ENV_WEBHOOK_SECRET_UNSET') throw paymentsErrors.PAYMENTS_NOT_CONFIGURED({ variable: 'BANK_WEBHOOK_SECRET' })
    if (error) return undefined
    if (notice.status !== 'paid') return { kind: 'ignored', type: notice.status }
    return { kind: 'paid', session: notice.code, amount: notice.amount, currency: notice.currency, email: null, paymentIntent: notice.payment }
  },
}
```

```ts [server/payments.ts]
import { definePayments } from 'vite-hub/payments'
import { bank } from './utils/bank'

export default definePayments({
  provider: bank,
  async onPaid(payment) {
    console.log('paid', payment.order, payment.paidAmount, payment.currency)
  },
})
```

| Member | What it does |
| --- | --- |
| `id` | A short name that ViteHub stores with each order. Do not change it later: events find only the orders with this name. |
| `createSession(request)` | Opens one session. Return `url` for a payment page, or `qr` for the text of a QR code, and `null` for the other one. `expiresAt` is in milliseconds since the epoch. With `null`, the order offers this session until a `failed` event. The same `order` and `attempt` can come two times, so send them as the idempotency key. |
| `readSession(session)` | ViteHub asks for the state after `expiresAt`: `open`, `complete` (paid, or the money is on its way), or `expired`. If the provider confirms payment, you can return a verified `paid` event for that session. Checkout checks the amount and currency and runs the same delivery logic as the webhook. Throw when the answer is not clear. |
| `webhook(request)` | Verifies the signature and returns what happened: `paid`, `processing`, `failed`, `refunded`, or `ignored`. Return `undefined` for a wrong signature or body. Return `failed` only when nobody can pay the session any more, and `ignored` for a declined try that the payer can repeat. A `paid` event without `currency` does not run `onPaid`, and neither does one without `amount` when `allowAmountDifference` is not set. Give `paymentIntent` when the service has an id for the payment: without it, a second payment of one session looks like a repeated event. For a refund that identifies the payment by session, send `session` instead of `paymentIntent` and `order`. Use this only when one session identifies one payment. In a `refunded` event, `refundedAmount` is the total that was paid back until now. |
| `allowAmountDifference` | Optional. Set it to `true` when the service can take another amount than `amount`, such as with discounts. Without it, a payment of another amount does not run `onPaid`. |

- Set the webhook URL of the service to `https://<your-domain>/_vitehub/payments/webhook`. The service must send an event again when the answer is not `200`.
- When a method throws, no new session opens, and the next `checkout()` asks again. `checkout()` returns [`PAYMENTS_PROVIDER_FAILED`](/docs/payments/diagnostics/payments_provider_failed) with your error in `cause`.
- When `createSession()` throws `PAYMENTS_NOT_CONFIGURED`, a dev server uses the local pay page. That page has a `url`, also when your provider gives a `qr`, so handle both in your checkout page.
- An order stays with the provider that opened its session. After you change `provider`, `checkout()` for an open order returns [`PAYMENTS_PROVIDER_CHANGED`](/docs/payments/diagnostics/payments_provider_changed), and the webhook refuses events of the old provider. Before you change it, let the open sessions end or cancel them at the old service.
