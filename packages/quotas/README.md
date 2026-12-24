# @vite-hub/quotas

`@vite-hub/quotas` limits what each user can do on their plan. Reserve before the work, commit in the same Database batch as the work, and read what is left. See the [Quotas docs](https://vitehub.dev/docs/quotas) for ViteHub app setup and guides.

## Exports

| Entry | Purpose |
| --- | --- |
| `@vite-hub/quotas` | `defineQuotas()`, `quotas`, and the types |
| `@vite-hub/quotas/operations` | `quotasOperations` for `quotas.list`, `quotas.read`, and `quotas.reset` |
| `@vite-hub/quotas/vite` | `hubQuotas()`, which `vitehub()` adds for you, `findQuotasFile()`, `quotasConsoleSection` |

## Define

Default-export the meters and plans from `server/quotas.ts`:

```ts
import { defineQuotas } from "vite-hub/quotas"

export default defineQuotas({
  meters: { publishes: { per: "month" } },
  plans: { free: { publishes: 10 }, pro: { publishes: null } },
  plan: userId => userId.startsWith("pro-") ? "pro" : "free",
})
```

## Reserve and commit

```ts fragment
import { db } from "vite-hub/database"
import { quotas } from "vite-hub/quotas"

const [error, hold] = await quotas.reserve(userId, { publishes: 1 })
if (error) throw error
await using _ = hold
await db.batch([db.insert(pages).values(page), ...hold.statements()])
```

A refused reserve returns `QUOTAS_EXCEEDED` with status 429 and `Retry-After`. Concurrent reserves never pass the limit together, on SQLite, libSQL, D1, and Postgres.
