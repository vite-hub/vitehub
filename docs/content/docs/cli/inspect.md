---
title: Inspect, operate, and provision
description: List discovered Definitions and Provider Output, call any app operation from the terminal, and preview provider resources before you create them.
navigation.order: 5
navigation.group: Deploy and operate
icon: i-lucide-scan-search
---

`inspect` and `provision` are built into the CLI, so every ViteHub app has them.

## Inspect the final options

`vitehub inspect config` prints the ViteHub options after ViteHub merges `vitehub.config.ts`, `vitehub:` in `nuxt.config.ts`, and the inline options. For each top-level option it names the layer that set it: `file`, `nuxt.config`, `inline`, or `default`.

```bash [Terminal]
pnpm vitehub inspect config
pnpm vitehub inspect config --json
```

`--json` prints `{ "file", "options", "sources" }`, with secrets redacted. See [Config file](/docs/reference/config-file) for the merge order.

## Inspect Definitions and Provider Output

`vitehub inspect` prints the summaries the Console shows, without a server or provider call. A Definition is the code that declares one resource, such as a queue or a rate limit. Each active package adds its own kind: `agent`, `auth`, `browser`, `channel`, `collection`, `content`, `database`, `queue`, `rate-limit`, `realtime`, `sandbox`, `schedule`, `workflow`, and `workspace`.

```bash [Terminal]
pnpm vitehub inspect definitions
pnpm vitehub inspect definitions --kind rate-limit
pnpm vitehub inspect definitions --json
```

```txt [Output]
Rate limits (rate-limit): 1
  checkout  server/api/checkout.post.ts  [require-rate-limit]
    Limit: 10
    Window: 1m
    Enforcement: Strict
    Provider failure: Deny
    Source location: 4:9
```

`--json` prints `{ "definitions": [{ "kind", "label", "definitions": [...] }] }`. Each Definition has `name`, `file` (from the project root), `source`, and `fields`. An unknown `--kind` exits with status 1 and lists the kinds.

`inspect output` lists the Provider Output files (the files a build writes for the host) and shows which exist. Deployment paths use the host's output directory, such as `.output` or `.vercel/output`. Run a production build first.

```bash [Terminal]
pnpm build
pnpm vitehub inspect output
pnpm vitehub inspect output --json
```

`--json` includes the parsed content of each JSON file. The CLI redacts values under secret keys such as `token`, `secret`, `password`, or `apiKey`, every Worker `vars` value, and URLs with credentials. See [Provider output](/docs/reference/provider-output) for each file's owner and purpose.

`inspect resources` lists the host resource behind each Definition or store: D1 databases, Workers KV namespaces, R2 buckets, Cloudflare Queues, Cloudflare Workflows, the cron trigger of each Schedule on Cloudflare, the Vercel Blob store, the Durable Object that keeps Agent state on Cloudflare, and the Durable Object and Container that run Sandbox Tasks on Cloudflare. Each entry shows the host, the resource kind, the Definition or store, the resource name, the binding, the id if one is known, and where the id came from. Like `inspect output`, it loads the configuration that a production build uses. It reads local files only and never calls a provider API.

```bash [Terminal]
pnpm vitehub inspect resources
pnpm vitehub inspect resources --json
```

```txt [Output]
cloudflare	cloudflare-d1	default
  Name: app-db
  Binding: DB
  Id: database-id
  Source: .vitehub/provision.json
cloudflare	cloudflare-r2-bucket	default
  Name: uploads
  Binding: BLOB
  Source: bound by name
```

| Source | Meaning |
| --- | --- |
| `config` | The Definition or the integration options set the id or the Vercel Blob token. |
| `env` | An env variable set the id. `env` names the variable. |
| `provision-state` | `vitehub provision run` recorded the id in `.vitehub/provision.json`. |
| `provider-output` | Only the generated Wrangler config of the last build names the id. |
| `name` | The host binds the resource by its name and needs no id, as for R2 buckets, Cloudflare Queues, and Cloudflare Workflows. |
| none | No id is known yet. Run `vitehub provision run` or set the id. A cron trigger has no id. |

