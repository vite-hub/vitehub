---
title: Sandbox commands
description: Run a command with exec(), stream a long process with spawn(), send input, set a timeout, and stop a process.
navigation.title: Commands
navigation.order: 3
icon: i-lucide-terminal
---

`useSandbox(id?)` returns a handle with `exec()` for a command that ends, and `spawn()` for a process that runs for a while. Both return `[error, data]`.

## Run a command

`exec(command, args?, options?)` waits for the command to end and returns its output:

```ts [server/utils/test-run.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function testRun() {
  const sandbox = useSandbox('tests', { driver: 'vercel' })
  try {
    const [error, result] = await sandbox.exec('pnpm', ['test'], {
      cwd: '/vercel/sandbox',
      env: { CI: '1' },
      timeout: '5m',
    })
    if (error) throw error
    return { passed: result.exitCode === 0, output: result.stdout, errors: result.stderr }
  }
  finally {
    await sandbox.close()
  }
}
```

| Option | Description |
| --- | --- |
| `cwd` | The folder where the command runs. |
| `env` | Variables that the command gets. |
| `stdin` | Text or bytes for the input of the command. Needs `capabilities.execStdin`. |
| `timeout` | A [duration](/docs/reference/grammar), such as `'30s'`. A number is not one. |
| `signal` | An `AbortSignal` that stops the command. |

The result is `{ exitCode, stdout, stderr }`. A command that exits with `1` is a result. `error` is set when the command did not run or did not end: a timeout, an abort, or a failed driver. Its code is `SANDBOX_COMMAND_FAILED`.

## Send input

Pass `stdin` to `exec()` to give the command its input. Crabbox runs each command over SSH with a closed input, so `capabilities.execStdin` is `false` there and `exec()` returns `SANDBOX_OPERATION_UNSUPPORTED`.

```ts [server/utils/count-lines.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function countLines(text: string) {
  const sandbox = useSandbox()
  try {
    const [error, result] = await sandbox.exec('wc', ['-l'], { stdin: text })
    if (error) throw error
    return Number(result.stdout.trim())
  }
  finally {
    await sandbox.close()
  }
}
```

## Stream a process

`spawn()` starts a process and returns it at once. `stdout` and `stderr` are streams of bytes. `wait()` returns the exit code. `kill(signal?)` stops it.

```ts [server/utils/watch-build.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function watchBuild(onLine: (text: string) => void) {
  const sandbox = useSandbox('build', { driver: 'trusted-host' })
  try {
    const [error, build] = await sandbox.spawn('pnpm', ['build'], { stdin: false })
    if (error) throw error
    await build.stderr.cancel()
    const reader = build.stdout.getReader()
    const decoder = new TextDecoder()
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
      onLine(decoder.decode(chunk.value, { stream: true }))
    const { code } = await build.wait()
    return code
  }
  finally {
    await sandbox.close()
  }
}
```

Set `stdin: true` to keep the input open as `process.stdin`, a writable stream. Close it when the process has all its input. On `trusted-host` and Crabbox, the process always gets input.

On Vercel and Cloudflare, each of `stdout` and `stderr` keeps at most 1 MiB of output that you have not read. Read both streams while the process runs, or cancel the one that you do not need. A stream that fills up errors with [`SANDBOX_R0159`](/docs/sandbox/diagnostics/sandbox_r0159), and the process keeps running. The other drivers have no such cap.

### Stop a process

`kill()` takes a signal name or number. Each driver accepts a different set of signals. A signal that the driver cannot send makes `kill()` reject with [`SANDBOX_R0165`](/docs/sandbox/diagnostics/sandbox_r0165), which lists the accepted signals. Crabbox accepts only `SIGTERM`.

## Run in a terminal

`spawn(command, args, { pty: true })` runs the process in a pseudo terminal. No built-in driver supports it yet, so `capabilities.pty` is `false` and the call returns `SANDBOX_OPERATION_UNSUPPORTED` with the reason of the driver. [Hosts](/docs/sandbox/hosts#capabilities) has each reason.

## Check the state

`status()` reports the state of the handle without a call to the driver:

```ts [server/utils/watch-state.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function watchState() {
  const sandbox = useSandbox()
  try {
    const [beforeError, before] = await sandbox.status()
    if (beforeError) throw beforeError
    const [error] = await sandbox.exec('node', ['--version'], { timeout: '30s' })
    if (error) throw error
    const [afterError, after] = await sandbox.status()
    if (afterError) throw afterError
    return [before.state, after.state]
  }
  finally {
    await sandbox.close()
  }
}
```

`state` is `pending` before the first call, `running` while the session is open, and `stopped` after `close()`. The state belongs to the handle. A new handle for the same id starts as `pending`, so `status()` cannot tell whether a Sandbox that another handle opened still runs. `vitehub sandbox status <id>` builds a new handle too, so it reports `pending`.

## Add time

`extend(duration)` adds time before the Sandbox stops, for example `extend('10m')`. Only Vercel supports it. Other drivers return `SANDBOX_OPERATION_UNSUPPORTED`, because a container and `trusted-host` have no time limit, and Cloudflare sets `sleepAfter` when the Container starts.

## Change the network

`setNetworkPolicy(policy)` changes the outbound network of an open Sandbox. It takes the same values as the [`networkPolicy` option](/docs/sandbox/configure#network-policy). Only Vercel supports it, because Cloudflare destroys the Container on a new policy and the container broker reads the policy when it opens.

```ts [server/utils/lock-network.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function lockNetwork(id: string) {
  const sandbox = useSandbox(id, { driver: 'vercel' })
  try {
    const [error] = await sandbox.setNetworkPolicy({ allow: ['registry.npmjs.org'] })
    if (error?.code === 'SANDBOX_OPERATION_UNSUPPORTED') return false
    if (error) throw error
    return true
  }
  finally {
    await sandbox.close()
  }
}
```
