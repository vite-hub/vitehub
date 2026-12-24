---
title: Flags hosts
description: Run ViteHub Flags on Cloudflare, Vercel, Netlify, Deno, and Node with the app's Database.
navigation.title: Hosts
navigation.order: 5
icon: i-lucide-cloud-cog
---

Flags runs on every host that has a ViteHub [Database](/docs/database/hosts). It mounts `<base>_vitehub/flags` in Nitro on Cloudflare Workers, Vercel, Netlify, Deno, Node or Docker, and `vite dev`.

| Feature | Backing primitive | Host requirement |
| --- | --- | --- |
| Rules and user choices | [Database](/docs/database/hosts) | [Apply the Flags migration](/docs/database/migrations#migrate-when-you-deploy) to the deployed Database (D1, libSQL, or Postgres). |
| User of the request | [Auth](/docs/auth/hosts) | Without Auth, rules with conditions never match and choices are refused. |

A rule change takes effect on the next request on every instance, because each request reads the Database.
