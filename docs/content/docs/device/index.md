---
title: Device
layout: landing
navigation.title: Overview
description: Use a saved server answer on reload while the browser asks the server for a fresh one.
navigation.order: 1
icon: i-lucide-hard-drive
---

::product-hero{headline="Show stored server answers before the network replies." tagline="Use `openDevice()` and `useStoredFetch()` to show an account's last JSON answer, then refresh it."}
  :landing-demo{name="device"}
::

::code-tree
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

:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { device: { version: '1' } },
})
```
:::

:::framework{name="Nitro"}
```ts [src/main.ts]
import { createApp } from 'vue'
import { openDevice } from 'vite-hub/device'
import App from './App.vue'

await openDevice({ version: '1' })
createApp(App).mount('#app')
```
:::

:::framework{name="Vite"}
```ts [src/main.ts]
import { createApp } from 'vue'
import { openDevice } from 'vite-hub/device'
import App from './App.vue'

await openDevice({ version: '1' })
createApp(App).mount('#app')
```
:::
::

[Install `@vite-hub/device`](/docs/device/get-started#install-device) before you use this example. In Nuxt, ViteHub Auth can name the account for you. Otherwise, [name the account in your app](/docs/device/get-started#name-the-account) so Device can save the list.

## Pick it when

Pick Device for read-only browser caching per account. Pick Sync for offline edits, or Cache for server caching.

::product-features
  :::product-feature-item{title="Stored reads for Vue" icon="i-lucide-hard-drive" to="/docs/device/browser-api#usestoredfetch"}
  `useStoredFetch()` runs JSON GETs and never stores errors. `useStoredData()` wraps loaders. SSR shows copies after hydration.
  :::

  :::product-feature-item{title="One account, cleared on sign-out" icon="i-lucide-user-check" to="/docs/device/browser-api#setdeviceaccount"}
  Stores nothing before you name an account. Switching accounts or `setDeviceAccount(null)` on sign-out clears every tab.
  :::

  :::product-feature-item{title="Size caps and build versions" icon="i-lucide-gauge" to="/docs/device/limits-and-errors#limits"}
  Caps 5 MB across tabs; `maxAge` defaults to 7 days. `version` clears old builds; `inspectDevice()` lists stored keys.
  :::

  :::product-feature-item{title="Unencrypted, read-only cache" icon="i-lucide-shield-alert" to="/docs/device/limits-and-errors#what-a-stored-copy-is-not"}
  IndexedDB is unencrypted; store no secrets. No offline writes; uses memory without IndexedDB.
  :::
::

## Next

- [Reload a stored list](/docs/device/get-started)
- [Read the browser API](/docs/device/browser-api)
- [Check Device limits](/docs/device/limits-and-errors)
