---
title: Show a saved project list on reload
description: Keep the last project list in the browser with ViteHub Device so it can show while the browser asks the server for a fresh list.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

On reload, a fetched list normally shows a spinner until the server responds. In this tutorial, you build a project list that shows a saved copy from the browser while fetching fresh data. A client-only app shows the copy on its first render; a server-rendered Nuxt app shows it after hydration. You need a Nuxt app or a Vue + Vite app with a JSON route such as `GET /api/projects`.

::tutorial-step{title="Install Device"}
## Install Device

```bash [commands/install]
pnpm add @vite-hub/device
```

::

::tutorial-step{title="Open the device"}
## Open the device

The device reads the stored answers into memory, so a render can show them.

:::tabs{sync="framework"}
::::tabs-item{label="Nuxt"}
The ViteHub module opens the device for you when `@vite-hub/device` is installed. On a page that the server rendered, it opens the device after hydration, so hydration does not wait for it. With `ssr: false`, it opens the device before the app mounts.

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { device: { version: '1' } },
})
```

`useStoredData()`, `useStoredFetch()`, `setDeviceAccount()`, `clearDevice()`, and `inspectDevice()` are auto-imported.
::::

::::tabs-item{label="Vite"}
Await `openDevice()` before the app mounts, so the first render can show the stored answers:

```ts [src/main.ts]
import { createApp } from 'vue'
import { openDevice } from 'vite-hub/device'
import App from './App.vue'

await openDevice({ version: '1' })
createApp(App).mount('#app')
```

With server rendering, also await `openDevice()` before `app.mount()`. A component that hydrates server HTML renders what the server rendered first, then shows the stored answers when it mounts.
::::
:::

- `version` names the shape of your data. Change it when an answer changes shape, and the device deletes the old copies. Without it, a new build keeps the copies.
- `openDevice()` never fails. Without IndexedDB, the copies stay in memory.

::

::tutorial-step{title="Name the account"}
## Name the account

The device keeps the copies of one account.

With [ViteHub Auth](/docs/auth) in Nuxt, there is nothing to write. The module names the account of `useUserSession()`, and `signOut()` waits until the copies are gone before it opens the next page.

Without it, read the session with `useStoredFetch()` and give it `account`, so each answer names who is signed in:

```ts [src/composables/useSession.ts]
import { useStoredFetch } from 'vite-hub/device/vue'

export function useSession() {
  return useStoredFetch<{ user: { id: string } | null }>('/api/session', {
    account: session => session.user?.id ?? null,
  })
}
```

Call `useSession()` in `App.vue`. Device stores the session response under its account for the next visit. Other reads store responses only for requests started after the session responds; earlier reads display their data and refetch. Another account, or `null` after sign-out, deletes every copy. Stored session copies and non-2xx responses never set the account; only a fresh 2xx server response does.

If your app knows the account another way, such as from the HTML or an auth client, call `setDeviceAccount(id)` instead.

::

::tutorial-step{title="Read the projects"}
## Read the projects

Create `ProjectList.vue` in your components folder:

```vue [components/ProjectList.vue]
<script setup lang="ts">
import { useStoredFetch } from 'vite-hub/device/vue'

interface Project {
  id: string
  name: string
}

const { data: projects, status, storedAt } = useStoredFetch<Project[]>('/api/projects', { default: () => [] })
</script>

<template>
  <p v-if="storedAt">Saved {{ storedAt.toLocaleString() }}.</p>
  <p v-if="status === 'pending'">Checking for changes…</p>
  <p v-else-if="status === 'error'">Could not load the latest projects.</p>
  <ul>
    <li v-for="project in projects" :key="project.id">{{ project.name }}</li>
  </ul>
</template>
```

- `useStoredFetch()` sends a GET request and reads the JSON. The URL is the key of the stored copy, so each URL and query has its own copy. In Nuxt, you can leave out the import.
- An answer that is not 2xx goes to `error` with `DEVICE_FETCH_FAILED`. The device does not store it, and the stored copy stays on the screen.
- `storedAt` is the time of the stored copy while the screen shows it, and `undefined` after the server answers.

For a request that is not a GET of JSON, use `useStoredData()` with your own loader. See the [Browser API](/docs/device/browser-api#usestoreddata).

::

::tutorial-step{title="Reload the page"}
## Reload the page

Open the page, wait for the list to load after naming the account, then reload. A client-only app renders the saved copy immediately with "Saved" above it. A server-rendered app starts with the server's empty list and shows the saved copy after hydration if it arrives before the fresh response. Once the server responds, the fresh list replaces it and "Saved" disappears.

To see what the device holds, log `inspectDevice()` from your app:

```ts [src/debug.ts]
import { inspectDevice } from 'vite-hub/device'

console.log(inspectDevice())
```

It returns the account that you named, `persisted: true`, `storage: 'indexeddb'`, and one entry for `/api/projects` with its time and size in bytes.

::

## In production

The stored copy lives in the browser, not on the server. Each read still calls your route, and your route still checks the session. On a shared computer, the next visitor sees the previous account's copies until your app sets the new account, so call `setDeviceAccount(null)` on sign-out. ViteHub Auth in Nuxt does this automatically.

## Next

- [Browser API](/docs/device/browser-api): every function and option.
- [Limits and errors](/docs/device/limits-and-errors): what the device does not do, and the `DEVICE_*` codes.
