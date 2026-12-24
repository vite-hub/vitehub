# @vite-hub/push

`@vite-hub/push` sends notifications to the browsers and native apps of a user with Web Push. Subscriptions and keys live in the app's own Database. An app that uses `vite-hub` turns it on with `vitehub({ push: true, auth: true })` and imports from `vite-hub/push`. See the [Push docs](https://vitehub.dev/docs/push).

## Exports

| Entry | Purpose |
| --- | --- |
| `@vite-hub/push` | `push` with `send()`, `save()`, `remove()`, and `publicKey()`, and `createPush()` for a script or a test |
| `@vite-hub/push/client` | `push` with `status()`, `subscribe()`, and `unsubscribe()` for the browser |
| `@vite-hub/push/database` | The Drizzle tables for SQLite and Postgres |
| `@vite-hub/push/runtime` | The routes of the browser client and the server setup that generated files import |
| `@vite-hub/push/vite` | `hubPush()`, which `vitehub()` adds for you |

## Send a notification

```ts
import { push } from "vite-hub/push"

const [error, report] = await push.send({
  to: { user: "user_1" },
  title: "Build finished",
  url: "/builds/42",
})
if (error) throw error
console.log(report) // { sent: 2, gone: 0, failed: 0 }
```

ViteHub makes the VAPID keys on first use and seals the private key with `VITEHUB_SECRET`.
