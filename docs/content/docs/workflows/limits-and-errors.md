---
title: Workflows limits and errors
description: Read the error codes of Workflow results, builds, and hosts, check the limits per host, and migrate from the 0.9 API.
navigation.title: Limits and errors
navigation.order: 6
icon: i-lucide-circle-alert
---

## Result codes

The methods of `useWorkflow()` return these codes as `error.code` in `[error, data]`. They do not throw.

- `WORKFLOW_PAYLOAD_INVALID`: The `schema` rejected the payload. `error.data.issues` lists each `path` and `message`.
- `WORKFLOW_RUN_ID_INVALID`: The run id breaks the [id rule](/docs/workflows/server-api#set-the-run-id).
- `RUNTIME_DURATION_INVALID`: A duration option is not a [duration](/docs/workflows/sleep-and-events#durations). A number is not one.
- `RUNTIME_DELAY_INVALID`: The `delay` of `start()` is a `Date` that the host cannot hold.
- `WORKFLOW_LIST_OPTIONS_INVALID`: `list()` got a `limit` outside 1 to 100, an unknown `status`, or a bad `cursor`.
- `WORKFLOW_OPERATION_UNSUPPORTED`: The host cannot run the method, set the run id, or start later. `error.data` has `driver`, `operation`, and `reason`. Check [`capabilities`](/docs/workflows/server-api#check-capabilities) first.
- `WORKFLOW_EVENT_NOT_WAITING`: `sendEvent()` went to a run that already ended.
- `WORKFLOW_RUN_NOT_FOUND`: The host has no run with that id.
- `WORKFLOW_PROVIDER_OPERATION_FAILED`: The host failed the call. See [Host failures](#host-failures).

```ts [server/api/imports.post.ts]
import { defineEventHandler, readBody } from 'vite-hub/server'
import { useWorkflow } from 'vite-hub/workflow'

export default defineEventHandler(async (event) => {
  const body = await readBody<{ url: string }>(event)
  if (!body) return Response.json({ message: 'Send a JSON body.' }, { status: 400 })
  const [error, run] = await useWorkflow('import-csv').start(body)
  if (error?.code === 'WORKFLOW_PAYLOAD_INVALID') return Response.json(error.data, { status: 400 })
  if (error) throw error
  return { id: run.id }
})
```

### Host failures

`WORKFLOW_PROVIDER_OPERATION_FAILED` means that the host failed the call. `error.cause` is the error of the host. `error.data` has:

| Field | Value |
| --- | --- |
| `driver` | The driver that failed the call, for example `cloudflare`. |
| `operation` | The call, for example `create`. |
| `status` | The HTTP status of the host, when it sent one. |
| `reason` | The error name and the first line of its message, at most 200 characters, without URLs, file paths, or credentials. |
| `acknowledgement` | `rejected`: the host refused the call, so nothing started. `unknown`: the call may have reached the host. |

When a start is `unknown` and you set the run `id`, read it with `get(id)`. Retry with the same id: a second `start()` with that id does not start a second run.

## Run errors

A run that fails has `error: { message, name?, code? }` in `get()`. It is safe to send as JSON.

- `WORKFLOW_STEP_TIMEOUT`: An attempt ran longer than the step `timeout`. The step retries.
- `WORKFLOW_SLEEP_DURATION_INVALID`: `step.sleep()`, `step.sleepUntil()`, or a `waitForEvent()` timeout got an invalid value.
- `WORKFLOW_STEP_INVALID`: `step.do()` has no name or no function.
- `WORKFLOW_STEP_OPTIONS_INVALID`: The options of `step.do()` have an unknown key or a `timeout` of 0.
- `RUNTIME_RETRIES_INVALID`: `retries` has an unknown key, a `limit` that is not a whole number of 0 or more, or an unknown `backoff`.

A `NonRetryableError` fails the run at once. Any other error retries the step until `retries.limit`.

## Build and config errors

These throw at build time or when the server starts. They do not return in a tuple.

- `WORKFLOW_VERCEL_RUN_UNSUPPORTED`: The file breaks a [rule for code in `run`](/docs/workflows/steps#rules-for-code-in-run). The build checks it for every host.
- `WORKFLOW_C0015`: `defineWorkflow()` got a removed option, such as `handler`, or the `(name, handler)` form.
- `WORKFLOW_STEP_FILES_REMOVED`: A Workflow folder still has numbered step files.
- `WORKFLOW_DEFINITION_DUPLICATE`: A plugin in `vitehub.workflows` adds a Workflow with a name that a file or another plugin already uses.
- `WORKFLOW_CONTRIBUTION_INVALID`: A `vitehub.workflows` entry is invalid, or its module is not a file.
- `WORKFLOW_CONCURRENCY_INVALID`: `concurrency` is not a whole number of 1 or more.
- `WORKFLOW_CONCURRENCY_VERCEL_UNSUPPORTED`: A Workflow sets `concurrency` on Vercel.
- `WORKFLOW_RENAMED_PROVIDER_KEY`: The config sets the old key instead of `driver`.
- `WORKFLOW_C0020`: The host has no default driver. Set `driver`.
- `WORKFLOW_R0006`: A Vercel build is missing `workflow` or `@workflow/builders`.
- `WORKFLOW_R0036`: A deployed Cloudflare Worker has no binding for the Workflow.
- `WORKFLOW_CONCURRENCY_BINDING_MISSING`: A Cloudflare Worker has no `VITEHUB_WORKFLOW_CONCURRENCY` binding.
- `WORKFLOW_DEFINITION_NOT_FOUND`: `useWorkflow()` got a name without a Workflow file.
- `WORKFLOW_DISABLED`: The config sets `workflow: false`.
- `WORKFLOW_OPENWORKFLOW_DATABASE_URL_IGNORED`: `DATABASE_URL` holds a Postgres URL that OpenWorkflow does not read.
- `WORKFLOW_OPENWORKFLOW_DATABASE_URL_MISSING`: The Postgres Default Database has no connection URL outside a request.
- `WORKFLOW_OPENWORKFLOW_SETUP_CONNECTION_UNAVAILABLE`: The database gave no second connection to set up the tables. The server tries again.
- `WORKFLOW_OPENWORKFLOW_SETUP_LOCK_TIMEOUT`: Another server held the setup lock too long. The server tries again.
- `WORKFLOW_AGENT_NOT_DISCOVERED`: An Agent turn needs an Agent in `server/agents/`.

The [diagnostics](/docs/workflows/diagnostics) have the cause and the fix of each code.

## Limits

| Limit | Cloudflare | Vercel | OpenWorkflow | Inline |
| --- | --- | --- | --- | --- |
| Longest sleep or event wait | 365 days | Workflow DevKit limit | No ViteHub limit | Until the process stops |
| Longest retry wait | 365 days | Workflow DevKit limit | 365 days | Until the process stops |
| Step attempt without `timeout` | 10 minutes | Function limit | No limit | No limit |
| `startBatch()` items | 100, or 1 MiB | No ViteHub limit | No ViteHub limit | No ViteHub limit |
| Runs at once | `concurrency` | No `concurrency` | `concurrency`, and 10 per worker | `concurrency` |

On every host, a run id has at most 100 characters, and `list()` returns at most 100 runs per page. `vitehub workflow start-batch` takes at most 100 items.

## Migrate from 0.9

The 0.9 API had numbered step files, a `handler`, and one function per operation. Each change below shows the 0.9 code and the code that replaces it.

### Numbered step files and `handler`

A folder of numbered files becomes one file with `run`. Each file becomes a `step.do()`. The build fails with `WORKFLOW_STEP_FILES_REMOVED` while numbered files stay.

```diff [server/workflows/onboard-user.ts]
-// server/workflows/onboard-user/index.ts
-export default defineWorkflow<{ email: string }>({
-  handler: async ({ payload, steps }) => {
-    const user = await steps.createUser(payload)
-    return await steps.sendWelcome(user)
-  },
-})
+export default defineWorkflow<{ email: string }>({
+  async run(event, step) {
+    const user = await step.do('create user', async () => createUser(event.payload))
+    return await step.do('send welcome', async () => sendWelcome(user))
+  },
+})
```

### Step file `retries` and `timeout`

```diff [server/workflows/sync-repo.ts]
-// server/workflows/sync-repo/01.fetch-issues.ts
-export const retries = { limit: 5, delay: '30 seconds' }
-export const timeout = '2 minutes'
-export default async function fetchIssues(input, { signal }) { ... }
+const issues = await step.do('fetch issues', { retries: { limit: 5, delay: '30 seconds' }, timeout: '2 minutes' }, async ({ signal }) => {
+  return await fetchIssues(event.payload.repo, signal)
+})
```

### `context.sleep`

A single file can now sleep. `WORKFLOW_ROOT_STEP_SLEEP` is gone.

```diff [server/workflows/onboard-user.ts]
-handler: async ({ sleep, steps }) => {
-  await sleep('1 day')
+async run(event, step) {
+  await step.sleep('wait a day', '1 day')
```

### `createSignal` and `resumeWorkflow`

A signal token becomes an event that you send to the run id. `resumeWorkflow(token, value)` becomes `sendEvent(id, { type, payload })`. An early event is now kept on every host, so `WORKFLOW_SIGNAL_NOT_WAITING` is gone. `resume(id)` now continues a paused run.

```diff [server/workflows/summary.ts]
-handler: async ({ createSignal, payload, steps }) => {
-  const transcript = createSignal<{ text: string }>()
-  await steps.requestTranscript({ callId: payload.callId, token: transcript.token })
-  const { text } = await transcript.wait()
+async run(event, step) {
+  await step.do('request transcript', async () => requestTranscript({ callId: event.payload.callId, runId: event.id }))
+  const transcript = await step.waitForEvent<{ text: string }>('wait for transcript', { type: 'transcript' })
```

```diff [server/api/webhooks/transcript.post.ts]
-const [error] = await resumeWorkflow(body.token, { text: body.text })
+const [error] = await useWorkflow('summary').sendEvent(body.runId, { type: 'transcript', payload: { text: body.text } })
```

### `native`

The Vercel build now compiles `run` and each `step.do()` into Workflow DevKit functions. Delete the `native` entry and its `'use workflow'` and `'use step'` functions.

```diff [server/workflows/onboard-user.ts]
 export default defineWorkflow<OnboardPayload>({
-  handler: async ({ payload }) => { ... },
-  native: durableOnboard,
+  async run(event, step) { ... },
 })
```

### `rootStep` and `defineWorkflow(name, handler)`

`rootStep` is gone: `run` is never one big step. The file path is the name, so `defineWorkflow()` takes one object.

```diff [server/workflows/send-report.ts]
-export default defineWorkflow('send-report', async ({ payload }) => build(payload), { rootStep: true })
+export default defineWorkflow({
+  async run(event, step) {
+    return await step.do('build', async () => build(event.payload))
+  },
+})
```

### `startWorkflow`, `getWorkflowRun`, and `cancelWorkflow`

```diff [server/api/onboard.post.ts]
-import { startWorkflow, getWorkflowRun, cancelWorkflow } from 'vite-hub/workflow'
-const [error, run] = await startWorkflow('onboard-user', payload, { id })
-const [readError, current] = await getWorkflowRun('onboard-user', run.id)
-const [cancelError] = await cancelWorkflow('onboard-user', run.id)
+import { useWorkflow } from 'vite-hub/workflow'
+const onboarding = useWorkflow('onboard-user')
+const [error, run] = await onboarding.start(payload, { id })
+const [readError, current] = await onboarding.get(run.id)
+const [cancelError] = await onboarding.cancel(run.id)
```

`WORKFLOW_CLOUDFLARE_RUN_ID_INVALID` is now `WORKFLOW_RUN_ID_INVALID`, with the same id rule on every host.

### `deferWorkflow`

```diff [server/api/signup.post.ts]
-deferWorkflow('onboard-user', payload)
+useWorkflow('onboard-user').defer(payload)
```

### `createWorkflow`

A Workflow made in code with `createWorkflow()` ran inline and was not durable. Move its handler to a file in `server/workflows/`, then call `useWorkflow()`.

```diff [server/api/onboard.post.ts]
-const onboarding = createWorkflow('onboard-user', async ({ payload }) => onboard(payload))
-const [error, run] = await onboarding.start(payload)
+const [error, run] = await useWorkflow('onboard-user').start(payload)
```

### `run.provider` and `workflow.provider`

The run field and the config key are now `driver`. The old config key fails with `WORKFLOW_RENAMED_PROVIDER_KEY`.

```diff [server/api/runs/[id].get.ts]
-return { status: run.status, provider: run.provider }
+return { status: run.status, driver: run.driver }
```

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```diff [nuxt.config.ts]
-vitehub: { workflow: { provider: 'openworkflow' } },
+vitehub: { workflow: { driver: 'openworkflow' } },
```
:::

:::tabs-item{label="Vite"}
```diff [vite.config.ts]
-vitehub({ workflow: { provider: 'openworkflow' } })
+vitehub({ workflow: { driver: 'openworkflow' } })
```
:::
::

### Month and year durations

Durations have no month or year unit now, because their length changes. Use a `Date`.

```diff [server/workflows/renewal.ts]
-await sleep('1 month')
+const renewsAt = await step.do('next month', () => {
+  const date = new Date()
+  date.setMonth(date.getMonth() + 1)
+  return date.toISOString()
+})
+await step.sleepUntil('wait until renewal', new Date(renewsAt))
```

```diff [server/api/renewals.post.ts]
-await startWorkflow('renewal', payload, { delay: '1 year' })
+await useWorkflow('renewal').start(payload, { delay: new Date('2027-12-06T09:00:00Z') })
```

### Number durations

A duration is a string now. A number fails with `RUNTIME_DURATION_INVALID`, and the fix shows the string form.

```diff [server/workflows/report.ts]
-await step.sleep('wait', 1500)
-await step.do('send', { timeout: 30000, retries: { delay: 5000 } }, send)
+await step.sleep('wait', '1500ms')
+await step.do('send', { timeout: '30s', retries: { delay: '5s' } }, send)
```

The `delay` of `start()` follows the same rule. `WORKFLOW_START_DELAY_INVALID` is gone. `start()` returns `RUNTIME_DURATION_INVALID` for a value that is not a duration, and `RUNTIME_DELAY_INVALID` for a `Date` that the host cannot hold.

### `list()` pages and error data

`list()` returns `{ items, cursor }`. The last page has `cursor: null`.

```diff [server/api/runs.get.ts]
-const [error, { runs, cursor }] = await useWorkflow('report').list()
+const [error, { items, cursor }] = await useWorkflow('report').list()
```

`error.data.provider` of `WORKFLOW_PROVIDER_OPERATION_FAILED` is now `error.data.driver`. `WORKFLOW_RUN_ID_UNSUPPORTED` is now `WORKFLOW_OPERATION_UNSUPPORTED` with `error.data.operation` set to `customId`.
