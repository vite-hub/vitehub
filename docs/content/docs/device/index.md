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

## What you get

- [Stored Vue reads](/docs/device/browser-api#usestoredfetch): `useStoredFetch()` caches JSON GETs without storing errors; `useStoredData()` wraps custom loaders.
- [Account isolation](/docs/device/browser-api#setdeviceaccount): stores nothing before an account is named, and clears every tab on sign-out.
- [Build versions](/docs/device/browser-api#opendevice): bump `version` to wipe stale shapes on deploy.
- [Runtime inspection](/docs/device/browser-api#inspectdevice): call `inspectDevice()` for the account, storage mode, keys, and sizes.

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
