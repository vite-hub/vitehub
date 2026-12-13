---
title: Forms hosts
description: Deploy ViteHub Forms across Cloudflare, Vercel, Netlify, Deno, and Node with Database storage, Rate Limit, and Email backing.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

Each `server/forms/<name>.ts` Definition mounts `POST <base>_vitehub/forms/<name>` in Nitro across Cloudflare Workers, Vercel, Netlify, Deno, Node/Docker, and `vite dev`.

## Backing primitives per host

Forms composes your app's host-backed primitives rather than introducing its own provider drivers:

| Feature | Backing primitive | Host requirement |
| --- | --- | --- |
| Submission storage (`store: true`, default) | [Database](/docs/database/hosts) | Apply the Forms migration to your deployed database (D1, hosted libSQL, or Postgres) or submissions fail with [`FORMS_TABLES_MISSING`](/docs/forms/diagnostics/forms_tables_missing). |
| Per-address rate limiting (`rateLimit`) | [Rate Limit with the KV driver, or Database](/docs/forms/protect#share-the-count-across-instances) | Forms uses Rate Limit when its driver is `kv`. Use a shared KV store to share counts across instances. Otherwise Forms uses the app's Database, or counts in each process or isolate's memory if no Database is configured. The Durable Object Rate Limit driver does not back Forms. |
| Email notifications (`notify.email`) | [Email](/docs/email/hosts) | Configure an HTTP-capable driver (such as Resend or Cloudflare Email) on Workers; SMTP runs on Node only. |
| Access checks (`authorize`) | [Auth](/docs/auth/hosts) | Requires an Auth Definition when `authorize: true` or when checking signed-in users. |

## Production checks

- Behind a reverse proxy, configure trusted proxy headers so per-address rate limiting and same-origin `Origin` checks read the real client address and public HTTPS origin.
- If another site submits to your form via HTML `<form>`, list its exact origin in `defineForm({ origins })` or requests return `403`.

## Related pages

- [Configure a form](/docs/forms/configure)
- [Protect a form](/docs/forms/protect)
- [Forms limits and errors](/docs/forms/limits-and-errors)
