# @vite-hub/quotas

`@vite-hub/quotas` limits what each user can do on their plan. Reserve before the work, commit in the same Database batch or transaction as the work, and read what is left. In a ViteHub app, run `vitehub add quotas` to install the packages and create `server/quotas.ts`. See the [Quotas docs](https://vitehub.dev/docs/quotas) for app setup and guides.

## Exports

| Entry | Purpose |
| --- | --- |
| `@vite-hub/quotas` | `defineQuotas()`, `quotas`, `quotasErrors`, and the types |
| `@vite-hub/quotas/database` | `quotasSchema`, `quotasPostgresSchema`, `quotasTables`, `quotasPostgresTables`, `quotasTableNames` |
| `@vite-hub/quotas/operations` | `quotasOperations` for `quotas.list`, `quotas.read`, and `quotas.reset` |
| `@vite-hub/quotas/runtime` | `installQuotas()`, `installedQuotas()`, `quotas` |
| `@vite-hub/quotas/vite` | `hubQuotas()`, which `vitehub()` adds for you, `findQuotasFile()`, `quotasConsoleSection` |

## Define

Default-export the meters and plans from `server/quotas.ts`. ViteHub generates `.vitehub/quotas.d.ts` so meter names and `hold.statements()` are typed for your app:

```ts [server/quotas.ts]
import { defineQuotas } from "vite-hub/quotas"

export default defineQuotas({
  meters: { publishes: { per: "month" } },
  plans: { free: { publishes: 10 }, pro: { publishes: null } },
  plan: userId => userId.startsWith("pro-") ? "pro" : "free",
})
```

## Reserve and commit

```ts fragment
import { useDatabase } from "vite-hub/database"
import { quotas } from "vite-hub/quotas"

const [error, hold] = await quotas.reserve(userId, { publishes: 1 })
if (error) throw error
await using _ = hold
const { db, schema } = useDatabase()
await db.batch([db.insert(schema.pages).values(page), ...hold.statements()])
```

- A refused reserve returns `QUOTAS_EXCEEDED` with status `429` and `Retry-After` for a `per` meter, or `403` for a stock meter. Concurrent reserves never pass the limit together on SQLite, libSQL, D1, or Postgres.
- An empty subject returns `QUOTAS_INPUT_INVALID` (`400`) before `plan()` runs. A plan name outside `plans` returns `QUOTAS_PLAN_UNKNOWN` (`500`), and a throwing `plan()` returns `QUOTAS_PLAN_FAILED` (`503`).
- Pass `{ transaction: tx }` to `hold.statements()` to run inside `db.transaction()` on SQLite, libSQL, or Postgres (keep `await using _ = hold`). Calling `hold.statements()` on an already settled hold throws `QUOTAS_HOLD_SETTLED` (`409`).
- Holds stop counting after 15 minutes and free their key. A late commit counts once in the original window while the hold row exists, even beyond 24 hours. A reserve for the same subject deletes holds that expired at least 24 hours ago. After a commit, cleanup, or user deletion removes the row, the same statements count nothing.
