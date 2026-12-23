---
title: Add a quota
description: Limit a user to a number of runs a day, refuse the next run with 429, and read what is left in the CLI.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Limit each user to a number of report runs a day. You need a ViteHub app from [Installation](/docs/getting-started/installation). Run all commands from the app root.

::tutorial-step{title="Install Quotas"}
## Install Quotas

Add Quotas. The command creates `server/quotas.ts` and installs the Quotas and Database packages:

```bash [commands/add]
vitehub add quotas
```

::

::tutorial-step{title="Define meters and plans"}
## Define meters and plans

A meter is a thing that you count. A plan gives each meter a limit. `null` is no limit:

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

`plan()` gets the subject, usually a user id, and returns the name of its plan. It can read the Database. A plan without a limit for each meter is a type error.

The file turns on the default Database and adds the `vitehub_quota_usage` and `vitehub_quota_holds` tables. Generate and apply the migration:

```bash [commands/migrate]
vitehub database generate
vitehub database migrate
```

::

::tutorial-step{title="Reserve before the work"}
## Reserve before the work

Reserve the amounts before the work. Commit the hold when the work is done:

```ts [server/api/reports.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { quotas } from 'vite-hub/quotas'

export default defineEventHandler(async (event) => {
  const userId = event.context.userId
  await using hold = await reserveRun(userId)
  const report = await buildReport(userId)
  const [commitError] = await hold.commit()
  if (commitError) throw commitError
  return report
})

async function reserveRun(userId: string) {
  const [error, hold] = await quotas.reserve(userId, { runs: 1 })
  if (error) throw error
  return hold
}
```

The error of a refused reserve has status `429` and a `Retry-After` header, so Nitro answers with them. `await using` releases the hold when the work throws before the commit. A failed commit throws, so the user does not get the report without a count.

::

::tutorial-step{title="Read the usage"}
## Read the usage

Run the route three times as a free user. The third run answers `429`. List the users that used the most today:

```bash [commands/list]
vitehub quotas list
```

```txt [output/list.txt]
SUBJECT  METER  WINDOW      USED
user-1   runs   2026-12-23  2
```

Read the plan and the state of each meter of one user with `vitehub quotas read user-1`. Open **Quotas** in the Console for the same list.

::

## Next steps

::card-group
:::card{title="Configure" icon="i-lucide-sliders-horizontal" to="/docs/quotas/configure"}
Commit in your own batch, guard lost updates with `when`, and limit stock values.
:::

:::card{title="Server API" icon="i-lucide-code-2" to="/docs/quotas/server-api"}
Every function, option, and return value.
:::
::
