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

Set `sandbox: { tasks: true }` in the ViteHub options. The host picks the driver. In `vite dev`, each run starts a Docker container and needs no account.

## Public imports

| Import | Use |
| --- | --- |
| `useSandboxTask` from `vite-hub/sandbox/task` | Get the handle of a task by name. `run()`, `check()`, and `snapshot()` return `[error, data]`. |
| `defineSandboxTask` from `vite-hub/sandbox/task` | Declare a free-form `<path>.sandbox-task.ts` task. |
| `hubSandboxTask` from `@vite-hub/sandbox/task/vite` | The plugin that `vitehub({ sandbox: { tasks } })` adds, for `vitehub()` and library authors. It adds discovery, types, package setup, and Provider Output (generated host files). |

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
| `sandboxId` | `string` | Run in the Sandbox with this id and keep it after the run, so the next run with the id finds its files and installed packages. Needs `capabilities.reuse`. |
| `snapshot` | `string` | Start from the id that `snapshot()` returned, so the package install does not run again. Needs `capabilities.warmStart`. |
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

## Reuse a Sandbox and start warm

A task with a `package.json` installs its packages in each new Sandbox. Two run options skip that install:

- `sandboxId` reaches the same Sandbox on each run with that id. On Vercel it is a named persistent Sandbox, and on Cloudflare it is the Durable Object with that name. The Sandbox keeps the files that runs write in `HOME`, and the installed packages of the task.
- `snapshot` starts a new Sandbox from a snapshot that `snapshot()` made. `snapshot()` opens a Sandbox, installs the packages of the task, and saves it. `expiration`, such as `'7d'`, deletes the snapshot after that time.

Use either `sandboxId` or `snapshot`, not both. Drivers that support both options return `SANDBOX_TASK_RUN_OPTIONS_VALIDATION` with status 400 if you combine them.

```ts [server/api/review-warm.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { toResponse } from 'vite-hub/runtime'
import { useSandboxTask } from 'vite-hub/sandbox/task'

export default defineEventHandler(async () => {
  const review = useSandboxTask('review')
  const [saveError, snapshot] = await review.snapshot({ expiration: '7d' })
  if (saveError)
    return toResponse(saveError)
  const [error, result] = await review.run({ pr: 42 }, { snapshot: snapshot.id })
  return error ? toResponse(error) : result
})
```

| Capability | Vercel | Cloudflare | Container | Host process |
| --- | --- | --- | --- | --- |
| `reuse` | Yes | Yes | No. Each run starts a new container and removes it. | No. Each run uses a new temporary folder. |
| `warmStart` | Yes | No. Cloudflare Sandbox 1.0 has no call that saves the files of a Container. | No. The container driver does not save the container as an image. | No. ViteHub has no copy of the files of a host process. |

When a driver cannot do it, `run()` and `snapshot()` return `SANDBOX_OPERATION_UNSUPPORTED` with status 501, and `error.data.operation` is `reuse` or `warmStart`.

## Check the provider before a run

`useSandboxTask(name).check({ signal }?)` checks provider prerequisites without opening a Sandbox or running the task. It returns `[error, undefined]` or `[undefined, { driver, capabilities, executionAuthority }]`. `capabilities` has the flags of `useSandbox().capabilities` for that driver, and `reuse` and `warmStart`. `useSandboxTask(name).capabilities` returns the same flags without a call, and never throws. When the driver is not known, every flag is `false` with a reason. `vitehub inspect capabilities` lists them too. Read `executionAuthority` before you rely on isolation. A successful check does not guarantee that a subsequent run can start.

| Provider | Check |
| --- | --- |
| `container`, `vite dev` | Docker must reach a daemon, else `SANDBOX_TASK_DOCKER_UNAVAILABLE`. The check also requires Docker Engine 28 or newer and checks the daemon platform for isolated egress. |
| `cloudflare` | The binding exists and its Durable Object has a Container, else `SANDBOX_TASK_R0071` or `SANDBOX_TASK_CLOUDFLARE_CONTAINER_MISSING`. With a configured `sandboxId`, a start failure on that instance in the last 30 seconds gives `SANDBOX_TASK_CLOUDFLARE_CONTAINER_START_FAILED`. Without a configured ID, only the binding and Container are checked. The probe does not start a Container. |
| `vercel` | `@vercel/sandbox` loads and static credentials are present or a Vercel OIDC token resolves from request context, a token file, or the environment. If credentials cannot be resolved, the check returns `SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING`. It does not verify Vercel API access or prompt for login. |
| `unsafeHostProcess` | Always available. |

```ts [server/api/review.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { toResponse } from 'vite-hub/runtime'
import { useSandboxTask } from 'vite-hub/sandbox/task'

export default defineEventHandler(async () => {
  const review = useSandboxTask('review')
  const [unavailable] = await review.check()
  if (unavailable)
    return { skipped: true, code: unavailable.code, message: unavailable.message }
  const [error, result] = await review.run()
  return error ? toResponse(error) : result
})
```

Failures, including timeouts and cleanup failures, return the code of the failure as `error.code`, such as `SANDBOX_TASK_TIMEOUT` or `SANDBOX_TASK_HANDLER_ERROR`. `error.details` and `error.cause` keep the provider message and the process output for server logs. `toResponse(error)` answers with the status of the failure, such as 504 for a timeout, and leaves out the stack and process output. See [Error responses](/docs/sandbox/limits-and-errors#error-responses).
