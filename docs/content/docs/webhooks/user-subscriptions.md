---
title: User subscriptions
description: Let each signed-in user subscribe their own https URL to events of the app, from the Console or the Console MCP, with a verified URL and a recheck of their access before each post.
navigation.title: User subscriptions
navigation.order: 11
icon: i-lucide-bell-ring
---

A **user subscription** lets a signed-in user send chosen events of the app to their own URL. It is a [member endpoint](/docs/webhooks/member-endpoints) with a state, so it reuses the same sealed URL and secret, the same signed delivery, and the same history. There is no second ledger.

Subscriptions are **off** until the app turns them on. The app decides which events leave, to which hosts, how many a user may have, and who may read what.

## Turn subscriptions on

Enable member endpoints and Events with a Vite plugin.

```ts [subscriptions.ts]
export const subscriptions = {
  name: 'my-app:subscriptions',
  vitehub: {
    webhooks: { memberEndpoints: true, events: true, reason: 'Users subscribe to comments.' },
  },
}
```

Register the plugin alongside ViteHub. Database stores subscriptions and deliveries. Queue handles retries.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts] fragment
import { subscriptions } from './subscriptions'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { database: true, queue: true },
  vite: { plugins: [subscriptions] },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts] fragment
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { subscriptions } from './subscriptions'

export default defineConfig({
  plugins: [vitehub({ database: true, queue: true }), subscriptions],
})
```
:::
::

In a server plugin, call `configureUserSubscriptions()` once. The `comments.comment` event contains the IDs of a thread and a message. The app looks up the thread to find the resource and checks the user's current permissions. Here, `readThreadSubject` and `canRead` are functions in the app.

```ts [server/plugins/subscriptions.ts] fragment
import { configureUserSubscriptions } from 'vite-hub/webhooks'

export default () =>
  configureUserSubscriptions({
    events: ['comments.comment'],
    trustedHosts: ['hooks.example.com'],
    maxPerUser: 5,
    async subject({ data }) {
      if (!data || typeof data !== 'object' || !('thread' in data) || typeof data.thread !== 'string')
        throw new Error('Missing comment thread')
      return await readThreadSubject(data.thread)
    },
    authorize: ({ owner, subject }) => canRead(owner, subject),
  })
```

Make `readThreadSubject` return the resource, such as `{ kind: 'page', id: '/guide' }`. If the thread cannot be resolved, deny the delivery. Allow an absent subject only for owners who have access to the whole app.

| Option | What it does |
| --- | --- |
| `events` | The events a user may choose, by exact name. Nothing else is exported. `*.failed` events never are. |
| `trustedHosts` | The exact hosts a URL may use, such as `hooks.example.com`. Always https. No redirect is followed. An empty list turns subscriptions off. |
| `maxPerUser` | The quota of one user. Default 5, at most 50. |
| `subject` | Finds the resource an event is about, with the real lookup of your app. An event with no resource only reaches a subscription with no scope. |
| `authorize` | Whether `owner` may read `subject` now. A throw defers a post and denies a change. |

`authorize` runs on every change and **before each post**, including each retry and each redelivery. When the answer is no, the post is cancelled. A user who loses access stops getting events at once, with no cleanup job.

A subscription never posts without this policy: when the app stops calling `configureUserSubscriptions()`, every waiting post and retry is cancelled. `trustedHosts` applies only to subscriptions. Pass `members` for the other member endpoints of the app: its `trustedHosts` stay separate and never widen the hosts of a subscription. Create quotas, edits, and tests are atomic: two requests at once cannot pass the quota, and a test that finishes after the URL changed or the subscription was deleted is refused.

## What a user does

The Console page **Webhooks** has two tabs. **Application** lists the webhooks of the code, read-only, with their triggers and deliveries. **Personal** is where a signed-in user manages their own subscriptions. The Console MCP offers the same operations.

| Step | Operation | Notes |
| --- | --- | --- |
| List | `webhooks.subscriptions` | Shows the options and the user's own rows. Never a URL path, a secret, or event data. |
| Add | `webhooks.subscription-create` | Name, URL, events, and an optional scope `{ subject: { kind, id } }`. Returns the secret **once**. |
| Test | `webhooks.subscription-test` | Sends a challenge. At most one test every 10 seconds. |
| Activate | `webhooks.subscription-activate` | Needs a valid proof first. |
| Pause, resume | `webhooks.subscription-pause`, `webhooks.subscription-resume` | Resume checks the access again. |
| Edit | `webhooks.subscription-update` | A new URL, or `rotateSecret`, sends it back to `unverified`. |
| History | `webhooks.subscription-deliveries` | State, attempts, and last status. Never the body. Redeliver with `webhooks.redeliver` and both `id` (delivery) and `subscriptionId`. |
| Delete | `webhooks.subscription-delete` | Waiting deliveries are cancelled. |

A subscription is `unverified`, then `verified` after a good test, then `active`. Only events emitted after activation or resume can reach the URL. Changing the resource or adding events starts a fresh window. Queued retries and redeliveries from an earlier window are cancelled. An admin can still disable an endpoint from the Members table, and a user cannot undo that.

## Verify the URL

A test posts a short-lived JSON challenge, signed like each delivery:

```json
{ "type": "webhooks.verification", "challenge": "…", "expiresAt": 1760000000000 }
```

The receiver answers `2xx` with the header `x-vitehub-proof`, set to the hex HMAC-SHA256 of the `challenge` text, keyed with the secret:

```ts
import { createHmac } from 'node:crypto'

export function signChallenge(challenge: string, secret: string) {
  return createHmac('sha256', secret).update(challenge).digest('hex')
}
```

Without a valid proof the subscription stays `unverified`. Check `x-hub-signature-256` first, as for any delivery.

## Who can do what

- A user sees and changes only their own subscriptions. Another user's id answers `WEBHOOKS_ENDPOINT_NOT_FOUND`.
- The Console needs a verified email that maps to an app user. The CLI has no owner and is refused.
- In `console.authorize`, return `{ sections: ['webhooks:personal'] }` for people who manage only their own subscriptions. Use `webhooks:personal:read` for their list and history alone.
- Reserve `webhooks` for administrators. It includes the Application tab, member endpoint controls and the ability to cancel pending deliveries. Combine `webhooks:read` with `webhooks:personal` to allow application-wide inspection and personal changes.
- The MCP runs each change through `run_destructive_operation` with `confirm: true`.