For the Vercel Blob store, the id is `BLOB_STORE_ID`, which Vercel sets for the store connected to the project. Off Vercel, the store is reached through `BLOB_READ_WRITE_TOKEN`, and the CLI reports only whether the token is set, never its value. A configured `token` that overrides the environment is reported as `config`, without a store id or token value. `--json` prints `{ "resources": [...] }` with the same fields and the CLI redaction. D1 over HTTP, PostgreSQL Databases, and Definitions whose `cloudflare` value cannot be read statically are not listed.

A Workflow or Schedule that the standalone Provider Output runs has `standalone: true` in `--json`. Its binding or cron trigger is in the Wrangler config of the standalone Worker, not in Nitro's.

`inspect routes` lists the server routes and middleware that ViteHub and other Vite plugins add to the build, with the method, the path, the owner, and the handler file. The owner is the ViteHub area of a generated handler, such as `blob` or `queue`, the package of a package file, or `app`. Routes in `server/routes` and `server/api` are not listed. Like `inspect output`, it loads the configuration that a production build uses. The CLI writes the generated handlers into `.vitehub/cli`, so the files that a running dev server reads in `.vitehub` do not change.

```bash [Terminal]
pnpm vitehub inspect routes
pnpm vitehub inspect routes --json
```

```txt [Output]
METHOD  PATH                      OWNER           HANDLER
*       /**                       queue           .vitehub/cli/nitro/queue/middleware.ts  (middleware)
*       /_vitehub/blob-signed/**  @vite-hub/blob  @vite-hub/blob/dist/runtime/signed.js
```

Packages contribute inspection through `vitehub.inspect` on their Vite plugin. The owner package defines the summary; the CLI and the Console only render it. A package lists its host resources with `resources()`.

## Run any operation

Every package [operation](/docs/console/operations) is also a command: `vitehub <namespace> <command> [positional] [--key value]`. The words come from the operation name, so `kv.list` is `vitehub kv list`, or from its `cli.command`, so `agents.list` is `vitehub agent list`. `vitehub inspect definitions --kind operation` lists each operation and its command. `vitehub <namespace> <command> --help` shows the input.

```bash [Terminal]
pnpm vitehub agent list
pnpm vitehub agent get support
pnpm vitehub agent invocations list --limit 10
pnpm vitehub agent invocations get ainv_123 --json
pnpm vitehub agent invocations delete ainv_123 --url https://app.example.com --yes
pnpm vitehub agent invocations list --url https://app.example.com
```

The generated commands need the Console RPC. `vitehub()` installs it.

Operations that run app code (`workflow.start`, `workflow.resume`, `queue.send`, `task.run`, `schedule.run`, and `schedule.start`) exist only when `console.invoke` is on. It is on in development and off in a production build, so on a deployment these commands fail with `WHOCALLS_UNKNOWN_OPERATION` until you set `console: { invoke: true }`. `task.run` is `destructive`: the command asks first, or takes `--yes` in a script, and agents and MCP need approval.

The built-in commands are `vitehub agent list|invoke|usage`, `vitehub blob list`, `vitehub kv list|get|has|set|delete`, `vitehub database tables|rows|migrations`, `vitehub env get`, `vitehub project get`, `vitehub search query`, `vitehub sections list`, `vitehub documents action`, and `vitehub media action`. `vitehub task list|run` come from the task plugin, and `vitehub queue list|send` from the Queue package. A hand-written command of the same name, such as `vitehub blob list`, wins. `vitehub agent get` and `vitehub agent invocations` are hand-written: they call the `status.get` and `invocations.*` operations of the Console.

