---
title: Workflows
layout: landing
navigation.title: Overview
description: Write a long job as durable steps in one function, start it from a route, and read its status later. Runs on Cloudflare, Vercel, Node, and Docker.
navigation.order: 1
icon: i-lucide-workflow
---

::product-hero{headline="Write long jobs as durable steps." tagline="Define `run(event, step)` in `server/workflows`, start it with `useWorkflow()`, and read the run later." hosts="Cloudflare, Vercel, Node, Docker"}
  :landing-demo{name="workflows"}
::

A Workflow is a function that the host runs in steps. The host saves the result of each `step.do()`. After a crash, a deploy, or a long sleep, the run continues from the last saved step.

::code-tree
```ts [server/workflows/onboard-user.ts]
import * as v from 'valibot'
import { defineWorkflow } from 'vite-hub/workflow'

export default defineWorkflow({
  schema: v.object({ email: v.pipe(v.string(), v.email()) }),
  async run(event, step) {
    const user = await step.do('create-user', async () => {
      return { id: `user_${event.payload.email}`, email: event.payload.email }
    })

    await step.sleep('wait-a-minute', '1 minute')

    return await step.do('send-welcome', async () => {
      return { userId: user.id, welcomeSent: true }
    })
  },
})
```

```ts [server/api/onboard.post.ts]
import * as v from 'valibot'
import { defineEventHandler, readValidatedBody } from 'vite-hub/server'
import { useWorkflow } from 'vite-hub/workflow'

export default defineEventHandler(async (event) => {
  const body = await readValidatedBody(event, v.object({ email: v.string() }))
  const [error, run] = await useWorkflow('onboard-user').start(body)
  if (error) throw error
  return run
})
```

```ts [server/api/onboard/[id].get.ts]
import { defineEventHandler, getRouterParam } from 'vite-hub/server'
import { useWorkflow } from 'vite-hub/workflow'

export default defineEventHandler(async (event) => {
  const [error, run] = await useWorkflow('onboard-user').get(getRouterParam(event, 'id') ?? '')
  if (error) throw error
  return { status: run.status, result: run.result }
})
```

:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    // Runs on Cloudflare Workflows. Node runs OpenWorkflow.
    host: 'cloudflare',
  },
})
```
:::
:::framework{name="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      // Runs on Cloudflare Workflows. Node runs OpenWorkflow.
      host: 'cloudflare',
    }),
  ],
})
```
:::
::

## Pick it when

Pick Workflows for a job with several steps, waits of hours or days, or a reply from outside. Pick [Queue](/docs/queue) for one independent job, and [Schedule](/docs/schedule) to start work at a time.

::product-features
  :::product-feature-item{title="Steps in one function" icon="i-lucide-list-checks" to="/docs/workflows/steps"}
  `step.do()` saves each result. A failed step retries with its own limit, delay, and timeout.
  :::

  :::product-feature-item{title="Sleep and wait for events" icon="i-lucide-hourglass" to="/docs/workflows/sleep-and-events"}
  Sleep for days, or wait for `sendEvent()`. A wait that times out returns `null`.
  :::

  :::product-feature-item{title="Typed client, no throws" icon="i-lucide-code-2" to="/docs/workflows/server-api"}
  `useWorkflow(name)` checks the name and payload. Each method returns `[error, data]`.
  :::

  :::product-feature-item{title="One API on every host" icon="i-lucide-cloud-cog" to="/docs/workflows/hosts"}
  Cloudflare, Vercel, and OpenWorkflow pass the same conformance tests. `capabilities` tells what each host supports.
  :::
::

## Next

- [Build your first Workflow](/docs/workflows/get-started)
- [Write steps](/docs/workflows/steps)
- [Compare Workflow hosts](/docs/workflows/hosts)

::agent-only
Use a Workflow when work outlives a request and needs saved steps, waits, or a reply from outside. The run id is the handle: return it, store it, and read the run with `useWorkflow(name).get(id)`.

Put each side effect in `step.do()` and make it safe to run twice. Code outside `step.do()` runs again on replay, so it must give the same result each time.

Read `useWorkflow(name).capabilities` before you call `pause`, `resume`, `restart`, or `list`. A method that the host cannot run returns `WORKFLOW_OPERATION_UNSUPPORTED`.

Prove start, a retry, a sleep or event, and the final result with `vitehub workflow runs get <id>`.
::
