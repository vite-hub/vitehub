---
title: Push
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Send notifications to the browsers and native apps of a user with Web Push, from any host, with the subscriptions in your own Database.
navigation.order: 1
icon: i-vitehub-push
---

::product-hero{install="vitehub add push" headline="Notify a user on every device." tagline="Call `push.subscribe()` in the browser and `push.send()` on the server. No account, no keys to make."}
  :landing-demo{name="push"}
::

## Use it when

| You need | Use |
| --- | --- |
| A notification on a phone or computer, with the page closed | Push |
| A message that the user keeps and can search | [Email](/docs/email) |
| Live updates on an open page | [Realtime](/docs/realtime) |
| Messages in Slack, Discord, or Telegram | [Channels](/docs/channels) |

## Hosts

::support-matrix{rows="push"}
::

Subscriptions and keys live in your [Database](/docs/database). Messages go straight to the push service of each browser. Read [Push hosts](/docs/push/hosts).

## Limits

- One message holds up to 3,993 bytes of JSON.
- On iPhone and iPad, the user must first add the site to the Home Screen.
- A push service accepts a message, but it does not tell you when the user reads it.

See [Limits and errors](/docs/push/limits-and-errors).

## Next

- [Send your first notification](/docs/push/get-started)
- [Turn notifications on in the browser](/docs/push/client)
- [Read the server API](/docs/push/server-api)

::agent-only
Enable Push with `push: true` and `auth: true` in `vitehub()`, or in `vitehub: {}` of `nuxt.config.ts`, after installing `@vite-hub/push`. `push` is a boolean only. Push adds `vitehub_push_keys` and `vitehub_push_subscriptions` to the default Database and enables `database` when unset. Run `vitehub database generate` and `vitehub database migrate`. Production needs `VITEHUB_SECRET`. `database: false` fails with `VITE_HUB_PUSH_DATABASE_OFF`.

On the server, import `push` from `vite-hub/push`: `send`, `save`, `remove`, and `publicKey`. Every method returns `[error, data]`. In the browser, import `push` from `vite-hub/push/client`: `status`, `subscribe`, and `unsubscribe`. Call `subscribe()` from a click. Do not write a service worker, make VAPID keys, or add subscription routes: ViteHub has them.
::
