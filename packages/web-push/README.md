# @vite-hub/web-push

`@vite-hub/web-push` sends notifications to the browsers and native apps of a user with Web Push. Subscriptions and keys live in the app's own Database. An app that uses `vite-hub` turns it on with `vitehub({ webPush: true, auth: true })` and imports from `vite-hub/web-push`. See the [Web Push docs](https://vitehub.dev/docs/web-push).

## Exports

| Entry | Purpose |
| --- | --- |
| `@vite-hub/web-push` | `webPush` with `send()`, `save()`, `remove()`, and `publicKey()`, and `createWebPush()` for a script or a test |
| `@vite-hub/web-push/client` | `webPush` with `status()`, `subscribe()`, and `unsubscribe()` for the browser |
| `@vite-hub/web-push/database` | The Drizzle tables for SQLite and Postgres |
| `@vite-hub/web-push/runtime` | The routes of the browser client and the server setup that generated files import |
| `@vite-hub/web-push/vite` | `hubWebPush()`, which `vitehub()` adds for you |

## Send a notification

```ts
import { webPush } from "vite-hub/web-push"

const [error, report] = await webPush.send({
  to: { user: "user_1" },
  title: "Build finished",
  url: "/builds/42",
})
if (error) throw error
console.log(report) // { sent: 2, gone: 0, failed: 0 }
```

ViteHub makes the VAPID keys on first use and seals the private key with `VITEHUB_SECRET`.
