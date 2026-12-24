---
title: Turn notifications on in the browser
description: Read whether a browser gets notifications, ask for permission, turn notifications off, and support iPhone and iPad.
navigation.title: Client
navigation.order: 6
icon: i-lucide-globe
---

`webPush` from `vite-hub/web-push/client` turns the notifications of one browser on and off for the signed-in user. It needs [Auth](/docs/auth). ViteHub serves the service worker and the routes, so you write neither.

## Read the status

`webPush.status()` tells you what to show:

| Status | Meaning | What to show |
| --- | --- | --- |
| `on` | This browser gets the notifications of the signed-in user | A button that calls `webPush.unsubscribe()` |
| `off` | It does not | A button that calls `webPush.subscribe()` |
| `blocked` | The user refused notifications | Tell the user to allow them in the browser settings |
| `needs-install` | An iPhone or iPad with the site open in the browser | Tell the user to add the site to the Home Screen |
| `unsupported` | The browser has no Web Push | Nothing |

It asks the server too, so the status is right after another user signs in on the same browser.

## Turn notifications on and off

`webPush.subscribe()` and `webPush.unsubscribe()` return the new status:

```vue [app/components/NotificationButton.vue]
<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { webPush, type WebPushStatus } from 'vite-hub/web-push/client'

const status = ref<WebPushStatus>()
onMounted(async () => {
  status.value = await webPush.status()
})
</script>

<template>
  <button v-if="status === 'off'" @click="async () => { status = await webPush.subscribe() }">Notify me</button>
  <button v-else-if="status === 'on'" @click="async () => { status = await webPush.unsubscribe() }">Stop notifications</button>
  <p v-else-if="status === 'blocked'">Allow notifications for this site in your browser settings.</p>
  <p v-else-if="status === 'needs-install'">Add this site to your Home Screen to get notifications.</p>
</template>
```

- Call `subscribe()` from a click. Browsers ignore the question otherwise.
- `subscribe()` returns `off` when the user closes the question without an answer.
- Both throw when the server refuses the request, for example when the user is signed out.

## iPhone and iPad

Safari on iPhone and iPad supports Web Push only for a site on the Home Screen. Add a [web app manifest](https://developer.mozilla.org/docs/Web/Progressive_web_apps/Manifest) with `display: "standalone"`, so the site opens as an app. Until the user adds it, the status is `needs-install`.

## Your own service worker

The Web Push service worker controls only the path `/_vitehub/web-push/`, which has no page. A service worker of your app can control the rest of the site at the same time.

## Routes

The client calls these routes below your app's base path:

| Route | Use |
| --- | --- |
| `GET /_vitehub/web-push/worker.js` | The service worker |
| `GET /_vitehub/web-push/subscription` | The public key |
| `POST /_vitehub/web-push/subscription` | Save this browser |
| `DELETE /_vitehub/web-push/subscription` | Forget this browser |
| `POST /_vitehub/web-push/status` | Whether this browser is saved for the user |

All but the service worker need a signed-in user. The writes also need a request from your own origin.
