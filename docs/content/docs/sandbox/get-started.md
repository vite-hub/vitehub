---
title: Open your first Sandbox
description: Open a Sandbox in a Docker container, run a command, write and read a file, and check the Sandbox with the CLI.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

A Sandbox runs code on a separate machine, so that code cannot touch your server. In this tutorial, you open a Sandbox from a route, run Node in it, write a file, and read it back. Then you check the Sandbox with the CLI.

> [!NOTE] Before you start
> Start with the app from [Installation](/docs/getting-started/installation) and run commands from the app root. The tutorial uses the `container` driver, so you need the Docker CLI and a running Docker Engine 28 or newer. You need no account. The last step shows how to run the same code on Vercel or Cloudflare.

::tutorial-step{title="Install and choose a driver"}
## Install and choose a driver

:::copy-prompt
Add a ViteHub Sandbox to this app and a route that runs a command in it. Follow https://vitehub.dev/docs/sandbox/get-started#install-and-choose-a-driver
:::

```bash pm [commands/install]
pnpm add @vite-hub/sandbox
```

Set the driver in your ViteHub options, keeping your other app options.

:::tabs{sync="framework"}
::::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { sandbox: { driver: 'container' } },
})
```
::::

::::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ sandbox: { driver: 'container' } })],
})
```
::::
:::

The driver is the only line that depends on the host. Every `useSandbox()` call without a `driver` option uses it.

::

::tutorial-step{title="Run a command"}
## Run a command

Create `server/api/node-version.get.ts`:

```ts [server/api/node-version.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useSandbox } from 'vite-hub/sandbox'

export default defineEventHandler(async () => {
  const sandbox = useSandbox()
  try {
    const [error, result] = await sandbox.exec('node', ['--version'], { timeout: '30s' })
    if (error) throw error
    return { exitCode: result.exitCode, version: result.stdout.trim() }
  }
  finally {
    await sandbox.close()
  }
})
```

- `useSandbox()` returns a handle. It opens the Sandbox on the first call, not before.
- Each method returns `[error, data]` and does not throw. `error` means that the command did not run or did not end.
- A command that ran and failed has an `exitCode` other than `0`. That is a result, not an error.
- `close()` removes the container. Put it in `finally`.

Start the dev server and call the route:

```bash [commands/request]
pnpm dev
curl http://localhost:3000/api/node-version
```

```json [output/node-version.json]
{ "exitCode": 0, "version": "v24.0.0" }
```

Docker pulls the `node:24-bookworm` image on the first run. If the Docker CLI cannot reach a daemon, the route fails with `SANDBOX_OPEN_FAILED`, and `error.cause` names `SANDBOX_DOCKER_UNAVAILABLE`.

::

::tutorial-step{title="Write and read a file"}
## Write and read a file

A Sandbox has its own files. Add a second route that writes a file and reads it back:

```ts [server/api/notes.post.ts]
import { createError, defineEventHandler, readBody } from 'vite-hub/server'
import { useSandbox } from 'vite-hub/sandbox'

export default defineEventHandler(async (event) => {
  const body = await readBody<{ text?: string }>(event)
  if (!body?.text) throw createError({ statusCode: 400, statusMessage: 'text is required' })
  const { text } = body
  const sandbox = useSandbox()
  try {
    const [writeError] = await sandbox.files.writeFile('notes.txt', text)
    if (writeError) throw writeError
    const [error, notes] = await sandbox.files.readFile('notes.txt')
    if (error) throw error
    return { notes }
  }
  finally {
    await sandbox.close()
  }
})
```

A relative path starts at the working folder of the Sandbox. [Files](/docs/sandbox/files) shows bytes, streams, and the other methods.

::

::tutorial-step{title="Check the Sandbox"}
## Check the Sandbox

A Sandbox with an id can be reached again. Run `useSandbox('review-1')` on a driver with `capabilities.resume`, and read its state with the CLI:

```bash [commands/status]
pnpm vitehub sandbox status review-1 --driver vercel
```

The CLI prints the id, the driver, and the state, as `useSandbox(id).status()` returns them. `state` is `pending` until the Sandbox opens.

To run the same routes on another host, change the `driver` line. On the `vercel` and `cloudflare` hosts, you can drop it, because `useSandbox()` then uses the Sandbox of the host. [Hosts](/docs/sandbox/hosts) lists what each driver can do.

::

## Next steps

::card-group
:::card{title="Commands" icon="i-lucide-terminal" to="/docs/sandbox/commands"}
Run a command, stream a process, and send input.
:::

:::card{title="Files" icon="i-lucide-files" to="/docs/sandbox/files"}
Read and write text, bytes, and streams.
:::

:::card{title="Hosts" icon="i-lucide-cloud-cog" to="/docs/sandbox/hosts"}
Compare the five drivers before you switch.
:::
::
