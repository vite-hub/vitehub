---
title: Device
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Use a saved server answer on reload while the browser asks the server for a fresh one.
navigation.order: 1
icon: i-lucide-hard-drive
---

::product-hero{install="pnpm add @vite-hub/device" headline="Show stored answers before the network replies." tagline="Call `openDevice()` from `vite-hub/device` and `useStoredFetch()` from `vite-hub/device/vue` for instant JSON reloads."}
  :landing-demo{name="device"}
::

Nuxt with ViteHub Auth names the account automatically. Otherwise, [name the signed-in account](/docs/device/get-started#name-the-account) before expecting Device to save the list.

## How it works

::how-it-works
### [Show the stored list](/docs/device/browser-api#usestoredfetch)

The stored copy shows first. The request runs on each visit.

```ts [components/ProjectList.vue] {2} fragment
const { data: projects, status, storedAt } = useStoredFetch<Project[]>(
  '/api/projects',
  { default: () => [] },
)
```

| Request | List on the page | Stored copy |
| --- | --- | --- |
| Pending | 3 projects | 3 projects |
| `200` | 4 projects | 4 projects |
| `500`, next visit | 4 projects | 4 projects |

### [Name the account](/docs/device/browser-api#setdeviceaccount)

The device stores nothing before the page names an account.

```ts [src/session.ts] {2} fragment
export async function onSession(user: { id: string } | null) {
  const [error] = await setDeviceAccount(user?.id ?? null)
  if (error) console.warn(error.why, error.fix)
}
```

| Account | Stored copies |
| --- | --- |
| Same account | Stay |
| Another account | Deleted in all tabs |
| `null` | Deleted in all tabs, and storage stops |
::

## Use it when

| You need | Use |
| --- | --- |
| Read-only browser caching of JSON answers per account | Device |
| Offline edits that sync back to SQLite | [Sync](/docs/sync) |
| Server-side values read by key | [KV](/docs/kv) |

## Hosts

::support-matrix{mode="static"}

| Primitive | Browser with IndexedDB | Browser without IndexedDB | Deployment |
| --- | --- | --- | --- |
| Device | IndexedDB | Memory only | Any host |

::

## Limits

- 5 MB JSON budget across tabs; answers over 5 MB are skipped, oldest entries evict first.
- Default `maxAge` is 7 days; `openDevice()` waits 1 second for IndexedDB before memory fallback.
- One account at a time, JSON only, read-only, and unencrypted in IndexedDB.

See [Limits and errors](/docs/device/limits-and-errors).

## Next

- [Reload a stored list](/docs/device/get-started)
- [Read the browser API](/docs/device/browser-api)

::agent-only
Import `openDevice`, `setDeviceAccount`, `clearDevice`, and `inspectDevice` from `vite-hub/device`. Import `useStoredFetch` and `useStoredData` from `vite-hub/device/vue` (auto-imported in Nuxt). Install with `pnpm add @vite-hub/device`.

In Nuxt, configure `vitehub: { device: { version: '1' } }`. In Vite, await `openDevice({ version: '1' })` before `app.mount()`. Name the active account with `setDeviceAccount(id)` or follow the [session fetch example](/docs/device/get-started#name-the-account). Clear the account with `setDeviceAccount(null)` on sign-out (ViteHub Auth handles account setup and sign-out in Nuxt).

Never store secrets or tokens in IndexedDB. `setDeviceAccount()` and `clearDevice()` return `[error, undefined]`. Non-2xx responses set `error` with `DEVICE_FETCH_FAILED` and leave the stored copy intact.
::
