---
title: Payments hosts
description: See what Payments needs on Node, Cloudflare, Vercel, Netlify, and Deno, and how the dev server takes payments without Stripe.
navigation.title: Hosts
navigation.order: 5
icon: i-lucide-cloud-cog
---

Payments calls the payment provider over `fetch` and stores orders in the app's [Database](/docs/database/hosts). It has no host driver of its own, so it runs on every host that has a Database.

| Host | Needs |
| --- | --- |
| Node, Docker | A Database file or a Postgres URL. |
| Cloudflare | A D1 binding or a hosted Database. |
| Vercel, Netlify | A hosted Database, such as Postgres or libSQL. |
| Deno | A hosted Database. |
| `vite dev` | The local Database. Without `STRIPE_SECRET_KEY`, a local pay page takes the payment. To test real webhooks locally, see [Get started](/docs/payments/get-started#test-real-stripe-webhooks-locally). |

## Production checks

- Apply the Payments migration to the deployed Database before the first order, and again after an update of ViteHub that changes the tables. Run `vitehub database generate` to see if there is a new one.
- Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` as server secrets.
- Point the Stripe webhook at `https://<your-domain>/_vitehub/payments/webhook` (below the app base path if set).
