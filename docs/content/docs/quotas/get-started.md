---
title: Add a quota
description: Limit a user to two report runs a day, refuse the third with HTTP 429 and Retry-After, and read usage from the CLI.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Limit each user to two report runs a day, refuse the third with HTTP `429`, and inspect usage from the CLI. Start with the app from [Installation](/docs/getting-started/installation) and run every command from the app root.

::tutorial-step{title="Install Quotas"}
## Install Quotas

Add Quotas. The command installs `@vite-hub/quotas` and the Database packages, and creates `server/quotas.ts`:

```bash [commands/add]
pnpm vitehub add quotas
```

::

::tutorial-step{title="Define meters and plans"}
## Define meters and plans

A meter is what you count. A plan gives each meter a limit, where `null` means no limit. Update `server/quotas.ts` so free users get two runs a day:

```ts [server/quotas.ts]
import { defineQuotas } from 'vite-hub/quotas'

export default defineQuotas({
  meters: {
    runs: { per: 'day' },
  },
  plans: {
    free: { runs: 2 },
    pro: { runs: null },
  },
  plan: userId => userId.startsWith('pro-') ? 'pro' : 'free',
})
```

`plan()` receives the subject (usually a user id) and returns a plan name from `plans`; it can be async and read the Database. ViteHub writes `.vitehub/quotas.d.ts` so meter names are typed and a plan missing a meter is a type error.

`server/quotas.ts` turns on the default Database and adds the `vitehub_quota_usage` and `vitehub_quota_holds` tables. Generate the migration:

```bash [commands/migrate]
pnpm vitehub database generate
```

The dev server applies pending migrations when it starts. Before you deploy to a hosted database or Cloudflare D1, [apply the migration](/docs/database/migrations#migrate-when-you-deploy).

::

::tutorial-step{title="Reserve before the work"}
## Reserve before the work

Create `server/api/reports.post.ts` to reserve one run before the work and commit the hold after it:

```ts [server/api/reports.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { quotas } from 'vite-hub/quotas'

export default defineEventHandler(async () => {
  const userId = 'user-1'
  const [error, hold] = await quotas.reserve(userId, { runs: 1 })
  if (error) throw error
  await using _ = hold
  const report = { userId, createdAt: new Date().toISOString() }
  const [commitError] = await hold.commit()
  if (commitError) throw commitError
  return report
})
```

This route uses a fixed `'user-1'` subject so it runs without Auth. In a real app with [Auth](/docs/auth/server-api#use-it-at-runtime), call `const { user } = await requireAuth(event)` from `vite-hub/auth/server` and pass `user.id`.

A refused reserve returns [`QUOTAS_EXCEEDED`](/docs/quotas/diagnostics/quotas_exceeded) with status `429` and a `Retry-After` header, which Nitro sends when thrown. `await using` releases the hold when work throws before `commit()`, and does nothing after a commit. Throwing `commitError` prevents returning a report that failed to count.

::

::tutorial-step{title="Run it and read the usage"}
## Run it and read the usage

Start the dev server:

```bash [commands/start]
pnpm dev
```

In a second terminal, call the route three times:

```bash [commands/run]
curl -i -X POST http://localhost:3000/api/reports
curl -i -X POST http://localhost:3000/api/reports
curl -i -X POST http://localhost:3000/api/reports
```

The first two requests answer `200` with the report JSON:

```http [output/ok.http]
HTTP/1.1 200
content-type: application/json;charset=UTF-8

{"userId":"user-1","createdAt":"2026-12-24T12:29:25.302Z"}
```

The third answers `429` with `retry-after` (seconds until midnight UTC) and a [`QUOTAS_EXCEEDED`](/docs/quotas/diagnostics/quotas_exceeded) payload:

```http [output/refused.http]
HTTP/1.1 429
cache-control: no-cache
content-type: application/json; charset=utf-8
retry-after: 41433

{"code":"QUOTAS_EXCEEDED","why":"The meter `runs` has used 2 of 2, so 1 more would pass the limit.","fix":"Refuse the work, or wait until 2026-12-25T00:00:00.000Z, when the meter starts again.", ...}
```

List the top subjects in the current window:

```bash [commands/list]
pnpm vitehub quotas list
```

```txt [output/list.txt]
SUBJECT  METER  WINDOW      USED
user-1   runs   2026-12-24  2
```

Read the plan and meter state for `user-1`:

```bash [commands/read]
pnpm vitehub quotas read user-1
```

```txt [output/read.txt]
Plan: free
METER  USED  LIMIT  REMAINING  RESETS AT
runs   2     2      0          2026-12-25T00:00:00.000Z
```

Open **Quotas** in the Console for the same usage list.

::

## Next steps

::card-group
:::card{title="Configure" icon="i-lucide-sliders-horizontal" to="/docs/quotas/configure"}
Commit in a batch or transaction with your writes, guard lost updates with `when`, and limit stock values.
:::

:::card{title="Server API" icon="i-lucide-code-2" to="/docs/quotas/server-api"}
Every function, option, and return value.
:::

:::card{title="Limits and errors" icon="i-lucide-circle-alert" to="/docs/quotas/limits-and-errors"}
Fixed limits, expired hold behavior, and diagnostic codes.
:::
::
