---
title: Shell
layout: landing
navigation.title: Overview
description: Run shell commands from server code on files you choose, with limits on commands, output, and time.
navigation.order: 1
icon: i-lucide-terminal
---

::product-hero{headline="Run bounded shell commands on chosen files." tagline="Call `createShellRuntime()` with `just-bash` to run commands like `rg` in JavaScript, with no OS processes." hosts="Node, Docker, Cloudflare"}
  :landing-demo{name="shell"}
::

::code-tree
```ts [server/utils/docs-shell.ts]
import { createShellRuntime } from 'vite-hub/shell'
import {
  createJustBashDriver,
} from 'vite-hub/shell/providers/just-bash'
import {
  createReadonlyWorkspaceFs,
} from 'vite-hub/shell/workspace'
import { useWorkspace } from 'vite-hub/workspace'

// A shell that can only read the docs Workspace
export function docsShell() {
  const docs = useWorkspace('docs')
  return createShellRuntime({
    policy: { timeout: 10_000, maxOutputLength: 5_000 },
    // Bash in JavaScript: no real processes
    driver: createJustBashDriver({
      // The only commands it can run
      commands: ['ls', 'cat', 'rg'],
      fs: createReadonlyWorkspaceFs(docs.fs),
    }),
  })
}
```

```ts [server/api/search.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { docsShell } from '../utils/docs-shell'

// Find every line that mentions "auth"
export default defineEventHandler(async () => {
  const result = await docsShell().exec('rg auth .')

  // Exit code 0 means the command worked
  return {
    exitCode: result.exitCode,
    output: result.stdout,
  }
})
```

```ts [server/api/overview.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { docsShell } from '../utils/docs-shell'

// A session shares one limit across commands
export default defineEventHandler(async () => {
  const session = docsShell().createSession({
    policy: { maxShellCalls: 2 },
  })
  try {
    const files = await session.exec('ls')
    const intro = await session.exec('cat intro.md')
    return [files.stdout, intro.stdout]
  }
  finally {
    await session.dispose()
  }
})
```

```ts [server/api/check.post.ts]
import { defineEventHandler, readValidatedBody } from 'vite-hub/server'
import * as v from 'valibot'
import { analyzeShellCommand } from 'vite-hub/shell'

// Read what a command does before you run it
export default defineEventHandler(async (event) => {
  const body = await readValidatedBody(event, body => v.parse(v.object({ command: v.string() }), body))
  const facts = await analyzeShellCommand(body.command)

  // For example: { commands: ['rg'], ... }
  return {
    commands: facts.commands,
    hasPipelines: facts.hasPipelines,
  }
})
```
::

## Pick it when

Pick Shell for allowlisted Bash commands on Workspace files in JavaScript. Pick Sandbox for isolated machines or npm packages.

::product-features
  :::product-feature-item{title="Allow only chosen commands" icon="i-lucide-list-checks" to="/docs/shell/configure#drivers"}
  Set `commands` to allow only those programs. Network stays off without `networkGrants`. Blocked calls exit 126.
  :::

  :::product-feature-item{title="Mount Workspace files safely" icon="i-lucide-folder-open" to="/docs/shell/server-api#workspace-filesystem"}
  Mount a Workspace at `/workspace`, read-only or writable. `just-bash` runs in-process, not an OS isolate.
  :::

  :::product-feature-item{title="Cap calls, time, and output" icon="i-lucide-gauge" to="/docs/shell/server-api#use-shell-sessions"}
  Sessions cap calls. Commands get `timeout` and `maxOutputLength`. Pass `AbortSignal` to cancel. `just-bash` truncates after buffering.
  :::

  :::product-feature-item{title="Inspect commands before running" icon="i-lucide-search" to="/docs/shell/server-api#analyze-commands"}
  `analyzeShellCommand()` lists programs, pipes, and redirects so your policy can decide. Analysis alone enforces nothing.
  :::
::

## Next

- [Run a Shell command](/docs/shell/get-started)
- [Read the Shell server API](/docs/shell/server-api)

::agent-only
Use Shell to run bounded Unix-like commands with explicit filesystem, process, network, timeout, and policy access.

Treat command text, working directory, environment, and network access as authority. Prefer an allowlist and a small working directory. Resource bounds and cancellation are part of the run contract.

Prove a permitted command, a rejected command, timeout, cancellation, output limit, and cleanup.
::