| Option | Use it for |
| --- | --- |
| `--json` | Print the result document, also for a failure. A pipe or a redirect gets it without the flag. See [Result document](#result-document). |
| `--yes` | Delete or publish without asking, in a script that a person wrote. The CLI ignores `--yes` when a coding agent runs the command, so a person must approve in a terminal. Without it, a terminal asks first, and no terminal fails with `WHOCALLS_APPROVAL_REQUIRED`. A call marked read only (`readOnlyWhen`), such as `content publish --dry-run`, needs no `--yes`. |
| `--url <origin>` | Call a deployed app with the credentials in the table below. If `url` is an input flag, put the app address before the command name: `vitehub --url https://app.example.com scans submit --url https://example.com`. If `url` is not an input, `--url` always names the app. |
| `--input <json>`, `--input @file.json`, or `--input -` | Pass the whole input as JSON, from a file, or from stdin. Flags override it. Give a positional argument only for a key that the input does not set. |
| `--read-only` | Refuse every operation that changes something. |
| `--timeout <ms>` | Set a CLI deadline. The default is 30 seconds. Operations such as `schedule run` skip the default deadline for the app request, but transport and host limits still apply. Console discovery keeps its 30-second default. |

Flags come from the input's JSON Schema:

- A number, whole number, or string takes its text.
- A boolean is a switch: `--dry-run`, or `--no-dry-run` for `false`. It takes no value.
- A list takes repeated flags (`--tags a --tags b`). A comma is part of the value.
- An object, an unknown value, or a list of objects takes JSON (`--body '{"a":1}'`).
- A nullable value takes the text `null`. A `string | number` input stays a string.
- The names of the flags above, such as `timeout`, `json`, `yes`, and `input`, are reserved and cannot be input keys. [Write an operation](/docs/console/operations) has the full list. `url` can be an input key.

Without `--url`, a command calls its own project's dev server, found in `.vitehub/dev-server.json` (`{ url, root }`). The dev server writes this file when it listens and removes it when it closes. Without it, the command uses `VITEHUB_DEV_SERVER_URL`. With neither, it fails with `CLI_R0005`. It never guesses `localhost:5173`, because another project may use that port. The dev RPC names its project in a response header, and the command stops with `INTERNAL_R0025` when it is another project. A Nuxt dev server does not write the file, so pass `--url` or set `VITEHUB_DEV_SERVER_URL`.

A command does not sign its calls to the dev server that it finds. When that dev server takes only [signed calls](/docs/console/signed-requests), as with `console: true`, the command fails with `401`, and its fix names the `--url` to pass. With `--url`, the command signs its calls to the dev server too.

### Result document

With `--json`, or when stdout is not a terminal, a command prints one JSON document:

```json [vitehub shop orders --json]
{
  "ok": true,
  "operation": "shop.orders",
  "changed": "no",
  "output": [{ "id": "order_1" }],
  "durationMs": 12
}
```

`output` is the answer of the operation. `changed` is `yes`, `no`, or `unknown`. A failure has `"ok": false` and `failure` with `code`, `why`, and `fix` instead of `output`, also on stdout. For only the answer, use `| jq .output`.

In a terminal, the command prints the text of the operation, and a change adds `changed: yes` or `changed: no`. A failure goes to stderr.

| Exit code | Meaning |
| --- | --- |
| `0` | The command is done. |
| `1` | The operation failed, was not approved, or reports a problem. |
| `2` | The command, a flag, or the input is not valid: `WHOCALLS_USAGE` or `WHOCALLS_INVALID_INPUT`. Nothing was sent to the app. |

A hand-written command, such as `vitehub kv get`, keeps its own `--json` output and exit codes. Two operations with the same namespace and command fail the build and the CLI load. A hand-written command with the same name as a generated one runs instead, as `vitehub content edit` does.

## Preview provisioning

Use `--dry-run` before you create provider resources.
Provision never deletes or changes existing resources. It writes non-secret ids only when a real run applies actions.

```bash [Terminal]
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... pnpm vitehub provision run --host cloudflare --dry-run
VERCEL_TOKEN=... VERCEL_PROJECT_ID=... pnpm vitehub provision run --host vercel --dry-run
```
