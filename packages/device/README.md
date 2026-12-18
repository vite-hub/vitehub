# @vite-hub/device

Stored reads for the browser. A screen shows the last server answer at once from the device, then asks the server again. The copies belong to the signed-in account: another account or a sign-out deletes them. ViteHub apps import it as `vite-hub/device` and `vite-hub/device/vue`.

## Install

```sh
pnpm add @vite-hub/device
```

It has no dependency on Sync or Auth, and it needs no server code.

## Use

In a Vue app with Vite, open the device before the app mounts, so the first render reads the stored copies:

```ts
// src/main.ts
import { createApp } from 'vue'
import { openDevice } from '@vite-hub/device'
import App from './App.vue'

await openDevice({ version: '1' })
createApp(App).mount('#app')
```

## User reference

- [Device get started](https://vitehub.dev/docs/device/get-started) for Nuxt setup, naming an account, and `useStoredFetch()`.
- [Device browser API](https://vitehub.dev/docs/device/browser-api) for `openDevice()`, `setDeviceAccount()`, `clearDevice()`, `inspectDevice()`, `useStoredData()`, `useStoredFetch()`, Nuxt options (`device.version`, `device.account`, `device: false`), and server rendering.
- [Device limits and errors](https://vitehub.dev/docs/device/limits-and-errors) for security boundaries, 5 MB / 1 s limits, and `DEVICE_*` diagnostic codes (`https://vitehub.dev/docs/device/diagnostics/<code>`).

## Contributor contracts

- **Fixed account and `account` read**: An app without user accounts can name a fixed account, such as `'public'`. A read with `account` keeps the answer that named the account and does not call its loader again for that naming.
- **Cross-tab generations**: `clearDevice()` and account changes reach every tab through a `BroadcastChannel`. Each start-over of the disk assigns a new generation, and a write applies only when the disk still holds the tab's generation. A new generation from another tab, even for the same account, resets this tab so every read shows its default and reruns its loader; a suspended tab that missed a message fails its write and drops what it held.
