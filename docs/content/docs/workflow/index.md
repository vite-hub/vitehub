---
title: Workflows
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Write a long job as durable steps in one function, start it from a route, and read its status later. Runs on Cloudflare, Vercel, Node, and Docker.
navigation.order: 1
icon: i-lucide-workflow
---

::product-hero{install="vitehub add workflow" headline="Write long jobs as durable steps." tagline="Define `run(event, step)` with `defineWorkflow()` and control runs with `useWorkflow()` from `vite-hub/workflow`."}
  :landing-demo{name="workflow"}
::

## How it works

::how-it-works
### [Start a run](/docs/workflow/server-api#start-a-run)

The route replies at once. The run continues without it.

```ts [server/api/onboard.post.ts] {1} fragment
const [error, run] = await useWorkflow('onboard-user').start(body)
if (error) throw error
return run
```

| When | Status | Result |
| --- | --- | --- |
| At the reply | `queued` | None yet |
| Later | `completed` | `{ "userId": "user:ada@example.com", "welcomeSent": true }` |

### [Save each step](/docs/workflow/steps#set-retries)

A saved step does not run again. Only the failed step does.

```ts [server/workflows/onboard-user.ts] {6} fragment
export default defineWorkflow<{ email: string }>({
  async run(event, step) {
    const user = await step.do('create-user', async () => {
      return { id: `user:${event.payload.email}`, email: event.payload.email }
    })
    return await step.do('send-welcome', async () => {
      return { userId: user.id, welcomeSent: true }
    })
  },
})
```

| Step | Attempt | Result |
| --- | --- | --- |
| `create-user` | 1 | Saved |
| `send-welcome` | 1 | Failed, runs again after 10 seconds |
| `send-welcome` | 2 | Saved |
::

## Use it when

| You need | Use |
| --- | --- |
| Multi-step durable jobs, long sleeps, or event waits | Workflows |
| One independent background job | [Queue](/docs/queue) |
| Work that starts on a cron schedule | [Schedule](/docs/schedule) |

## Hosts

::support-matrix{rows="workflow"}
::

[Compare Workflow hosts](/docs/workflow/hosts).

## Limits

- Run IDs cap at 100 characters; `list()` and `start-batch` cap at 100 items.
- Cloudflare: 365-day max sleep or retry wait, 10-minute default step timeout, 100 items or 1 MiB per `startBatch()`, no `list()`.
- Vercel: no `concurrency`, `pause()`, `resume()`, or `restart()`; custom IDs reserve 30 days.
- OpenWorkflow: 10 runs per worker by default, 365-day max retry wait, no `pause()` or `resume()`.

See [Limits and errors](/docs/workflow/limits-and-errors).

## Next

- [Build your first Workflow](/docs/workflow/get-started)
- [Write durable steps](/docs/workflow/steps)
- [Read the server API](/docs/workflow/server-api)

::agent-only
Import `defineWorkflow`, `useWorkflow`, and `NonRetryableError` from `vite-hub/workflow`. Enable with `vitehub add workflow` (`workflow: true` in `vitehub()`).

Place Workflow Definitions in `server/workflows/<name>.ts` using `defineWorkflow({ async run(event, step) { ... } })`. Do not use the removed `handler` option or numbered step files. Put every side effect inside `step.do()` and keep code outside `step.do()` deterministic on replay.

`useWorkflow(name)` methods return `[error, data]`, except `defer()`, which returns nothing and logs failures. Without a Workflow `schema`, `start()` accepts the payload as-is. Key codes: `WORKFLOW_PAYLOAD_INVALID`, `WORKFLOW_RUN_ID_INVALID`, `WORKFLOW_OPERATION_UNSUPPORTED`, `WORKFLOW_RUN_NOT_FOUND`, `WORKFLOW_PROVIDER_OPERATION_FAILED`. Check `useWorkflow(name).capabilities` before calling `pause`, `resume`, `restart`, or `list`.

Prove start, a retry, a sleep or event, and the final result with `vitehub workflow runs get <id>`.
::
