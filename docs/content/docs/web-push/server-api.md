---
title: Web Push server API
description: Send a notification to a user or a native app, save and remove devices, read the public key, and keep the VAPID keys of an existing app.
navigation.title: Server API
navigation.order: 3
icon: i-lucide-code-2
---

Import `webPush` from `vite-hub/web-push` in server code. Every method returns [`[error, data]`](/docs/reference/errors-diagnostics).

## Send a notification

```ts [server/utils/notify.ts]
import { webPush } from 'vite-hub/web-push'

const [error, report] = await webPush.send({
  to: { user: 'user_1' },
  title: 'Build finished',
  body: 'All checks passed.',
  url: '/builds/42',
  tag: 'build-42',
  ttl: '1h',
})
if (error) throw error
console.log(report) // { sent: 2, gone: 0, failed: 0 }
```

| Field | Use |
| --- | --- |
| `to` | `{ user }` for every device of a user, or `{ user, device }` for one native app |
| `title` | The first line. A browser shows nothing without it |
| `body` | The text below it |
| `url` | The page that a click opens. The default is the start page |
| `tag` | A notification replaces the earlier one with the same tag |
| `data` | Your own JSON fields, for a native app |
| `ttl` | How long the push service keeps the message for a device that is offline. The default is `1d` |

Pass `{ event }` as the second argument when your [`defineAuth()`](/docs/auth) reads the request.

To notify users when someone mentions them in Comments, see [Notify mentioned people](/docs/comments/configure#notify-mentioned-people).

### Read the report

- `sent`: the push service took the message.
- `gone`: the user turned notifications off or removed the app. ViteHub deletes the device.
- `failed`: the push service refused the message or did not answer. ViteHub logs the reason and keeps the device.

All three are 0 when the user has no device. `error` is set only when nothing could be sent, for example when the message is too long.

### When a session ends

A browser stops getting notifications when the user signs out or the session ends. `send()` checks the sessions first and deletes the devices of ended ones. When Auth deletes a user, ViteHub deletes the devices of that user too.

## Send to a native app

An Android app can use Web Push with its Firebase endpoint. Give it the public key, then save what it sends back:

```ts [server/api/devices.post.ts]
import { requireAuth } from 'vite-hub/auth/server'
import { webPush } from 'vite-hub/web-push'
import { defineEventHandler, readValidatedBody } from 'vite-hub/server'
import * as v from 'valibot'

const Device = v.object({ endpoint: v.string(), keys: v.object({ p256dh: v.string(), auth: v.string() }), device: v.string() })

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const { endpoint, keys, device } = await readValidatedBody(event, Device)
  const [error] = await webPush.save({ endpoint, keys }, { user: user.id, device })
  if (error) throw error
  return { saved: true }
})
```

- `webPush.publicKey()` returns the key that the app subscribes with.
- `device` is your own id for the app. `webPush.send({ to: { user: 'user_1', device: 'pixel-9' }, … })` finds it. Two users can have the same id.
- Send a message without a `title` only to `{ user, device }`. A browser must show every message, and Safari ends the subscription of a site that does not.
- Pass `session` to stop the notifications when that Auth session ends.
- The app gets one flat JSON object: your `data` fields beside `title`, `body`, `url`, and `tag`.

## Remove devices

```ts [server/utils/forget.ts]
import { webPush } from 'vite-hub/web-push'

await webPush.remove({ user: 'user_1', device: 'pixel-9' })
await webPush.remove({ user: 'user_1' })
```

## Keep your existing VAPID keys

A subscription works only with the key pair it was made with. To move an app that already sends Web Push, copy your key pair and subscriptions into the Web Push tables in a migration, after the one that creates them:

```sql [server/databases/default/migrations/copy-push.sql]
INSERT INTO vitehub_web_push_keys (id, public_key, private_key)
SELECT 'vapid', public_key, private_key FROM my_push_keys;

INSERT INTO vitehub_web_push_subscriptions (endpoint, user_id, session_id, device, p256dh, auth, created_at)
SELECT endpoint, user_id, NULL, NULL, p256dh, auth, 0 FROM my_push_subscriptions;
```

- `id` must be `vapid`.
- `private_key` is the 43-character base64url key that `web-push generate-vapid-keys` prints. ViteHub seals it with `VITEHUB_SECRET` on the first send.
- `created_at` is in milliseconds.

A browser that subscribed through your own service worker keeps that worker. Keep the file until those users call `webPush.subscribe()`.

## Use it without an app

`createWebPush()` makes the same object over a Drizzle Database that you pass, for a script or a test.
