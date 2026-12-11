---
title: Runtime Server API
navigation.title: Runtime Server API
description: Read host bindings, pass Runtime Capabilities, check policy, record traces, hold leases, and drain a server with vite-hub/runtime.
navigation.order: 64
navigation.group: Runtime and output
icon: i-lucide-square-function
---

This page lists the functions of `vite-hub/runtime` that server code calls. Apps import them from `vite-hub/runtime`. Libraries import the same names from `@vite-hub/runtime`. [Runtime Context](/docs/reference/runtime-context) covers `getRuntimeContext()` and `createRuntimeContext()`, and [Errors](/docs/reference/errors-diagnostics) covers `defineErrors()`.

## Host bindings

`getHostBinding(name, event?)` reads one raw binding of a Cloudflare Worker, such as an R2 bucket or a `send_email` binding. Use it for a host feature that no ViteHub primitive covers. It reads the bindings of the request event. Without an event, it reads the bindings that Nitro or ViteHub installed for the current request, Schedule, Queue message, or Workflow step.

```ts [server/api/review.post.ts] fragment
import { getHostBinding } from 'vite-hub/runtime'
import { HTTPError } from 'vite-hub/server'

const [error, email] = getHostBinding('REVIEW_EMAIL', event)
if (error) throw new HTTPError({ status: 503, message: error.why })
await email.send(message)
```

It returns `[error, binding]`:

- `RUNTIME_HOST_BINDINGS_UNAVAILABLE` when the code runs without host bindings, for example on Node.
- `RUNTIME_HOST_BINDING_NOT_FOUND` when the Worker has no binding with that name.

Run `wrangler types` to type the binding from `Cloudflare.Env`. Without it, the binding is `unknown`.

`detectHost()` returns the host that `vitehub()` builds for when `preset` is not set, or `"cloudflare"` inside a Worker. It returns `undefined` when nothing names a host.

## Runtime Capabilities

`defineCapability(kind, value)` makes a named handle. `getCapability(context, name)` reads it from `context.capabilities`, and `hasCapability()` checks for it. Lookup reads only own properties, so inherited properties do not register a Capability.

A handle is not a permission boundary. Code that gets its `value` can call that implementation. Keep authentication, tenant checks, input validation, rate limits, and provider credentials at the boundary that owns the operation.

A Runtime Capability is not an Agent Capability. An Agent Capability gives an Agent one ability. See [Capabilities](/docs/agents/capabilities).

## Policy and approvals

`resolveCapabilityPolicy()` evaluates a policy and returns a `PolicyDecision`: `allow`, `deny`, `require-approval`, or `retryable-failure`. No policy gives `allow`.

- `deny` and `require-approval` have an effect only when the feature checks the decision before it does the work.
- `ApprovalRequest` and `ApprovalDecision` are records. They are not a durable approval queue or an approver service.
- The host authenticates the approver, stores and matches decisions, stops replays, and resumes or rejects the operation.

[Runtime policy, approvals, and traces](/docs/agents/runtime-policy) shows how Agents use them.

## Traces

