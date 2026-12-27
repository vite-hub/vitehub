---
title: Take your first payment
description: Add Payments to a ViteHub app, pay an order on the local pay page, test real Stripe webhooks on your laptop, and connect Stripe for production.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Add Payments, pay an order on the dev server with no Stripe account, then test real Stripe webhooks locally and configure production. Start with the app from [Installation](/docs/getting-started/installation) and run every command from the app root.

::tutorial-step{title="Install Payments"}
## Install Payments

```bash [commands/add]
pnpm vitehub add payments
```

The command installs `@vite-hub/payments` and the Database packages, and writes `server/payments.ts`:

```ts [server/payments.ts]
import { definePayments, stripe } from 'vite-hub/payments'

export default definePayments({
  provider: stripe(),
  async onPaid(payment) {
    console.log('paid', payment.order, payment.paidAmount, payment.currency)
  },
})
```

`server/payments.ts` turns on the default Database and adds the `vitehub_payments` and `vitehub_payment_sessions` tables. Generate the migration:

```bash [commands/migrate]
pnpm vitehub database generate
```

The dev server applies pending migrations when it starts.

::

::tutorial-step{title="Add the return routes and checkout route"}
## Add the return routes and checkout route

Create the two pages that Stripe and the local pay page redirect to after payment or cancellation:

```ts [server/routes/thanks.get.ts]
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(() => 'Thank you for your order.')
```

```ts [server/routes/cart.get.ts]
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(() => 'Checkout cancelled.')
```

Add `server/api/buy.post.ts` to open a checkout:

```ts [server/api/buy.post.ts]
import { payments } from 'vite-hub/payments'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async () => {
  const [error, checkout] = await payments.checkout({
    order: `order-${crypto.randomUUID()}`,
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

- `order` must be a non-empty string of 1 to 200 characters, unique per purchase. Reusing an open order id returns the same Checkout Session; reusing a paid one returns [`PAYMENTS_ALREADY_PAID`](/docs/payments/diagnostics/payments_already_paid). In a real app, pass the id of your order row so double-clicks open one session.
- `amount` is in the smallest currency unit (`1990` is €19.90).
- For a signed-in buyer, also pass `user` with their Auth user id so account deletion clears their email from the order. See [Server API](/docs/payments/server-api#checkout).

::

::tutorial-step{title="Pay on the local pay page"}
## Pay on the local pay page

Start the dev server:

```bash [commands/start]
pnpm dev
```

In a second terminal, create a checkout:

```bash [commands/buy]
curl -X POST http://localhost:3000/api/buy
```

Without `STRIPE_SECRET_KEY`, the dev server answers with a local pay page:

```json [output/checkout.json]
{ "url": "http://localhost:3000/_vitehub/payments/local/cs_local_…?success=http%3A%2F%2Flocalhost%3A3000%2Fthanks&cancel=http%3A%2F%2Flocalhost%3A3000%2Fcart", "qr": null, "session": "cs_local_…", "expiresAt": 1800086400000 }
```

Open `url` in your browser and press **Pay** (ViteHub builds the local URL from the origin of `successUrl`). ViteHub runs `onPaid`, logs `paid order-… 1990 eur` in the server terminal, and redirects to `http://localhost:3000/thanks` (`Thank you for your order.`).

::

::tutorial-step{title="Read the order"}
## Read the order

List your orders from the CLI:

```bash [commands/list]
pnpm vitehub payments list
```

You see the order with status `fulfilled`, amount `€19.90`, and paid `€19.90`. Open **Payments** in the Console to see the same list.

::

::tutorial-step{title="Test real Stripe webhooks locally"}
## Test real Stripe webhooks locally

To test against Stripe Checkout and signed webhooks on your laptop, install the [Stripe CLI](https://docs.stripe.com/stripe-cli) and start forwarding events to your dev server:

```bash [commands/stripe-listen]
stripe listen --forward-to localhost:3000/_vitehub/payments/webhook
```

`stripe listen` prints a webhook signing secret (`whsec_…`). Put your Stripe test secret key and that signing secret in `.env`:

```bash [.env]
STRIPE_SECRET_KEY=sk_test_…
STRIPE_WEBHOOK_SECRET=whsec_…
```

Restart `pnpm dev` so the server loads `.env`, then post to `/api/buy` again. This time `url` points to `https://checkout.stripe.com/…`. Complete checkout with a [Stripe test card](https://docs.stripe.com/testing#cards). `stripe listen` forwards the signed `checkout.session.completed` webhook to `/_vitehub/payments/webhook`, `onPaid` runs, and `pnpm vitehub payments list` shows the new order as `fulfilled`.

::

::tutorial-step{title="Connect Stripe for production"}
## Connect Stripe for production

Set your live keys as server secrets:

```bash [commands/prod-env]
STRIPE_SECRET_KEY=sk_live_…
STRIPE_WEBHOOK_SECRET=whsec_…
```

In the Stripe Dashboard, add a webhook endpoint at `https://<your-domain>/_vitehub/payments/webhook`. Select `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, and `charge.refunded`. Copy its signing secret into `STRIPE_WEBHOOK_SECRET`.

Replace `successUrl` and `cancelUrl` in `server/api/buy.post.ts` with your app's public URLs, or buyers return to `localhost` after paying.

A built app has no local pay page. Without `STRIPE_SECRET_KEY`, `checkout()` returns [`PAYMENTS_NOT_CONFIGURED`](/docs/payments/diagnostics/payments_not_configured).

::

## Next steps

::card-group
:::card{title="Configure" icon="i-lucide-sliders-horizontal" to="/docs/payments/configure"}
Write crash-safe `onPaid` fulfilment, pass Stripe Checkout options, and pair with Better Auth subscriptions.
:::

:::card{title="Server API" icon="i-lucide-code-2" to="/docs/payments/server-api"}
Pass `user` for account deletion, read orders, and use CLI and MCP operations.
:::

:::card{title="Limits and errors" icon="i-lucide-circle-alert" to="/docs/payments/limits-and-errors"}
Review retries, currency holds, refunds, and diagnostic codes.
:::
::
