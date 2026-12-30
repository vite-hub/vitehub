---
title: Web Push
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Send notifications to the browsers and native apps of a user with Web Push, from any host, with the subscriptions in your own Database.
navigation.order: 1
icon: i-vitehub-web-push
---

::product-hero{install="vitehub add web-push" headline="Notify a user on every device." tagline="Call `webPush.subscribe()` in the browser and `webPush.send()` on the server. No account, no keys to make."}
  :landing-demo{name="web-push"}
::

## How it works

::how-it-works
### [Ask the user](/docs/web-push/client#turn-notifications-on-and-off)

Call it from a click. The browser asks, and ViteHub saves the device.

```ts [src/notifications.ts] {2} fragment
button.addEventListener('click', async () => {
  button.textContent = await webPush.subscribe() === 'on' ? 'Notifications are on' : 'Notifications are off'
})
```

| Ada | Status |
| --- | --- |
| Allows notifications | `on` |
| Closes the question | `off` |
| Refused them before | `blocked` |
| Uses an iPhone, site not on the Home Screen | `needs-install` |

### [Send to a user](/docs/web-push/server-api#read-the-report)

One call reaches all of Ada's devices. ViteHub deletes the devices that are gone.

```ts [server/api/builds.post.ts] {1} fragment
const [error, report] = await webPush.send({ to: { user: 'ada' }, title: 'Build finished' }, { event })
if (error) throw error
return report
```

| Ada's devices | Report |
| --- | --- |
| Laptop and phone on | `{ "sent": 2, "gone": 0, "failed": 0 }` |
| Phone turned off notifications | `{ "sent": 1, "gone": 1, "failed": 0 }` |
::

## Use it when

| You need | Use |
| --- | --- |
| A notification on a phone or computer, with the page closed | Web Push |
| A message that the user keeps and can search | [Email](/docs/email) |
| Live updates on an open page | [Realtime](/docs/realtime) |
| Messages in Slack, Discord, or Telegram | [Channels](/docs/channels) |

## Hosts

::support-matrix{rows="web-push"}
::

Subscriptions and keys live in your [Database](/docs/database). Messages go straight to the push service of each browser. Read [Web Push hosts](/docs/web-push/hosts).

## Limits

- One message holds up to 3,993 bytes of JSON.
- On iPhone and iPad, the user must first add the site to the Home Screen.
- A push service accepts a message, but it does not tell you when the user reads it.

See [Limits and errors](/docs/web-push/limits-and-errors).

## Next

- [Send your first notification](/docs/web-push/get-started)
- [Turn notifications on in the browser](/docs/web-push/client)
- [Read the server API](/docs/web-push/server-api)

::agent-only
Enable Web Push with `webPush: true` and `auth: true` in `vitehub()`, or in `vitehub: {}` of `nuxt.config.ts`, after installing `@vite-hub/web-push`. `webPush` is a boolean only. Web Push adds `vitehub_web_push_keys` and `vitehub_web_push_subscriptions` to the default Database and enables `database` when unset. Run `vitehub database generate` and `vitehub database migrate`. Production needs `VITEHUB_SECRET`. `database: false` fails with `VITE_HUB_WEB_PUSH_DATABASE_OFF`.

On the server, import `webPush` from `vite-hub/web-push`: `send`, `save`, `remove`, and `publicKey`. Every method returns `[error, data]`. In the browser, import `webPush` from `vite-hub/web-push/client`: `status`, `subscribe`, and `unsubscribe`. Call `subscribe()` from a click. Do not write a service worker, make VAPID keys, or add subscription routes: ViteHub has them.
::
