---
title: Workflows server API
description: Start, read, list, cancel, pause, resume, and restart Workflow runs with useWorkflow(), and the matching vitehub workflow commands.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## `useWorkflow(name)`

`useWorkflow(name)` returns the client of one Workflow. In Nuxt, server code can call it without an import. ViteHub writes the names, payloads, and results of your Workflows to `.vitehub/workflow.d.ts`, so a wrong name or payload is a type error.

```ts [server/api/reports.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useWorkflow } from 'vite-hub/workflow'

export default defineEventHandler(async () => {
  const reports = useWorkflow('send-report')
  const [error, run] = await reports.start({ teamId: 'team_1' }, { id: 'report-team_1-2026-12', delay: '10 minutes' })
  if (error) return Response.json({ code: error.code, message: error.message }, { status: 400 })
  return { id: run.id, status: run.status }
})
```

Each method returns `[error, data]`. A known failure, such as an invalid payload or an operation that the host cannot run, is `error`, with a `code` from the [result codes](/docs/workflow/limits-and-errors#result-codes). A config error, such as a Workflow name that does not exist, throws.

| Method | Returns as `data` |
| --- | --- |
| `start(payload, { id?, delay? })` | The run |
| `startBatch([{ payload, id?, delay? }])` | `{ created, errors }` |
| `get(id)` | The run |
| `list({ status?, limit?, cursor? })` | `{ items, cursor }`. `cursor` is `null` on the last page. |
| `cancel(id)` | The run |
| `pause(id)` | The run |
| `resume(id)` | The run |
| `restart(id)` | The run |
| `sendEvent(id, { type, payload? })` | `{ id }` |
| `defer(payload, { id?, delay? })` | Nothing. It does not return a tuple. |
| `capabilities` | What the host can do. A property, not a method. |
| `name` | The Workflow name. |

## Start a run

`start(payload, options)` checks the payload, starts the run, and returns it at once. The status is `queued` or `running`. It does not wait for the result.

### Set the run id

Without `id`, the run gets a random id that starts with `wrun_`. Pass `id` to choose it. Every host reads the same rule: a letter, a digit, or `_` first, then letters, digits, `-`, and `_`, up to 100 characters. Another id returns `WORKFLOW_RUN_ID_INVALID`.

A second `start()` with the same id starts no new run. It returns the first run. Use an id from your data, such as `order-${orderId}`, to start a job once even when a request comes twice.

On Vercel, a custom id reserves the run for 30 days after it starts, or until the run ends when it runs longer. After that, the same id starts a new run.

### Start later

`delay` is a [duration](/docs/workflow/sleep-and-events#durations), such as `'30 minutes'`, or a `Date`. A `Date` in the past starts the run now. A delay that is not a duration returns `RUNTIME_DURATION_INVALID`. A `Date` that the host cannot hold returns `RUNTIME_DELAY_INVALID`.

### Start after the response

`defer(payload, options)` starts the run after the response, through `waitUntil`. It returns nothing and logs a failure. Call `start()` when you need the run id.

### Start many runs

`startBatch(items)` starts one run per item. An item that fails, such as for an invalid payload, goes to `errors` with its `index`, `code`, and `message`. The other items start.

```ts [server/api/reports/batch.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useWorkflow } from 'vite-hub/workflow'

export default defineEventHandler(async () => {
  const [error, batch] = await useWorkflow('send-report').startBatch([
    { payload: { teamId: 'team_1' } },
    { payload: { teamId: 'team_2' }, id: 'report-team_2' },
  ])
  if (error) throw error
  return { started: batch.created.map(run => run.id), failed: batch.errors }
})
```

Cloudflare takes at most 100 items or 1 MiB in one batch.

### See started runs on each request

With the evlog Nitro module, added through `vitehub({ observability })` or by hand, each request that starts runs gets a `workflow` field on its wide event:

```json
{ "path": "/api/reports", "status": 200, "workflow": { "started": 1, "runIds": ["report-team_1-2026-12"] } }
```

`started` counts each run id once. `runIds` lists the first 20. This includes runs that ViteHub starts during the request, such as an Agent's recovery Workflow. `defer()` starts the run after the response, so it adds nothing.

## Read a run

`get(id)` returns the run. A run id that the host does not know returns a run with the status `unknown`, not an error.

| Field | Type | Description |
| --- | --- | --- |
| `id` | `string` | The run id. |
| `name` | `string`, optional | The Workflow name. |
| `driver` | `'cloudflare'`, `'vercel'`, or `'openworkflow'` | The configured driver. |
| `status` | `WorkflowRunStatus` | See [Statuses](#statuses). |
| `payload` | JSON, optional | The payload after the schema. |
| `result` | JSON | The value that `run` returned, when `status` is `completed`. |
| `error` | `{ message, name?, code? }` | Set when `status` is `failed`. |
| `createdAt`, `startedAt`, `completedAt` | `Date`, optional | Set when the host knows them. |
| `steps` | `WorkflowRunStep[]` | Each step with `name`, `status`, `attempt`, times, and `error`, when the host reports steps. |

`result` and `payload` are JSON, so their types turn a `Date` into a `string`.

Some hosts do not keep every field: `name`, `payload`, and `createdAt` can be missing. ViteHub fills what the host gives it. Read them as optional, and use the name that you passed to `useWorkflow()` when you need the Workflow name.

### Statuses

| Status | Meaning |
| --- | --- |
| `queued` | The host keeps the run, and no worker runs it yet. |
| `running` | A worker runs it. |
| `waiting` | It sleeps or waits for an event. |
| `paused` | `pause()` stopped it at a step boundary. |
| `completed` | `run` returned. `result` is set. |
| `failed` | A step failed after its last retry, or `run` threw. `error` is set. |
| `cancelled` | `cancel()` stopped it. |
| `unknown` | The host does not know the run id. |

Some hosts do not show every status. See [Hosts](/docs/workflow/hosts#what-each-host-reports).

## List runs

`list(options)` returns a page of runs, newest first. Each run has `id`, `name`, `driver`, `status`, and the dates. Call `get(id)` for the payload, result, and steps.

```ts [server/api/reports/failed.get.ts]
import { defineEventHandler, getQuery } from 'vite-hub/server'
import { useWorkflow } from 'vite-hub/workflow'

export default defineEventHandler(async (event) => {
  const { cursor } = getQuery<{ cursor?: string }>(event)
  const [error, page] = await useWorkflow('send-report').list({ status: 'failed', limit: 50, cursor })
  if (error) throw error
  return page
})
```

- `status` keeps only the runs with that status. On Vercel and OpenWorkflow, the filter runs after the host returns a page. So a page can have fewer runs than `limit`, or none, while `cursor` is set.
- `limit` is a whole number from 1 to 100. The default is 20.
- `cursor` is the `cursor` of the previous page. The last page has `cursor: null`. Keep paging until `cursor` is null.

An invalid option returns `WORKFLOW_LIST_OPTIONS_INVALID`. Cloudflare cannot list runs, so `list()` returns `WORKFLOW_OPERATION_UNSUPPORTED` there.

## Control a run

| Method | What it does |
| --- | --- |
| `cancel(id)` | Stops the run. A run that already ended is returned as it is. |
| `pause(id)` | Stops the run at the next step boundary. |
| `resume(id)` | Continues a paused run. |
| `restart(id)` | Runs the Workflow again from the start, with the same id and payload. Saved step results are dropped. |
| `sendEvent(id, { type, payload })` | Gives an event to [`step.waitForEvent()`](/docs/workflow/sleep-and-events#wait-for-an-event). |

## Check `capabilities`

Not every host can run every method. `capabilities` tells what the host of this Workflow can do, so code can check first:

```ts [server/api/reports/[id]/pause.post.ts]
import { defineEventHandler, getRouterParam } from 'vite-hub/server'
import { useWorkflow } from 'vite-hub/workflow'

export default defineEventHandler(async (event) => {
  const reports = useWorkflow('send-report')
  if (!reports.capabilities.pause) return Response.json({ message: 'This host cannot pause runs.' }, { status: 409 })
  const [error, run] = await reports.pause(getRouterParam(event, 'id') ?? '')
  if (error) throw error
  return run
})
```

| Capability | Meaning |
| --- | --- |
| `durable` | Runs survive a restart of the process. `false` for inline runs. |
| `cancel`, `pause`, `resume`, `restart`, `sendEvent`, `startBatch`, `list` | The method works. |
| `customId` | `start({ id })` sets the run id. |
| `delay` | `start({ delay })` starts the run later. |
| `concurrency` | The host keeps the `concurrency` limit. |
| `backoffs` | The `retries.backoff` kinds that the host runs. |
| `retryMaxDelay` | The host keeps `retries.maxDelay`. |

A method that the host cannot run returns `WORKFLOW_OPERATION_UNSUPPORTED`. `error.data` has the `driver`, the `operation`, and the `reason`. [Hosts](/docs/workflow/hosts#capabilities) has the value of each capability per host.

## CLI

The `vitehub workflow` commands call the same operations on the running app. Add `--json` to get the [result document](/docs/cli/inspect#result-document).

| Command | Same as |
| --- | --- |
| `vitehub workflow start <workflow> [payload] [--id] [--delay]` | `start()` |
| `vitehub workflow start-batch <workflow> <items-json>` | `startBatch()` |
| `vitehub workflow runs get <runId> [--workflow]` | `get()` |
| `vitehub workflow list <workflow> [--status] [--limit] [--cursor]` | `list()` |
| `vitehub workflow cancel <runId> [--workflow]` | `cancel()` |
| `vitehub workflow pause <runId> [--workflow]` | `pause()` |
| `vitehub workflow resume <runId> [--workflow]` | `resume()` |
| `vitehub workflow restart <runId> [--workflow]` | `restart()` |
| `vitehub workflow send-event <runId> <type> [payload]` | `sendEvent()` |
| `vitehub workflow runs list [--workflow] [--status] [--limit]` | The runs of all Workflows |
| `vitehub workflow runs clear --yes` | Clears the inline runs that `vite dev` recorded |

`list` prints `Older runs: --cursor <cursor>` when there are more runs. OpenWorkflow finds the Workflow of a run from its id. On other hosts, add `--workflow <name>` for a run that this server did not start.
