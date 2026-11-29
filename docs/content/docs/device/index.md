---
title: Device
layout: landing
navigation.title: Overview
description: Show the last server answer on a reload in place of a spinner, then ask the server again. The copies belong to the signed-in account.
navigation.order: 1
icon: i-lucide-hard-drive
---

::product-hero{tagline="A reload shows the last project list at once, not a spinner. Then the page asks the server again and shows the new list."}
  :::code-tree
  ```vue [app/components/ProjectList.vue] fragment
  <script setup lang="ts">
  interface Project { id: string, name: string }

  // Same shape as useFetch(): the last answer at once, then the new one
  const { data: projects, storedAt } = useStoredFetch<Project[]>(
    '/api/projects',
    { default: () => [] },
  )
  </script>

  <template>
    <p v-if="storedAt">Saved {{ storedAt.toLocaleString() }}. Checking…</p>
    <ul>
      <li v-for="project in projects" :key="project.id">
        {{ project.name }}
      </li>
    </ul>
  </template>
  ```

  ```ts [nuxt.config.ts]
  export default defineNuxtConfig({
    // Opens the device and auto-imports useStoredFetch()
    modules: ['vite-hub/nuxt'],
    vitehub: { device: { version: '1' } },
  })
  ```
  :::
::

## The problem

When the browser fetches the data of a page, each reload starts empty. The screen shows a spinner or an empty list until the server answers, also when the data did not change since the last visit.

Device keeps the last answer of each read in the browser, in IndexedDB. On the next visit, the page shows that copy at once, asks the server again, and replaces the copy with the new answer.

| On a reload | Without Device | With Device |
| --- | --- | --- |
| Before the server answers | A spinner or an empty list | The project list from the last visit, and `storedAt` |
| When the server answers | The project list | The new project list replaces the copy |
| When the request fails | An error | The copy stays on the screen, and `error` has the failure |

## How you use it

You replace `useFetch()` with `useStoredFetch()`, or `useAsyncData()` with `useStoredData()`. They return `data`, `status`, `error`, and `refresh()`, as the Nuxt composables do, and also `storedAt`, the time of the copy while the screen shows it. In Nuxt, the ViteHub module opens the device and auto-imports them. In a Vue app with Vite, you await `openDevice()` before `app.mount()`.

The "device" is this store of copies in the browser. It holds the copies of one signed-in account:

- **Your account only.** With ViteHub Auth in Nuxt, the module names the signed-in account for you. Without it, your session read names it, or you call `setDeviceAccount()`.
- **Sign-out deletes them.** A sign-out or another account deletes every copy, in every tab.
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

- [Get started](/docs/device/get-started): a project list that shows at once on a reload.
- [Browser API](/docs/device/browser-api): every function and option.
- [Limits and errors](/docs/device/limits-and-errors): what the device does not do, and the `DEVICE_*` codes.
