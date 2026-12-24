---
title: Send your first notification
description: Turn on Push, create its Database tables, let a signed-in user turn notifications on, and send a notification from a server route.
layout: tutorial
codePanel: true
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Push sends a notification to every device of a user, also when your page is closed. In this tutorial, you turn on Push, add a button that asks for permission, and send a notification from a server route.

> [!NOTE] Before you start
> Start with an app that has [Auth](/docs/auth/get-started) and can sign a user in. Run every command from the app root. You need no account at a push service.

::tutorial-step{title="Install and enable Push"}
## Install and enable Push

:::copy-prompt
Install ViteHub Push and its Database dependencies in this app and set `push: true` without changing existing ViteHub plugins or options. Follow https://vitehub.dev/docs/push/get-started#install-and-enable-push
:::

Install Push with the Database packages that store its tables and run migrations:

```bash pm [commands/install]
pnpm add @vite-hub/push @vite-hub/database drizzle-orm@1.0.0-rc.6
pnpm add -D drizzle-kit@1.0.0-rc.6
```

Set `push: true` in your ViteHub options. Keep your other plugins and options.

:::tabs{sync="framework"}
::::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { auth: true, push: true },
})
```
::::

::::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ auth: true, push: true })],
})
```
::::
:::

`push: true` turns on `database` when it is unset.

::

::tutorial-step{title="Create the Push tables"}
## Create the Push tables

Generate the migration and apply it to your local database:

```bash [commands/migrate]
pnpm vitehub database generate
pnpm vitehub database migrate
```

The migration adds `vitehub_push_subscriptions` for the devices and `vitehub_push_keys` for the keys of your app. ViteHub makes the keys on first use. Without these tables, Push returns [`PUSH_TABLES_MISSING`](/docs/push/diagnostics/push_tables_missing).

::

::tutorial-step{title="Ask for permission"}
## Ask for permission

Call `push.subscribe()` when the user clicks a button. A browser ignores the question without a click.

```ts [src/notifications.ts]
import { push } from 'vite-hub/push/client'

const button = document.querySelector<HTMLButtonElement>('#notifications')!

button.addEventListener('click', async () => {
  button.textContent = await push.subscribe() === 'on' ? 'Notifications are on' : 'Notifications are off'
})
```

Add `<button id="notifications">Notify me</button>` to a page that a signed-in user sees, and load the script there.

::

::tutorial-step{title="Send a notification"}
## Send a notification

Send a message to the signed-in user from a server route:

```ts [server/api/notify.post.ts]
import { requireAuth } from 'vite-hub/auth/server'
import { push } from 'vite-hub/push'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const [error, report] = await push.send({
    to: { user: user.id },
    title: 'Build finished',
    body: 'All checks passed.',
    url: '/builds/42',
  }, { event })
  if (error) throw error
  return report
})
```

- `to: { user }` sends to every device of that user.
- `url` is the page that a click opens.
- `report` counts the devices: `{ sent, gone, failed }`.

::

::tutorial-step{title="Try it"}
## Try it

1. Start the app with `pnpm dev` and sign in.
2. Click **Notify me** and allow notifications.
3. Run `await fetch('/api/notify', { method: 'POST' }).then(r => r.json())` in the browser console.

The answer is `{ sent: 1, gone: 0, failed: 0 }`, and the notification appears. Click it to open `/builds/42`.

If `sent` is 1 but you see nothing, check that your operating system allows notifications from the browser.

::

## What happens when you deploy

- [Apply your migrations to the deployed database](/docs/database/migrations#migrate-when-you-deploy) before you serve traffic.
- Set [`VITEHUB_SECRET`](/docs/env/app-secret) on the host. ViteHub seals the private key with it.
- Serve the site over HTTPS. Browsers allow plain HTTP only on `localhost`.

If your app already sends Web Push, [keep your existing keys](/docs/push/server-api#keep-your-existing-vapid-keys), so your users do not have to subscribe again.

## Next steps

::card-group
:::card{title="Client" icon="i-lucide-globe" to="/docs/push/client"}
Show the right button for each status, and support iPhone.
:::

:::card{title="Server API" icon="i-lucide-code-2" to="/docs/push/server-api"}
Send to a user or a native app, and move from another library.
:::

:::card{title="Hosts" icon="i-lucide-cloud-cog" to="/docs/push/hosts"}
See what each host needs.
:::
::
