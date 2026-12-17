---
title: Start your first Workflow
description: Define an onboarding Workflow with two steps, start it from a route, and inspect the run with the CLI.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

In this tutorial, you build an onboarding Workflow with two steps. The first step creates a user. The second step sends a welcome message. Then you start a run from a route and read it with the CLI.

> [!NOTE] Before you start
> Start with the app from [Installation](/docs/getting-started/installation) and run commands from the app root. You need no account. On the `node` host, the dev server runs Workflows with [OpenWorkflow](/docs/workflow/hosts) and keeps each run in `.vitehub/data/openworkflow.sqlite.db`, so runs survive a restart.

::tutorial-step{title="Install"}
## Install

:::copy-prompt
Add a ViteHub Workflow to this app and a route that starts it. Follow https://vitehub.dev/docs/workflow/get-started#install
:::

```bash pm [commands/install]
pnpm add @vite-hub/workflow
```

::

::tutorial-step{title="Define the Workflow"}
## Define the Workflow

Create `server/workflows/onboard-user.ts`. The file name is the Workflow name: `onboard-user`. A file in `server/workflows` turns Workflows on, so you add no config.

```ts [server/workflows/onboard-user.ts]
import { defineWorkflow } from 'vite-hub/workflow'

export default defineWorkflow<{ email: string }>({
  async run(event, step) {
    const user = await step.do('create user', async () => {
      return { id: `user_${event.payload.email}`, email: event.payload.email }
    })

    const welcome = await step.do('send welcome', async () => {
      return { userId: user.id, sentAt: new Date() }
    })

    return { userId: user.id, welcomedAt: welcome.sentAt }
  },
})
```

- `run(event, step)` is the body of the run. `event.payload` is the input, typed as `{ email: string }`.
- `step.do(name, fn)` runs `fn` and saves its result. When the second step fails, the host retries only that step. The first step returns its saved result.
- A step result is JSON. `sentAt` comes back as an ISO string, and its type says so.

A step can run more than once, so make it safe to repeat. For example, create the user by email and do not add a new user on each attempt. [Steps](/docs/workflow/steps) has the rules.

::

::tutorial-step{title="Start the Workflow from a route"}
## Start the Workflow from a route

Create `server/api/onboard.post.ts`:

```ts [server/api/onboard.post.ts]
import * as v from 'valibot'
import { defineEventHandler, readValidatedBody } from 'vite-hub/server'
import { useWorkflow } from 'vite-hub/workflow'

export default defineEventHandler(async (event) => {
  const body = await readValidatedBody(event, v.object({ email: v.string() }))
  const [error, run] = await useWorkflow('onboard-user').start(body)
  if (error) throw error
  return { id: run.id, status: run.status }
})
```

`useWorkflow('onboard-user')` checks the name and the payload type. `start()` returns `[error, run]` and does not throw for a known failure. ViteHub writes these types to `.vitehub/workflow.d.ts`.

::

::tutorial-step{title="Run it in dev"}
## Run it in dev

Start the dev server:

```bash [commands/dev]
pnpm dev
```

From a second terminal, call the route:

```bash [commands/run]
curl -X POST http://localhost:3000/api/onboard \
  -H 'content-type: application/json' \
  -d '{"email":"ada@example.com"}'
```

The route returns the run id at once:

```json [output/run.json]
{"id":"wrun_miu8k2f1_x7c2p9qa","status":"queued"}
```

`queued` means that the host keeps the run. The worker in the dev server runs it a moment later. Store the `id` to read the run later. Do not start a new run to check it.

::

::tutorial-step{title="Inspect it with the CLI"}
## Inspect it with the CLI

With the dev server running, read the run with its id:

```bash [commands/get]
pnpm vitehub workflow runs get wrun_miu8k2f1_x7c2p9qa
```

The CLI prints the status, each step with its times, and the result. Add `--json` to get the same data as JSON, in `output`.

You can also start a run without a route:

```bash [commands/start]
pnpm vitehub workflow start onboard-user '{"email":"grace@example.com"}'
```

`pnpm vitehub workflow list onboard-user` lists the runs of the Workflow, newest first. The [server API](/docs/workflow/server-api#cli) lists every command.

::

## Next steps

::card-group
:::card{title="Steps" icon="i-lucide-list-checks" to="/docs/workflow/steps"}
Set retries and timeouts, and learn the rules for code in `run`.
:::

:::card{title="Sleep and events" icon="i-lucide-hourglass" to="/docs/workflow/sleep-and-events"}
Wait for a day, or for a reply from outside.
:::

:::card{title="Hosts" icon="i-lucide-cloud-cog" to="/docs/workflow/hosts"}
Pick a durable host for production.
:::
::
