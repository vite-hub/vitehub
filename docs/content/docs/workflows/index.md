---
title: Workflows
layout: landing
navigation.title: Overview
description: Run long tasks in steps, get a run ID at once, and check the status and result later.
navigation.order: 1
icon: i-lucide-workflow
---

::product-hero{headline="Run durable multi-step jobs and inspect runs." tagline="Put steps in `server/workflows`, get a run ID from `startWorkflow()`, and read state with `getWorkflowRun()`." hosts="Cloudflare, Vercel, Node, Docker"}
  :landing-demo{name="workflows"}
::

::code-tree
```ts [server/workflows/onboard-user/01.create-user.ts]
// Each numbered file in this folder is a step. The steps run
// in order, and each step gets the result of the step before.
// Step 1: create the user
export default async function createUser(input: {
  email: string
}) {
  // Save the user in your database here
  const id = `user:${input.email}`
  return { id, email: input.email }
}
```

```ts [server/workflows/onboard-user/02.send-welcome.ts]
// Step 2: send the welcome message
export default async function sendWelcome(user: {
  id: string
  email: string
}) {
  return { userId: user.id, welcomeSent: true }
}
```

```ts [server/api/onboard.post.ts]
import { defineEventHandler, readBody } from 'vite-hub/server'
import { startWorkflow } from 'vite-hub/workflow'

// Start a run and return its id at once
export default defineEventHandler(async (event) => {
  const body = await readBody<{ email: string }>(event)
  if (!body) return new Response('Missing body', { status: 400 })
  const [error, run] = await startWorkflow('onboard-user', body)
  if (error) throw error
  return run
})
```

```ts [server/api/runs/[id].get.ts]
import { defineEventHandler, getRouterParam } from 'vite-hub/server'
import { getWorkflowRun } from 'vite-hub/workflow'

// Read the status and result of one run
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')!
  const [error, run] = await getWorkflowRun('onboard-user', id)
  if (error) throw error
  return run
})
```
::

## Pick it when

Pick Workflows for durable steps and status checks. Pick Queue for single jobs, or Schedule for clock triggers.

::product-features
  :::product-feature-item{title="Split work into steps" icon="i-lucide-list-checks" to="/docs/workflows/get-started#define-the-workflow-steps"}
  Add numbered files in `server/workflows/<name>`. Durable hosts save each result and retry failed steps.
  :::

  :::product-feature-item{title="Start now, inspect later" icon="i-lucide-play-circle" to="/docs/workflows/server-api#inspect-a-run"}
  `startWorkflow()` returns `[error, run]` at once. `getWorkflowRun()` returns status and results.
  :::

  :::product-feature-item{title="Control retries and sleeps" icon="i-lucide-refresh-cw" to="/docs/workflows/limits-and-errors#retries-and-sleeps"}
  Durable steps retry 3 times by default. Throw `NonRetryableError` to stop. Folder runs sleep on Cloudflare and OpenWorkflow.
  :::

  :::product-feature-item{title="Cloudflare, Vercel, or OpenWorkflow" icon="i-lucide-cloud-cog" to="/docs/workflows/hosts#drivers"}
  Cloudflare and Vercel are live-tested. Node runs OpenWorkflow on Postgres, or single-server SQLite. Netlify and Deno need explicit config.
  :::
::

## Next

- [Build your first Workflow](/docs/workflows/get-started)
- [Read the Workflows server API](/docs/workflows/server-api)
- [Compare Workflows hosts](/docs/workflows/hosts)

::agent-only
Use Workflows for provider-tracked work that can outlive a request and needs durable state, retries, or steps. A run id is the handle for inspection.

Make each step idempotent and define terminal failure behavior. Keep request handlers small: start the run, return its id, and inspect the run separately.

Prove start, retry or resume, cancellation, and a terminal result. Inspect provider state instead of assuming the request process owns the run.
::
