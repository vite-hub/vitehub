---
title: Web Push hosts
description: What Web Push needs on Cloudflare, Vercel, Netlify, Node, and Deno, and which push services it sends to.
navigation.title: Hosts
navigation.order: 4
icon: i-lucide-cloud-cog
---

Web Push uses only web standards, so the same code runs on every host.

## What each host needs

| Host | Database | Note |
| --- | --- | --- |
| Node | SQLite, libSQL, or Postgres | Needs HTTPS in front of the server |
| Cloudflare | D1 or Postgres | See [the limit on many devices](/docs/web-push/limits-and-errors#limits) |
| Vercel, Netlify, Deno | libSQL or Postgres | None |

Every deployed app also needs [`VITEHUB_SECRET`](/docs/env/app-secret). Set the [public URL](/docs/reference/config-options) of the app too: push services see it as the contact of the sender.

## Push services

The browser chooses the push service. Your server calls it over HTTPS, so allow these hosts if a firewall limits what the server can reach:

| Browser | Host |
| --- | --- |
| Chrome, Android apps with Firebase | `fcm.googleapis.com`, `jmt17.google.com` |
| Firefox | `*.push.services.mozilla.com` |
| Safari | `*.push.apple.com` |
| Edge | `*.notify.windows.com` |

`webPush.save()` refuses every other host with [`WEB_PUSH_SUBSCRIPTION_INVALID`](/docs/web-push/diagnostics/web_push_subscription_invalid), so a user cannot make your server call an address of their choice.
