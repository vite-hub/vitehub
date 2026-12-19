---
title: Operations
description: Define one action of your app with defineOperation(), and run it as a Console action, a vitehub CLI command, an Agent tool, and an MCP tool.
navigation.order: 31
navigation.group: Agents and tools
icon: i-lucide-square-function
---

An **operation** is one named action of your app, such as `content.publish` or `invocations.list`. Define it once with `defineOperation()`, and every surface calls that same definition:

| Surface | How it calls the operation |
| --- | --- |
| Console | Sends the input to `POST /_vitehub/rpc/<operation>`. See [Call format](#call-format). |
| CLI | `vitehub <namespace> <command>` sends the same request. |
| Agent | The `operations()` capability turns the operation into a tool. |
| MCP | `read_operation`, `run_operation`, or `run_destructive_operation` of the [ViteHub MCP](/docs/console/mcp#project-tools) sends the same request, signed by the Console. |

## Define an operation

Create a file in `server/operations/<section>/` and export the operation as its default. The folder is the section and the file name is the verb, so ViteHub names this operation `reports.list`:

```ts [server/operations/reports/list.ts]
import * as v from 'valibot'
import { defineOperation } from 'vite-hub/operations'
import { listReports } from '../../lib/reports'

export default defineOperation({
  description: 'List the reports of a team, newest first.',
  kind: 'read',
  input: v.object({
    team: v.string(),
    limit: v.optional(v.pipe(v.number(), v.integer())),
  }),
  cli: { positional: ['team'] },
  mcp: { catalog: true },
  run: async ({ team, limit }, ctx) => {
    return await listReports(team, { limit: limit ?? 20, viewer: ctx.app.user?.id })
  },
})
```

```ts [server/lib/reports.ts]
export async function listReports(team: string, options: { limit: number, viewer?: string }) {
  const reports = [{ team, title: 'Weekly sales', viewer: options.viewer ?? null }]
  return reports.slice(0, options.limit)
}
```

- ViteHub reads each file in `server/operations/` and in one level of subfolders. It does not scan `server/operations/lib/`. In other subfolders, a file with no operation in its default export is skipped.
- `server/operations/<section>/<verb>.ts` gives `name: '<section>.<verb>'` and `section: '<section>'`. Use lower case words, with `-` when you need one, such as `list-all.ts`.
- An explicit `name` or `section` always wins, and ViteHub does not compare it with the path. Without `section`, the part of `name` before the dot is the section.
- A file in `server/operations/` itself, such as `server/operations/reports.ts`, has no section folder, so it needs a `name`. It is a good place for a few operations that share a section: `export default [defineOperation({ name: 'reports.list', ... }), defineOperation({ name: 'reports.get', ... })]`. Each operation of a list needs a `name`.
- The `vitehub` CLI and the build load the file with Vite, so `../../lib/reports` needs no extension, and the aliases and `resolve.tsconfigPaths` of your Vite config work. Import modules that only the server build has, such as Nitro virtual modules, inside `run`.

| Field | Meaning |
| --- | --- |
| `name` | `<section>.<verb>` in lower case, unique in the app. In `server/operations/<section>/<verb>.ts`, it defaults to the path. |
| `description` | One sentence, used as the CLI help line and the tool description. |
| `section` | The Console section that grants access, such as `content`. It defaults to the folder, or to the part of `name` before the dot. `false` lets any Console user call it, and a function reads it from the input. |
| `kind` | `read` never changes state, `write` changes state, `destructive` deletes or publishes. |
| `input` | A Standard Schema, such as Valibot. Its JSON Schema makes the CLI options and the tool input. |
| `output` | Optional. A Standard Schema of the result. It types what `run` returns. ViteHub does not check the result against it. |
| `report` | `(output, input) => string`, one sentence on what happened. Required for `write` and `destructive`. |
| `cli` | Optional. `command` is the list of command words, such as `['reports', 'list']`, `positional` lists input keys passed without a flag, `default: true` runs it for a bare `vitehub <namespace>`, and `format` prints a readable result instead of JSON. |
| `http` | Optional. `maxBytes` raises the 64 KiB request limit, and a lower value fails with `INTERNAL_R0020`. `status` is the HTTP status of a success, such as `202`. |
| `mcp` | `{ catalog: true }` lists it in the MCP operation list. With `format(output)`, the Agent reads that text instead of the JSON result. The structured content stays the result. Set it, or name the reason in `exclude.mcp`. |
| `exclude` | Optional. The reason per caller that does not get the operation, such as `{ mcp: 'It opens a browser.' }` or `{ cli: 'Only the Console page reads it.' }`. |
| `readOnlyWhen` | Optional. `(input) => boolean`, true for a call that only reads, such as a dry run. The CLI then skips confirmation and an agent needs no approval. Without it, every `destructive` call asks. |
| `user` | Optional. `false` says that `run` never reads `ctx.app.user`, so the Console skips the session lookup. |
| `invoke` | Optional. `true` for an operation that runs app code, such as a workflow, a task or a schedule. |
| `run` | Does the work with the checked input and a context. `ctx.caller` is `'cli'`, `'mcp'`, `'http'`, `'ui'` or `'agent'`, `ctx.signal` stops the work, and `ctx.app` is: |

```ts
import type { OperationAccess, OperationActor, OperationUser } from 'vite-hub/operations'

interface OperationApp {
  access: OperationAccess // the checked Console access of the call
  user: OperationUser | null // the signed-in user
  actor?: OperationActor // the Agent Invoker, when an agent calls for `user`
  env?: Record<string, unknown>
  waitUntil?: (task: Promise<unknown>) => void
  request?: Request
  overrideLeases?: boolean // an Agent may pass `lease: "override"` to `content.save`, `content.remove`, `content.rename`, `content.restore`, `content.revert`, and `content.rebase`
}
```

Before `run`, the shared access path checks the section against [`console.authorize`](/docs/console/access), so every surface agrees, and a call outside the allowed sections gets `403`. A `'<section>:read'` grant allows only `read` operations and `readOnlyWhen` reads, so an operation that reads and writes under one name, such as `documents.action`, sets `readOnlyWhen` to keep its reads open. The section check only decides who reaches the operation: check your own policy inside `run`, as `content.*` does with `content.can()` for each document.

An `invoke: true` operation exists only while `console.invoke` is on, which is the default in development and off in a production build. With it off, no surface can call the operation, whatever `authorize` grants. The built-in ones are `workflow.start`, `workflow.resume`, `events.retry`, `events.replay`, `queue.send`, `task.run`, `schedule.run` and `schedule.start`.

## Contribute operations from a package

A package that is not in `server/operations/` adds operations through the `vitehub.operations` metadata of a Vite plugin, and `vite-hub` installs them from every plugin:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
const reports = {
  name: 'reports',
  vitehub: {
    operations: [{ module: 'my-app/operations', export: 'reportOperations' }],
  },
}

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {},
  vite: {
    plugins: [reports],
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import type { OperationContributingPlugin } from 'vite-hub/operations'

const reports = {
  name: 'reports',
  vitehub: {
    operations: [{ module: 'my-app/operations', export: 'reportOperations' }],
  },
} satisfies OperationContributingPlugin

export default defineConfig({ plugins: [vitehub(), reports] })
```
:::
::


`module` is a specifier or an absolute path that your app can import, and `export` names one operation or a list. It defaults to `default`. A library without `vite-hub` imports `defineOperation` and its types from `@vite-hub/runtime/operations`. Two operations with one name fail every build with `INTERNAL_B0048`, also without a `console` option, and the message names both plugins. `vitehub inspect definitions --kind operation` lists them all.

To show a plugin's read operations in the Console sidebar, [add a section with `vitehub.consoleSections`](/docs/console/plugin-sections).

## Call it

```bash [Terminal]
pnpm vitehub reports list acme --limit 5
pnpm vitehub reports list --help
pnpm vitehub reports list acme --url https://app.example.com --json
```

Each input key becomes a flag unless it is in `cli.positional`. These flags belong to every command: `--color`, `--format`, `--full`, `--help`, `--input`, `--json`, `--max-chars`, `--no-input`, `--non-interactive`, `--quiet`, `--read-only`, `--timeout`, `--verbose`, `--version`, and `--yes`. An input key with one of these names, such as `format` or `readOnly`, fails with `INTERNAL_R0020`, unless the operation sets `exclude.cli`.

If `url` is an input flag, `--url` after the command name is the input, and `--url` before the command name names the app. For example, `vitehub --url https://app.example.com pages fetch --url https://example.com` fetches `https://example.com` on the deployed app. If `url` is not an input, `--url` always names the app. See [Run any operation](/docs/cli/inspect#run-any-operation) for `--json`, `--yes`, `--url` and credentials.

Two operations on the same `vitehub <namespace> <command>` fail the build, so rename one with `cli.command`.

A `destructive` operation asks for confirmation, or needs `--yes` in a script. The CLI ignores `--yes` from a coding agent. The CLI applies the schema's defaults and transforms first, and if the server still parses a call as destructive that the CLI treated as a read, it fails with `INTERNAL_R0026`; check the call and pass `--yes`.

::note
The generated commands call the Console RPC that `vitehub()` installs.
::

To let an Agent call operations, add the capability:

```ts [server/agents/editor.ts]
import { defineAgent } from 'vite-hub/agent'
import { operations } from 'vite-hub/agent/capabilities'

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  capabilities: [operations({ include: ['reports.*'], approve: 'write' })],
})
```

Each operation becomes a tool with dots as underscores, so `reports.list` is `reports_list`. `approve` picks the calls that wait for approval: `'write'` (the default, for write and destructive operations), `'destructive'`, `'all'`, `'never'`, a list of names or a function. `readOnlyWhen` reads never wait.

The Agent acts for its Invoker's Auth user (`auth.user(invoker)`, or the `user` option), which sets `ctx.app.user` and `ctx.app.actor`. The capability runs `console.authorize` for that user, with a request without headers, and offers only operations in allowed sections, or only reads for a read-only grant.

::warning
Without `console.authorize`, nothing filters by section, and `include` is the only gate. List only what the Agent may do.
::

An Agent reads private Channel conversations only with `operations({ conversations: 'participant' | 'all' })`, as [Who can read a conversation](/docs/channels/conversations#who-can-read-a-conversation) describes. `content.save`, `content.remove`, `content.rename`, `content.restore`, `content.revert` and `content.rebase` refuse `lease: 'override'` from an Agent or MCP client unless the capability sets `overrideLeases: true`, and when a person holds the lease, the error tells the model to wait.

## Errors

An operation fails by throwing an error with these fields:

| Field | Meaning |
| --- | --- |
| `code` | A stable code, such as `CONTENT_FORBIDDEN`. |
| `message` | What went wrong. |
| `fix` | What to do. Optional. |
| `docs` | A link. Optional. |
| `details` | JSON for a program, such as per-field issues. Kept for a status below 500. |
| `status` | An HTTP status from 400 to 599. Defaults to 500. |

Every surface reports them. The RPC answers a [failed `Result`](#call-format), the CLI exits with `1` and prints the failure on stderr, or in the [result document](/docs/cli/inspect#result-document) with `--json` or in a pipe, and an Agent tool returns `{ ok: false, error }` for a status below 500, so the model can act on it.

| Code | When |
| --- | --- |
| `CLI_OPERATIONS_LOAD_FAILED` | The CLI could not load an operation module, so its commands are missing. The message names the module and the error. |
| `INTERNAL_R0020` | The definition is not valid: a bad name, a reserved input key, or an `http.maxBytes` below 64 KiB. |
| `WHOCALLS_UNKNOWN_OPERATION` | The app has no operation with that name. |
| `WHOCALLS_USAGE` | The CLI does not know a flag or a command, or a value is missing. The command exits with `2`. |
| `WHOCALLS_INVALID_INPUT` | The input does not match the schema. The message lists the fields. |
| `WHOCALLS_NOT_ALLOWED` | The access lacks the operation's section, or only reads it (`'<section>:read'`) and the call writes. |
| `INTERNAL_R0024` | The CLI could not reach the app. |
| `INTERNAL_R0025` | A dev server answered for another project. |
| `INTERNAL_R0026` | The server parsed a destructive call that the generated CLI command did not confirm. Approve it at the prompt, or pass `--yes` in a script. |
| `INTERNAL_B0048` | Two operations have the same name. |

## Call format

The path of a `POST /_vitehub/rpc/<operation>` request names the operation, and the JSON body is its input:

```bash [Request]
POST /_vitehub/rpc/sections.list

{}
```

The answer is the [whocalls](https://github.com/words-with-agents/whocalls) `Result`. It holds the value in `output`, with HTTP status `200` or the `http.status` of the operation, such as `202`:

```json [Response]
{ "ok": true, "operation": "sections.list", "changed": "no", "durationMs": 3, "output": { "sections": ["agents", "kv"] } }
```

A failed call has `"ok": false` and a `failure` instead of `output`, with `code` and `why`, plus `fix`, `docs`, `details` or `status` when present, and never a stack. `changed` is `yes`, `no`, or `unknown`, so a caller knows whether a retry is safe. Unknown names get `404` with `WHOCALLS_UNKNOWN_OPERATION`, and a body over the limit gets `413` with `WHOCALLS_BODY_TOO_LARGE`. Each call is stateless, so a host such as Cloudflare Workers can route consecutive calls to different instances.

## Built-in operations

| Package | Operations |
| --- | --- |
| `vite-hub` (Console sections) | `agents.list`, `agents.invoke`, `invocations.list`, `invocations.get`, `invocations.cancel`, `invocations.undo`, `invocations.delete`, `invocations.workspace`, `invocations.capabilities`, `invocations.usage`, `databases.browse`, `databases.migrations`, `databases.tables`, `events.deliveries`, `events.replay`, `events.retry`, `definitions.list`, `env.get`, `project.get`, `search.query`, `sections.list`, `status.get`, `documents.action`, `media.action` |
| [Blob](/docs/cli/primitives#read-and-write-blobs) | `blob.list`, `blob.head`, `blob.get`, `blob.put`, `blob.delete`, `blob.media`, `blob.variants` |
| [Env](/docs/env) (Env section) | `env.inspect` |
| [KV](/docs/cli/primitives#read-and-write-kv-keys) | `kv.list`, `kv.get`, `kv.has`, `kv.set`, `kv.delete` |
| [Cache](/docs/cli/primitives#read-and-invalidate-the-cache) (`cache` option) | `cache.list`, `cache.get`, `cache.delete` |
| [Email](/docs/cli/primitives#inspect-the-email-development-outbox) | `email.outbox-list`, `email.outbox-show`, `email.outbox-clear`, `email.preview` |
| [Rate Limit](/docs/cli/primitives#read-and-reset-rate-limit-counters) | `rate-limit.peek`, `rate-limit.reset` |
| Task plugin (`tasks` section) | `task.list`, `task.run` |
| [Queue](/docs/queue) (Queues section) | `queue.list`, `queue.send` |
| [Content](/docs/content/cli) | `content.collections`, `content.schema`, `content.list`, `content.resolve`, `content.show`, `content.status`, `content.diff`, `content.share`, `content.render`, `content.revisions`, `content.save`, `content.remove`, `content.rename`, `content.restore`, `content.revert`, `content.rebase`, `content.publish`, `content.schedule`, `content.unschedule`, `content.schedules`, `content.sitemap`, `content.previews` |
| [Workflow](/docs/workflow) (Workflows section) | `workflow.start`, `workflow.start-batch`, `workflow.list`, `workflow.get`, `workflow.send-event`, `workflow.pause`, `workflow.resume`, `workflow.restart`, `workflow.cancel`, `workflow.runs-clear` (development only) |
| [Schedule](/docs/schedule) (Schedules section) | `schedule.runs`, `schedule.attempts`, `schedule.run`, `schedule.list`, `schedule.start`, `schedule.cancel` |
| [Workspace](/docs/workspace) (Workspaces section) | `workspace.history`, `workspace.refs`, `workspace.show` |

`blob.put`, `blob.delete`, `kv.set` and `kv.delete` write, so a read-only role needs `'blob:read'` or `'kv:read'`. `databases.browse`, `databases.migrations` and `databases.tables` run as `vitehub database rows`, `migrations` and `tables`, and the Workspace operations, which read kept history, as `vitehub workspace history`, `refs` and `get`. `content.render` has no CLI command, because it returns page HTML for agents. An app without `server/content.ts` has no Content operations.

The task operations exist only when the app has tasks, and `task.run` is `destructive`, so the CLI asks first, or takes `--yes` in a script, and Agents need approval. The Console shows no `tasks` section, but `authorize` can grant it by name. Queue has no peek, because the provider-independent Queue contract cannot read a backlog.

`cache.list`, `cache.get`, and `cache.delete` exist only when the app sets `cache`. They run as `vitehub cache list`, `get`, and `delete`. `cache.delete` is destructive, so a role needs `cache`. `cache:read` lists and reads.
