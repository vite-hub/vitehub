---
title: Payments hosts
description: See what Payments needs on Node, Cloudflare, Vercel, Netlify, and Deno, and how the dev server takes payments without Stripe.
navigation.title: Hosts
navigation.order: 5
icon: i-lucide-cloud-cog
---

Payments calls the Stripe API over `fetch` and stores orders in the app's [Database](/docs/database/hosts). It has no host driver of its own, so it runs on every host that has a Database.

| Host | Needs |
| --- | --- |
| Node, Docker | A Database file or a Postgres URL. |
| Cloudflare | A D1 binding or a hosted Database. |
| Vercel, Netlify | A hosted Database, such as Postgres or libSQL. |
| Deno | A hosted Database. |
| `vite dev` | The local Database. Without `STRIPE_SECRET_KEY`, a local checkout page takes the payment. |

## Production checks

- Apply the Payments migration to the deployed Database before the first order.
- Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` as server secrets.
- Point the Stripe webhook at the public origin of the app, below its base path.
