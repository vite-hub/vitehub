---
title: Sandbox limits and errors
description: The error codes of useSandbox(), why a driver returns SANDBOX_OPERATION_UNSUPPORTED, the limits of each driver, and checks before production.
navigation.title: Limits and errors
navigation.order: 10
icon: i-lucide-circle-alert
---

## Result codes

The methods of `useSandbox()` return these codes as `error.code` in `[error, data]`. They do not throw. The one exception is a missing driver, see [Setup errors](#setup-errors).

- `SANDBOX_OPERATION_UNSUPPORTED`: The driver cannot run the call, or an option that you set. `error.status` is 501, and `error.data` has `driver`, `operation`, and `reason`. Check [`capabilities`](/docs/sandbox/hosts#capabilities) first.
- `SANDBOX_OPERATION_FAILED`: The driver failed `extend`, `setNetworkPolicy`, `snapshot`, or another call. `error.data` has the `operation`, and `error.cause` is the error of the driver.
- `SANDBOX_OPEN_FAILED`: The driver could not open the Sandbox, for example because of missing credentials or no Docker daemon.
- `SANDBOX_COMMAND_FAILED`: A command did not run or did not end, such as a timeout or an abort. A command that ran and exited with a code other than `0` is a result.
- `SANDBOX_PROCESS_FAILED`: `spawn()` could not start the process.
- `SANDBOX_FILE_NOT_FOUND`: The path does not exist in the Sandbox. The status is 404.
- `SANDBOX_FILE_FAILED`: A file call failed in the driver.
- `SANDBOX_PORT_FAILED`: `expose()` or `fetch()` could not reach the port. On Vercel, declare the port when the Sandbox opens.
- `SANDBOX_CLOSED`: The handle was closed with `close()` or `destroy()`. Call `useSandbox(id)` again.

```ts [server/utils/run-or-skip.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function snapshotIfPossible(id: string) {
  const sandbox = useSandbox(id)
  const [error, snapshot] = await sandbox.snapshot()
  if (error?.code === 'SANDBOX_OPERATION_UNSUPPORTED') return { skipped: error.message }
  if (error) throw error
  return { snapshot: snapshot.id }
}
```

### Why a driver returns SANDBOX_OPERATION_UNSUPPORTED

Each driver declares a `capabilities` object. A flag is `false` only with a reason that names the limit of the host, not of ViteHub, for example "Cloudflare Sandbox 1.0 has no call that saves the files of a Container". A test fails when a flag is `false` without a reason, when a call with a `false` flag does not return the code, and when this docs table differs from the drivers. [Hosts](/docs/sandbox/hosts#capabilities) has every flag and reason.

### Setup errors

`useSandbox()` throws `SANDBOX_DRIVER_MISSING` when no driver is set and the host has no Sandbox. It throws at the call, because there is no handle to return an error from. Set `vitehub({ sandbox: { driver } })` or pass `driver`.

## Limits of a session

| Limit | Value | Reason |
| --- | --- | --- |
| Unread log of `spawn()` | 1 MiB per stream on Vercel and Cloudflare | The driver buffers output until you read it, and a full buffer errors the stream with `SANDBOX_R0159`. The process keeps running. |
| Stream read chunk | 384 KiB | A read runs `dd` and `base64` in the Sandbox, one chunk per call. |
| Vercel session | 5 minutes by default, 45 minutes on Hobby, 24 hours on Pro | Vercel plan limits. `extend()` adds time within the plan limit. |
| Cloudflare idle time | `sleepAfter`, 5 minutes by default, 6 hours at most | Cloudflare stops an idle Container, and it starts again with no files. |
| Cloudflare network allow list | 64 hostnames, no IP addresses | Cloudflare filters HTTPS by hostname. |
| Snapshot expiration | Set with `expiration`, such as `'7d'` | Vercel deletes the snapshot after that time. |
| Container network policy | `'deny-all'` and `{ allow }` need rootful Docker on native Linux | Docker Desktop, WSL, and rootless Docker have host routes outside the container network. |
| Crabbox signals | `SIGTERM` only | ViteHub runs the command over SSH and cannot send other signals. |

## Sandbox Task errors and limits

## Timeouts

- A timeout caps a single attempt once the provider starts, covering staging and execution (queueing, startup, and retry delays add to total `run()` time).
- Installing dependencies from `package.json` does not count against the task timeout. It has its own 5-minute limit and returns HTTP 504 `SANDBOX_TASK_PREPARATION_TIMEOUT` if it reaches that limit. Later runs of the same project can reuse installed packages with `sandboxId` or `snapshot`. See [Reuse a Sandbox and start warm](/docs/sandbox/tasks#reuse-a-sandbox-and-start-warm).
- Without `timeout`, tasks stop after 5 minutes (`300_000` ms) on Vercel and Cloudflare.
- Timed-out runs return HTTP 504 `SANDBOX_TASK_TIMEOUT` on every provider.
- On Vercel, ViteHub requests the task timeout plus 30 seconds (plus 5 extra minutes when installing packages) because the session clock starts before setup. If the plan rejects the extra install time, ViteHub trims the install buffer without shrinking the task timeout; the plan limit can still end the session early.

| Provider | Default | Maximum task timeout |
| --- | --- | --- |
| Vercel Hobby | 5 minutes | 44 minutes 30 seconds (the 45 minute plan limit minus 30 seconds) |
| Vercel Pro and Enterprise | 5 minutes | 23 hours 59 minutes 30 seconds (the 24 hour plan limit minus 30 seconds) |
| Cloudflare | 5 minutes | `2_147_483_647` milliseconds |

## Limits

- To cancel a run, pass an `AbortSignal` to `useSandboxTask(name).run()`. Cancellation stops provider work that can stop and keeps your abort reason. The task timeout still applies to each attempt on its own.
- The payload, context, and result of a run have size and depth limits. A run that exceeds one fails with `SANDBOX_TASK_TRANSFER_LIMIT` in `error.code`. To change the limits, set [`transfer`](/docs/sandbox/configure#transfer-limits) on the Definition.
- Vercel and Cloudflare create and close a new Sandbox for each run unless you set `sandboxId`. With `sandboxId`, Vercel stops the named Sandbox after the run and resumes it on the next run.
- A `sandboxId` shares one Sandbox. ViteHub deletes the run's files after each attempt, caches prepared projects by digest, and runs calls with the same ID one at a time in one isolate. Separate Worker isolates can still enter the Sandbox at the same time.
- ViteHub does not stop a shared Cloudflare Sandbox. After a success, a failure, a timeout, or an abort, the Sandbox stays until it is idle for `sleepAfter`. A timeout or an abort stops only the command of that run, so other runs in the Sandbox continue. A new run does not delete the files that other runs keep in `HOME` or `/workspace`.

## SANDBOX_R0165

The runtime cannot send the requested process signal. On Crabbox, pass `SIGTERM` to `kill()`. On Vercel, pass `SIGHUP`, `SIGINT`, `SIGQUIT`, `SIGKILL`, `SIGTERM`, `SIGCONT`, `SIGSTOP`, or a signal number. On Cloudflare, pass `SIGALRM`, `SIGHUP`, `SIGINT`, `SIGKILL`, `SIGQUIT`, `SIGTERM`, `SIGUSR1`, `SIGUSR2`, or a signal number.

## Cleanup failures

`run()` returns an error when Cloudflare cannot remove the run's files from a Sandbox that stays open, even when the handler succeeds. The files can then stay in a shared Sandbox. When ViteHub closes the Sandbox after the run, closing removes the files. A failed session cleanup also returns an error.

If execution and cleanup both fail, `error.code` and `error.details.message` are those of the first failure, and `error.cause` is an `AggregateError` with both failures and their provider details. Timeouts keep `SANDBOX_TASK_TIMEOUT` in `error.code` and status 504.

## Error responses

A failed `run()` returns the code of the failure as `error.code`, such as `SANDBOX_TASK_HANDLER_ERROR` or `SANDBOX_TASK_TIMEOUT`. `error.status` is 504 for a timeout and defaults to 500 for other failures, including an unknown task name or validation that throws inside a handler.

When the failure has a named code, such as `SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING` or `SANDBOX_TASK_VERCEL_TIMEOUT_LIMIT`, `error.fix` is the fix of that code. Other failures tell you to read `error.details` and `error.cause`.

`return toResponse(error)` sends only `code`, `why`, and `fix`, with that status. For a handler or provider failure, `why` and `error.message` give the same fixed public explanation. The original message is in `error.details.message`. Use `error.details` and `error.cause` only in server logs: they can contain source paths, command output, environment values, or user data.

## Cloudflare retries

For requests that are safe to repeat, the Cloudflare runtime retries errors marked `retryable` and temporary failures without that flag. Temporary failures include cold starts, lost connections, and Durable Object resets. This applies to session cleanup, file reads, full file writes, file deletes, file listing, and recursive directory creation. The runtime does not retry if the error has `overloaded` or `retryable: false`, even during startup.

Once a request can reach the Container, the runtime does not retry `session.exec()`, process starts, file moves, or port exposure. If the response is lost, the operation may already have run. The runtime can retry a cold-start failure before the Container receives the request. The error keeps the Cloudflare flag in `error.retryable` and the original error in `error.cause`. Retry manually only if it is safe to repeat the operation.

On Cloudflare, `run()` can restart in a new Sandbox only before any package install, project setup, or handler command can reach the Container. The transport can retry an individual command on a cold start without repeating earlier commands. Handler errors never restart the Task.

## Production checks

A task name and payload select work. They do not limit permissions. Code in the Sandbox can use the filesystem, environment, network, credentials, and child processes that the provider gives it. Inspect that access before execution when your policy needs it:

```ts [server/sandbox-authority.ts]
import { useSandboxTask } from 'vite-hub/sandbox/task'

const [error, checked] = await useSandboxTask('release-notes').check()
console.log(error ?? checked.executionAuthority)
```

Set `networkPolicy` to `'deny-all'` or to an allowlist of hostnames to limit outbound traffic on Vercel and Cloudflare. See [Network policy](/docs/sandbox/hosts#network-policy). Keep secrets in the server environment or provider config. A container alone does not make untrusted code safe to run.

Run `vitehub inspect definitions` to list Sandbox Tasks without starting a server.
