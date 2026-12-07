---
title: Sandbox Tasks
description: Run a package in a Sandbox from server code with useSandboxTask() and read each run's result and errors.
navigation.title: Tasks
navigation.order: 7
icon: i-lucide-package
---

A Sandbox Task is a named package that runs in its own Sandbox. Use a Task when the code is fixed and you want a typed result. Use [`useSandbox()`](/docs/sandbox/commands) when your server code owns the commands. Tasks use the same drivers as sessions, as [Hosts](/docs/sandbox/hosts) shows. [Configure](/docs/sandbox/configure#package-projects) shows how to lay out a package.

## Define a Task

:::copy-prompt
Add a Sandbox Task to this app as a package project in `server/sandbox-tasks/`, and call it from a route. Follow https://vitehub.dev/docs/sandbox/tasks#define-a-task
:::

Put a package in `server/sandbox-tasks`. The folder name is the Task name:

```ts [server/sandbox-tasks/pixels/index.ts]
type ImageSize = { width: number, height: number }

export default async function count({ width, height }: ImageSize) {
  return { pixels: width * height }
}
```

```json [server/sandbox-tasks/pixels/package.json]
{
  "name": "pixels",
  "private": true,
  "type": "module",
  "exports": "./index.ts",
  "vitehub": {
    "sandboxTask": { "timeout": "30s" }
  }
}
```

Set `sandboxTask: true` in the ViteHub options. The host picks the driver. In `vite dev`, each run starts a Docker container and needs no account.

## Public imports

| Import | Use |
| --- | --- |
| `useSandboxTask` from `vite-hub/sandbox/task` | Get the handle of a task by name. `run()` and `check()` return `[error, data]`. |
| `defineSandboxTask` from `vite-hub/sandbox/task` | Declare a free-form `<path>.sandbox-task.ts` task. |
| `readRequestPayload`, `readValidatedPayload` from `vite-hub/sandbox/task` | Read the JSON body of a request event with [Standard Context](/docs/runtime/context#standard-context) properties, then validate it with a Standard Schema or a function. |
| `hubSandboxTask` from `@vite-hub/sandbox/task/vite` | The plugin that `vitehub({ sandboxTask })` adds, for `vitehub()` and library authors. It adds discovery, types, package setup, and Provider Output (generated host files). |

With the `vite-hub` package, import the same runtime APIs from `vite-hub/sandbox/task`.

## Run a Sandbox Task

`useSandboxTask(name).run(payload, options?)` takes its payload and result types from the default function and returns `[error, data]`. `data` is the decoded result. Objects with `toJSON()` use the serialized shape: a `Date` becomes an ISO string, or `null` if invalid. A native `Response` is reconstructed as a `Response`. The payload is required when the registered handler requires it. Handlers with an optional payload or no parameters can be invoked without a payload. A zero-argument function accepts an `unknown` payload.

```ts [server/api/release-notes-json.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { toResponse } from 'vite-hub/runtime'
import { useSandboxTask } from 'vite-hub/sandbox/task'

export default defineEventHandler(async () => {
  const [error, notes] = await useSandboxTask('release-notes').run({ notes: 'ship it' }, {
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
| `onOutput` | `(line: { stream: 'stdout' \| 'stderr', text: string }) => unknown` | Called with each output line of the handler while it runs. See [Stream output](#stream-output). |

## Stream output

`onOutput` gets each line that the handler writes to stdout or stderr while it runs. The result and the errors do not change. Use it to show progress, for example in a Workflow step log or a Realtime channel:

```ts [server/workflows/review/02.checks.ts] fragment
import { useSandboxTask } from 'vite-hub/sandbox/task'

const [error, result] = await useSandboxTask('review').run(payload, {
  onOutput: line => console.log(`[${line.stream}] ${line.text}`),
})
```

ViteHub waits for each callback to finish before it delivers the next line from the same stream. If the callback throws or rejects, the run stops and returns that error. If the provider cannot stream, ViteHub delivers the lines after the command ends. Package install output is not streamed.

Payloads, context, and results are JSON. Nested `Blob` and `Uint8Array` values travel as files in the Sandbox, so you do not convert them to base64. Node.js `Buffer` values stay `Buffer`. Each run has limits on the size and depth of these values, see [Transfer limits](/docs/sandbox/configure#transfer-limits).

## Check the provider before a run

`useSandboxTask(name).check({ signal }?)` checks provider prerequisites without opening a Sandbox or running the task. It returns `[error, undefined]` or `[undefined, { provider, capabilities, executionAuthority }]`. `capabilities` is the same object as `useSandbox().capabilities` for that driver. Read `executionAuthority` before you rely on isolation. A successful check does not guarantee that a subsequent run can start.

| Provider | Check |
| --- | --- |
| `container`, `vite dev` | Docker must reach a daemon, else `SANDBOX_TASK_DOCKER_UNAVAILABLE`. The check also requires Docker Engine 28 or newer and checks the daemon platform for isolated egress. |
| `cloudflare` | The binding exists and its Durable Object has a Container, else `SANDBOX_TASK_R0071` or `SANDBOX_TASK_CLOUDFLARE_CONTAINER_MISSING`. With a configured `sandboxId`, a start failure on that instance in the last 30 seconds gives `SANDBOX_TASK_CLOUDFLARE_CONTAINER_START_FAILED`. Without a configured ID, only the binding and Container are checked. The probe does not start a Container. |
| `vercel` | `@vercel/sandbox` loads and static credentials are present or a Vercel OIDC token resolves from request context, a token file, or the environment. If credentials cannot be resolved, the check returns `SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING`. It does not verify Vercel API access or prompt for login. |
| `unsafeHostProcess` | Always available. |

```ts [server/api/review.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useSandboxTask } from 'vite-hub/sandbox/task'

export default defineEventHandler(async () => {
  const review = useSandboxTask('review')
  const [unavailable] = await review.check()
  if (unavailable)
    return { skipped: true, code: unavailable.code, message: unavailable.message }
  return await review.run()
})
```

Failures, including timeouts and cleanup failures, return the code of the failure as `error.code`, such as `SANDBOX_TASK_TIMEOUT` or `SANDBOX_TASK_HANDLER_ERROR`. `error.details` and `error.cause` keep the provider message and the process output for server logs. `toResponse(error)` answers with the status of the failure, such as 504 for a timeout, and leaves out the stack and process output. See [Error responses](/docs/sandbox/limits-and-errors#error-responses).
