---
title: Sandbox server API
description: Run Sandbox Tasks from server code with runSandboxTask() and read each run's result and errors.
navigation.title: Server API
navigation.order: 5
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `runSandboxTask` from `vite-hub/sandbox/task` | Run a task by name. Returns `[error, data]`. |
| `checkSandboxTask` from `vite-hub/sandbox/task` | Check that the host can run a task, without running it. Returns `[error, { provider }]`. |
| `defineSandboxTask` from `vite-hub/sandbox/task` | Declare a free-form `<path>.sandbox-task.ts` task. |
| `resolveSandboxTaskRunner` from `vite-hub/sandbox/task` | Get a runner and read its `executionAuthority` before execution. |
| `readRequestPayload`, `readValidatedPayload` from `vite-hub/sandbox/task` | Read the JSON body of a request event with [Standard Context](/docs/runtime/context#standard-context) properties, then validate it with a Standard Schema or a function. |
| `hubSandboxTask` from `@vite-hub/sandbox/task/vite` | Add discovery, types, package setup, and Provider Output (generated host files). |

With the `vite-hub` package, import the same runtime APIs from `vite-hub/sandbox/task`.

## Run a Sandbox Task

`runSandboxTask(name, payload, options?)` takes its payload and result types from the default function and returns `[error, data]`. `data` is the decoded result. Objects with `toJSON()` use the serialized shape: a `Date` becomes an ISO string, or `null` if invalid. A native `Response` is reconstructed as a `Response`. The payload is required when the registered handler requires it. Handlers with an optional payload or no parameters can be invoked without a payload. A zero-argument function accepts an `unknown` payload.

```ts [server/api/release-notes-json.post.ts]
import { defineEventHandler } from 'h3'
import { toResponse } from 'vite-hub/runtime'
import { runSandboxTask } from 'vite-hub/sandbox/task'

export default defineEventHandler(async () => {
  const [error, notes] = await runSandboxTask('release-notes', { notes: 'ship it' }, {
    context: { requestId: 'release-notes-42' },
  })
  if (error)
    return toResponse(error)
  return notes
})
```

| Option | Type | Description |
| --- | --- | --- |
| `context` | `Record<string, unknown>` | Second argument of the entry point. Defaults to `{}` when omitted. |
| `signal` | `AbortSignal` | Cancel the run. Keeps your abort reason and stops provider work that can stop. |
| `sandboxId` | `string` | Cloudflare only. Reuse a named Sandbox instead of a new one per run. |

Payloads, context, and results are JSON. Nested `Blob` and `Uint8Array` values travel as files in the Sandbox, so you do not convert them to base64. Node.js `Buffer` values stay `Buffer`. Each run has limits on the size and depth of these values, see [Transfer limits](/docs/sandbox/configure#transfer-limits).

## Check the provider before a run

`checkSandboxTask(name, { signal }?)` checks that this host can run the task, and runs no task. It returns `[undefined, { provider }]`, or `[error, undefined]` with the code that a run would get in `error.code`, and the fix in `error.cause`. The check is cheap:

| Provider | Check |
| --- | --- |
| `container`, `vite dev` | `docker version` reaches a daemon, else `SANDBOX_TASK_DOCKER_UNAVAILABLE`. |
| `cloudflare` | The binding exists and its Durable Object has a Container, else `SANDBOX_TASK_R0071` or `SANDBOX_TASK_CLOUDFLARE_CONTAINER_MISSING`. A Container that failed to start in the last 30 seconds gives `SANDBOX_TASK_CLOUDFLARE_CONTAINER_START_FAILED`. The Container does not start. |
| `vercel` | `@vercel/sandbox` loads, and credentials or the deployment OIDC token are set, else `SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING`. |
| `unsafeHostProcess` | Always available. |

```ts [server/api/review.post.ts]
import { defineEventHandler } from 'h3'
import { checkSandboxTask, runSandboxTask } from 'vite-hub/sandbox/task'

export default defineEventHandler(async () => {
  const [unavailable] = await checkSandboxTask('review')
  if (unavailable)
    return { skipped: true, code: unavailable.code, message: unavailable.message }
  return await runSandboxTask('review')
})
```

The runner from `resolveSandboxTaskRunner(name)` has the same check as `runner.check()`, and `runner.provider` names the provider.

Failures, including timeouts and cleanup failures, return [`SANDBOX_TASK_RUN_FAILED`](/docs/sandbox/diagnostics/sandbox_task_run_failed). `error.data.code` names the failure, such as `SANDBOX_TASK_TIMEOUT`, and `error.cause` has its message and details. `toResponse(error)` answers with the status of the failure, such as 504 for a timeout, and leaves out the stack and process output. See [Error responses](/docs/sandbox/limits-and-errors#error-responses).