`createTraceEventLog()` makes an in-memory log of [Trace Events](/docs/reference/runtime-events#trace-event). `entries()` returns the current entries. The log does not store or stream them.

- The default `metadata` policy omits attribute keys that usually hold content, such as `input`, `prompt`, `body`, and `output`, also in nested objects. This omits by key. It does not find secrets: names such as `token` or `authorization` are kept, and so is `error.message`.
- `{ content: 'content' }` keeps every attribute.
- The log reads own data properties and never calls getters.
- `deriveTraceRuns(entries)` groups the entries into runs for the [Trace UI](/docs/ui/trace).

Trace payload checks use the platform functions of the host. Load the Runtime before application code replaces them. The checks are not an isolation boundary for code that can change the JavaScript environment.

The host owns trace access, retention, size limits, redaction, and export.

## Execution authority

`ExecutionAuthority` is a frozen record of the filesystem, network, environment, credential, process, and isolation properties of an execution surface, such as a Sandbox. It describes them. It does not enforce them.

- `unknown` means that the provider did not prove a property. It never means `none`.
- An isolation label such as `container` or `microvm` is not a security rank.

## Leases

A lease gives one caller at a time a key, such as one Schedule occurrence or one leader. It ends at `release()` or when its TTL passes, so a holder that crashes blocks the key only until then.

| Store | Use it for | Atomic across |
| --- | --- | --- |
| `createMemoryLeaseStore()` | One process and tests | One process |
| `createSqlLeaseStore(client)` | Several instances on one Database | Every process on the Database |

```ts [server/tasks/report.ts] fragment
import postgres from 'postgres'
import { createSqlLeaseStore } from 'vite-hub/runtime'

const sql = postgres(process.env.DATABASE_URL!)
const leases = createSqlLeaseStore({
  dialect: 'postgresql',
  query: async (text, params) => await sql.unsafe(text, params),
})

const [error, lease] = await leases.acquire('report:2026-11-09', { ttl: '1m', owner: 'instance-a' })
if (error) throw error
// `lease` is null when another instance holds the key.
if (lease) {
  try {
    await sendReport()
  }
  finally {
    const [releaseError] = await lease.release()
    if (releaseError) throw releaseError
  }
}
```

On libSQL, pass `{ dialect: 'sqlite', query: async (sql, args) => (await client.execute({ sql, args })).rows }`. On `node:sqlite`, pass `{ dialect: 'sqlite', query: async (sql, params) => db.prepare(sql).all(...params) }`.

- `acquire(key, { ttl, owner? })` returns `[error, lease]`. `lease` is `null` when another caller holds the key. `ttl` is a duration such as `"30s"` or `"1m"`. A number is refused with `RUNTIME_DURATION_INVALID`. Leases are not reentrant: the same `owner` also gets `null`.
- Each acquire gets a new random `id`. `lease.release()` and `lease.renew({ ttl? })` act only while the stored `id` is still this one.
- `lease.release()` returns `[error, released]`. `released` is `false` when another caller holds the key now.
- `lease.renew({ ttl? })` returns `[error, renewed]`. `renewed` is `false` when the lease expired, also when no other caller took the key. On `true`, it updates `lease.expiresAt`. A renew never moves the end earlier. Use `release()` to end early.
- `get(key)` returns `[error, record]`. `record` is the live lease with its `owner` and `expiresAt`, or `null`.
- `owner` is a label for inspection. Acquire does not compare it.
- Errors: `RUNTIME_DURATION_INVALID` when `ttl` is not a duration, such as a number, `RUNTIME_LEASE_INVALID_TTL` when it is 0, and `RUNTIME_LEASE_FAILED` when the store fails. Read `error.cause` for the Database error.

Check the error from each operation before using its value. After renewal, check `renewed` before continuing work. The result tuple itself is always truthy:

```ts fragment
const [renewError, renewed] = await lease.renew({ ttl: 60 })
if (renewError) throw renewError
if (!renewed) return // Ownership was lost. Stop work.

const [getError, current] = await leases.get('report:2026-11-09')
if (getError) throw getError
console.log(current?.owner)
```

The SQL store keeps leases in the `vitehub_leases` table and creates it when it is missing. Acquire is one `INSERT ... ON CONFLICT ("key") DO UPDATE ... WHERE expires_at <= now RETURNING` statement, so when many processes acquire one key at the same time, exactly one gets it. Expiry uses the clock of the Database. Postgres and SQLite 3.35 or later work.

On SQLite, a statement that fails with `SQLITE_BUSY` runs again for up to 5 seconds. Contention gives a `null` lease, not `RUNTIME_LEASE_FAILED`. When several processes share leases, use Postgres, remote libSQL, or `node:sqlite` on one file. Do not use a local libSQL `file:` client in more than one process: after `SQLITE_BUSY`, it can lose writes that it reported as done.

There is no KV lease store yet.

::details{summary="Create the table with a migration role"}
On PostgreSQL, automatic table creation needs `CREATE` privilege on the schema. If migrations use a separate role, create the table and index before the app uses the store. These statements work on PostgreSQL and on SQLite 3.35 or later:

```sql
CREATE TABLE IF NOT EXISTS vitehub_leases (
  "key" text PRIMARY KEY,
  id text NOT NULL,
  owner text,
  expires_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS vitehub_leases_expires_at
  ON vitehub_leases (expires_at);
```

`expires_at` stores milliseconds since the Unix epoch. On PostgreSQL, the app role needs `USAGE` on the schema and `SELECT`, `INSERT`, `UPDATE`, and `DELETE` on the table:

```sql
GRANT USAGE ON SCHEMA public TO lease_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.vitehub_leases TO lease_app;
```
::

## Read a body with a size limit

`readBody()` reads the body of a `Response` and refuses a body that is too large, or keeps only its first bytes. The byte limit does not validate fetch destinations or redirects.

```ts [server/api/preview.post.ts] fragment
import { readBody } from 'vite-hub/runtime/body'

const response = await fetch('https://example.com/')
const html = await readBody(response, { maxBytes: 512 * 1024 })
const image = await readBody(await fetch('https://example.com/image.png'), { maxBytes: 5_000_000, as: 'bytes' })
const head = await readBody(await fetch('https://example.com/'), { maxBytes: 16 * 1024, truncate: true })
```

- `as` is `'text'` (UTF-8, the default) or `'bytes'` (a `Uint8Array`).
- `maxBytes` must be a finite, non-negative number. An invalid limit throws `RUNTIME_BODY_LIMIT_INVALID`.
- For a response with an unencoded body, it checks `Content-Length` first. It also counts the bytes from the stream and stops at the first chunk over the limit. For an encoded response, it uses only the stream size, because `Content-Length` can describe the encoded size instead.
- A body over `maxBytes` throws [`RUNTIME_BODY_TOO_LARGE`](/docs/development/diagnostics/runtime_body_too_large).
- `truncate: true` keeps up to `Math.floor(maxBytes)` bytes instead of throwing, then cancels the rest of the stream. It ignores `Content-Length`. In text mode, it drops any incomplete UTF-8 character at the cutoff (up to 3 bytes). In bytes mode, it returns the prefix unchanged.

## Node process lifecycle

ViteHub packages use the private `@vite-hub/runtime/internal/node` entry for Node-only helpers. Apps do not import this entry. When you inspect it, it reads Node process data and, on Linux, `/proc` and cgroup v2 files.

`createProcessReconciler()` runs event-driven work for a long-lived Node service. It merges repeated triggers, runs periodic repair, stops new work, and waits for tracked work during a drain.

- Set `signal: 'SIGUSR2'` when the service manager starts the drain with `vitehub drain MAINPID [STATUS_URL]`, for example in systemd `ExecStop`.
- A lifecycle callback must return before an outside caller starts `drain()`. A `drain()` call from an active callback rejects.
- `close()` removes the signal listener after the drain ends, also after a failed drain.
- Keep the status endpoint up until `vitehub drain` sees the `drained` status. If the process exits before that, the drain failed.

## Shutdown

ViteHub packages register their stop work in a Nitro plugin. Apps do not call this API, but they set its budget. When a Node, Bun, or Deno server gets `SIGTERM` or `SIGINT`:

1. ViteHub runs every registered drain at the same time and keeps HTTP open.
2. Each drain gets the budget from `VITEHUB_SHUTDOWN_DRAIN_MS` (default `0`) and an `AbortSignal` that aborts when the budget ends. A drain that has not ended 15 seconds after the budget is reported as `timeout`.
3. The server closes HTTP, and ViteHub waits until Nitro's `close` hooks end.
4. ViteHub releases what the hooks still used, such as Postgres clients, for up to 5 seconds, and the process exits with code `0`.

Give the host a stop grace period longer than the budget plus 25 seconds plus the time your `close` hooks take. In development, during prerender, on serverless and Cloudflare hosts, and when graceful shutdown is off, ViteHub does not handle signals. The drains run when Nitro calls its `close` hooks.

`process.__vitehubShutdown` shows the registered drains, the signal, and the result of each drain. The logs have the events `shutdown.draining`, `shutdown.drained`, and `shutdown.exited`.

## Grants

ViteHub packages guard sensitive actions with grants. A check issues a grant, and the action requires it. Grants come from an internal entry and are not a public API. Apps do not use them.

- A grant is bound to what it allows, such as a path or a tool call.
- A grant from another definition, another bundled copy, or a forged object fails with `GRANT_REQUIRED`.
- Grants are request-scoped. Durable or resumed work runs the check again.

The [package README](https://github.com/vite-hub/vitehub/tree/main/packages/runtime#grants) shows how a package defines one.

## Entry points

| Import | Provides |
| --- | --- |
| `vite-hub/runtime` | Context, Capability, policy, approval, trace, lease, diagnostic, error, execution authority, public URL, and host binding APIs. |

Do not import from `src`, `dist`, `internal`, or `_internal` paths. Only ViteHub packages use them.
