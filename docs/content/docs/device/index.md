---
title: Device
layout: landing
navigation.title: Overview
description: Use a saved server answer on reload while the browser asks the server for a fresh one.
navigation.order: 1
icon: i-lucide-hard-drive
---

::product-hero{tagline="Show a saved project list instead of waiting on a spinner. Ask the server for a fresh list on each reload."}
  :::code-tree
  ```vue [components/ProjectList.vue] fragment
  <script setup lang="ts">
  import { useStoredFetch } from 'vite-hub/device/vue'

  interface Project { id: string, name: string }

  const { data: projects, status, storedAt } = useStoredFetch<Project[]>(
    '/api/projects',
    { default: () => [] },
  )
  </script>

  <template>
    <p v-if="storedAt">Saved {{ storedAt.toLocaleString() }}.</p>
    <p v-if="status === 'pending'">Checking for changes…</p>
    <p v-else-if="status === 'error'">Could not load the latest projects.</p>
    <ul>
      <li v-for="project in projects" :key="project.id">
        {{ project.name }}
      </li>
    </ul>
  </template>
  ```

    ::::framework{name="Nuxt"}
    ```ts [nuxt.config.ts]
    export default defineNuxtConfig({
      modules: ['vite-hub/nuxt'],
      vitehub: { device: { version: '1' } },
    })
    ```
    ::::

    ::::framework{name="Nitro"}
    ```ts [src/main.ts]
    import { createApp } from 'vue'
    import { openDevice } from 'vite-hub/device'
    import App from './App.vue'

    await openDevice({ version: '1' })
    createApp(App).mount('#app')
    ```
    ::::

    ::::framework{name="Vite"}
    ```ts [src/main.ts]
    import { createApp } from 'vue'
    import { openDevice } from 'vite-hub/device'
    import App from './App.vue'

    await openDevice({ version: '1' })
    createApp(App).mount('#app')
    ```
    ::::
  :::
::

[Install `@vite-hub/device`](/docs/device/get-started#install-device) before you use this example. In Nuxt, ViteHub Auth can name the account for you. Otherwise, [name the account in your app](/docs/device/get-started#name-the-account) so Device can save the list.

## The problem

When the browser fetches the data of a page, each reload starts empty. The screen shows a spinner or an empty list until the server answers, also when the data did not change since the last visit.

Device keeps server answers in IndexedDB in the browser. When a client-only app opens Device before it mounts, the first render can show a saved copy. In the server-rendered Nuxt example, the list starts empty. A usable copy can show after hydration if the fresh answer has not arrived yet.

| On a reload | Without Device | With Device |
| --- | --- | --- |
| Before the server answers | A spinner or an empty list | The last project list and `storedAt` once a usable copy is ready |
| When the server answers | The project list | The new project list replaces the copy |
| When the request fails | An error | A displayed copy stays on the screen, and `error` has the failure |

## How you use it

You replace `useFetch()` with `useStoredFetch()`, or `useAsyncData()` with `useStoredData()`. They return `data`, `status`, `error`, and `refresh()`, as the Nuxt composables do, and also `storedAt`, the time of the copy while the screen shows it. In Nuxt, the ViteHub module opens the device and auto-imports them. In a Vue app with Vite, you await `openDevice()` before `app.mount()`.

The "device" is this store of copies in the browser. It holds the copies of one signed-in account:

- **One account at a time.** With ViteHub Auth in Nuxt, the module names the signed-in account for you. Without it, your session read names it, or you call `setDeviceAccount()`. On a shared browser, the previous account's copies can show until the app identifies the current account. See [Device limits](/docs/device/limits-and-errors#what-a-stored-copy-is-not).
- **Sign-out deletes them.** Naming a different account or calling `setDeviceAccount(null)` at sign-out clears the stored copies across tabs. ViteHub Auth in Nuxt does this for you.
- **No account, no disk.** Until the page names an account, the device stores nothing.
- **The server still checks every request.** A copy only changes what the screen shows first. Each read still calls your route, and your route checks the session.

## What you get

| Part | What it does |
| --- | --- |
| Stored reads | `useStoredFetch()` sends a GET for JSON, and never stores an answer that is not 2xx. `useStoredData()` takes your own loader, for another method or a client SDK. |
| Nuxt | The ViteHub module opens the device, auto-imports the reads, and with ViteHub Auth, names the account and waits for the copies to go on sign-out. |
| Caps | A copy older than `maxAge` (7 days by default) does not show. The device keeps at most 5 MB, and deletes the oldest copies first. |
| Versions | `openDevice({ version })` deletes the copies of another version, so a new build does not show data of an old shape. |
| Fallback | In a private window or sandboxed frame without IndexedDB, copies stay in memory. |
| Inspection | `inspectDevice()` returns the account, the storage, and each copy with its key, time, and size. |

Device is not a server cache and does not keep writes. To edit rows offline and sync them later, use [Sync](/docs/sync).

## Next

- [Get started](/docs/device/get-started): build a project list that can show a saved copy on reload.
- [Browser API](/docs/device/browser-api): every function and option.
- [Limits and errors](/docs/device/limits-and-errors): what the device does not do, and the `DEVICE_*` codes.
