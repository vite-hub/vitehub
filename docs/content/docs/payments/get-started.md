---
title: Take your first payment
description: Add Payments to a ViteHub app, pay an order on the local checkout page, and connect Stripe for production.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Add Payments, pay a test order on the dev server, and connect Stripe for production. You need a ViteHub app from [Installation](/docs/getting-started/installation). Run all commands from the app root.

::tutorial-step{title="Install Payments"}
## Install Payments

```bash [commands/add]
vitehub add payments
```

The command installs `@vite-hub/payments` and the Database packages, and writes `server/payments.ts`:

```ts [server/payments.ts] fragment
import { definePayments, stripe } from 'vite-hub/payments'

export default definePayments({
  provider: stripe(),
  async onPaid(payment) {
    console.log('paid', payment.order, payment.paidAmount, payment.currency)
  },
})
```

`server/payments.ts` turns the Database on and adds the `vitehub_payments` table. Generate the migration:

```bash [commands/migrate]
vitehub database generate
```

::

::tutorial-step{title="Open a checkout"}
## Open a checkout

Add a route that starts a checkout for an order:

```ts [server/api/buy.post.ts] fragment
import { payments } from 'vite-hub/payments'

export default defineEventHandler(async () => {
  const [error, checkout] = await payments.checkout({
    order: 'order-42',
    amount: 1990,
    currency: 'eur',
    name: 'Printed book',
    successUrl: 'http://localhost:3000/thanks',
    cancelUrl: 'http://localhost:3000/cart',
  })
  if (error) throw error
  return checkout
})
```

Start the dev server with `pnpm dev` and post to the route:

```bash [commands/buy]
curl -X POST http://localhost:3000/api/buy
```

Without `STRIPE_SECRET_KEY`, the dev server answers with a local checkout page:

```json [output/checkout.json]
{ "url": "/_vitehub/payments/local/cs_local_…", "session": "cs_local_…" }
```

Open the URL and press **Pay**. ViteHub runs `onPaid` and sends you to `successUrl`.

::

::tutorial-step{title="Read the order"}
## Read the order

```bash [commands/list]
vitehub payments list
```

The order is `fulfilled`. Open **Payments** in the Console to see the same list.

::

::tutorial-step{title="Connect Stripe"}
## Connect Stripe

Set the keys on the server:

```bash [.env]
STRIPE_SECRET_KEY=sk_live_…
STRIPE_WEBHOOK_SECRET=whsec_…
```

In the Stripe Dashboard, add a webhook endpoint at `https://<your-domain>/_vitehub/payments/webhook`. Select `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, and `charge.refunded`. Copy its signing secret into `STRIPE_WEBHOOK_SECRET`.

A built app has no local checkout page. Without `STRIPE_SECRET_KEY`, `checkout()` returns `PAYMENTS_NOT_CONFIGURED`.

::
