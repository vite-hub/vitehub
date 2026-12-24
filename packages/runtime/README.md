# @vite-hub/runtime

<p>
  <a href="https://vitehub.dev"><img alt="ViteHub" src="https://img.shields.io/static/v1?label=ViteHub&amp;message=vitehub.dev&amp;color=blue"></a>
  <img alt="TypeScript" src="https://img.shields.io/static/v1?label=TypeScript&amp;message=ready&amp;color=blue">
  <img alt="Runtime" src="https://img.shields.io/static/v1?label=Runtime&amp;message=context+%7C+policy+%7C+trace&amp;color=blue">
</p>

`@vite-hub/runtime` provides the shared Runtime Host Context, Runtime Capability,
policy, approval, trace, error, lease, and execution-authority contracts used by
ViteHub packages and custom host integrations. User docs: [Runtime](https://vitehub.dev/docs/reference/runtime).

## Choose an import

| You are building                              | Install                   | Import                                              |
| --------------------------------------------- | ------------------------- | --------------------------------------------------- |
| A ViteHub application                         | `vite-hub`                | `vite-hub/runtime`                                  |
| A reusable package or custom host integration | `@vite-hub/runtime`       | `@vite-hub/runtime`                                 |
| Operations for the Console, the CLI, and MCP  | The same selected package | `vite-hub/operations` or `@vite-hub/runtime/operations` |

Use the `vite-hub` facade when it is already your application dependency. Install
this owner package directly when the integration should depend only on Runtime's
portable contracts. This package does not register Vite, Nuxt, routes, providers,
or Agent Definitions.

## Install the owner package

```sh
pnpm add @vite-hub/runtime
```

The package declares Node.js 24.15 or newer. Import the root entry for portable
Runtime contracts. The `/operations` entry exports `defineOperation()`, its types,
and the `vitehub: { operations }` contribution types of a Vite plugin.

Trace payload inspection uses the host's platform intrinsics, such as
`WebAssembly.Module.exports` and the `SharedArrayBuffer` `byteLength` getter. It
is not an isolation boundary for code that replaces these intrinsics.

ViteHub packages use the private `/internal/node` entry for `createProcessReconciler()`. See [Node process lifecycle](https://vitehub.dev/docs/reference/runtime-server-api#node-process-lifecycle) for its drain and signal contract.

ViteHub packages register stop work with `onShutdown(nitroApp, name, drain)` and release hooks with `onShutdownRelease(name, release)` from the private `/internal/shutdown` entry, in a Nitro plugin. Registering a release also makes ViteHub handle stop signals. If server close fails, ViteHub logs the error and exits with code 1 without running releases. `shutdownState()` reads `process.__vitehubShutdown`. See [Shutdown](https://vitehub.dev/docs/reference/runtime-server-api#shutdown) for the drain order, budget, and host behavior.

## Get a first result

Create the host context explicitly, register one Runtime Capability, and look it
up through the public package entry:

```ts
import { createRuntimeContext, defineCapability, getCapability } from "@vite-hub/runtime";

const context = createRuntimeContext({
  capabilities: {
    health: defineCapability("health", { status: "ready" }),
  },
  runtime: "node",
});

const health = getCapability(context, "health");
console.log(`${context.runtime}:${health.kind}`);
await context.flushWaitUntil();
```

Running the file prints:

```text
node:health
```

## Understand the boundaries

User reference for Runtime Host Context, host bindings, Runtime Capabilities, policy and approvals, traces, execution authority, and `ViteHubError` lives in the docs:

- [Runtime Context](https://vitehub.dev/docs/reference/context) and [Know what Runtime does not do](https://vitehub.dev/docs/reference/runtime#know-what-runtime-does-not-do)
- [Host bindings](https://vitehub.dev/docs/reference/runtime-server-api#host-bindings)
- [Runtime Capabilities](https://vitehub.dev/docs/reference/runtime-server-api#runtime-capabilities)
- [Policy and approvals](https://vitehub.dev/docs/reference/runtime-server-api#policy-and-approvals)
- [Traces](https://vitehub.dev/docs/reference/runtime-server-api#traces) (in `metadata` mode, nested objects and array entries also skip getters and record accessor-backed content keys as omitted; in `content` mode, nested values stay unchanged)
- [Execution authority](https://vitehub.dev/docs/reference/runtime-server-api#execution-authority) and [Operational errors](https://vitehub.dev/docs/reference/errors-diagnostics#operational-errors)

### Grants

ViteHub packages use `defineGrant()` from the internal `@vite-hub/runtime/internal/grant` entry. It is not a public API. A grant connects a check to the sensitive action that it guards: the check issues a frozen grant, and the action requires the grant and verifies it at runtime.

```ts
import { defineGrant } from "@vite-hub/runtime/internal/grant"

const sourceWrite = defineGrant("vitehub.workspace.source-write", (path: string) => path)

export function checkSourceWrite(path: string) {
  // ...the owner check...
  return sourceWrite.issue(path)
}

export function writeSource(grant: ReturnType<typeof checkSourceWrite>, data: string) {
  const path = sourceWrite.verify(grant)
  // ...write `data` to `path`...
}
```

- Keep the definition module-private. Only the module that owns the check issues grants.
- Bind the grant to what it authorizes, for example a path, a tool call, or a request. The second argument of `defineGrant()` copies or freezes that value.
- `verify()` returns the bound value or throws a `ViteHubError` with code `GRANT_REQUIRED`. `check()` returns `undefined` instead; use `isValid()` when a bound value may itself be `undefined`. `consume()` makes a grant single-use. `attach(owner, grant)` and `attached(owner)` keep a grant with a request or context object.
- Each definition has its own registry. A grant from another definition, another bundled copy of the package, or a forged object fails closed. The kind string brands the grant type, so use a unique `vitehub.<package>.<name>` kind.
- Grants are request-scoped. Never persist one. Durable or resumed work must run the check again.

### Errors

Every primitive follows the [error contract](https://vitehub.dev/docs/reference/errors-diagnostics#the-error-contract) with `defineErrors()`, `Result`, `ResultError`, and `toResultError()`. On a catalog returned by `defineErrors()`, `is` is not enumerable, so `Object.keys(errors)` lists only the codes, and no code can be named `is`. See [Developer diagnostics](https://vitehub.dev/docs/reference/errors-diagnostics#developer-diagnostics) for `normalizeRuntimeDiagnosticError()`, `formatRuntimeDiagnosticError()`, and `isRuntimeDiagnostic()`.

### Durability

Each primitive reports where it keeps its state for the driver that it uses:

```ts fragment
interface Durability {
  primitive: string
  name?: string
  store: string
  scope: 'shared' | 'host' | 'process'
  reason: string
  fix?: string
}
```

A primitive's Vite plugin contributes a reporter through `vitehub.durability`:
the primitive id, a module, an export, and the resolved configuration as JSON.
A Node server built with ViteHub calls each reporter at boot as
`reporter(input, context)`. `context.env` is `process.env`, so a driver that an
environment variable selects at boot, such as `REDIS_URL`, reports correctly.
`context.find(primitive, name)` returns the report of another primitive, such
as the Database that a KV store or the Queue keeps its rows in.
`classifySqliteUrl()` tells a local SQLite file from a remote libSQL server.

The server then calls `checkDurability()`. It prints one line per primitive,
records the report for `getDurabilityReport()` and `vitehub durability list`,
and throws `RUNTIME_R0017` when `VITEHUB_INSTANCES` (or `node.instances`) is
greater than 1 and a primitive is `host` or `process` scoped. A new driver
reports itself in its owner package's `durability.ts`.

### Leases

See [Leases](https://vitehub.dev/docs/reference/runtime-server-api#leases) for `createMemoryLeaseStore()`, `createSqlLeaseStore()`, error codes, SQLite contention behavior, and PostgreSQL role grants.

- In a ViteHub app, `useLeases()` from `@vite-hub/database` returns a SQL store on the app's Database on every driver, including D1.
- The SQL store deletes expired rows at most once a minute.
- Do not use a local `@libsql/client` 0.18 `file:` client from more than one process: after `SQLITE_BUSY`, it keeps the transaction of the failed statement open and can lose writes it reported as done.
- There is no KV lease store yet: it needs atomic compare-and-delete for `release()` and atomic compare-and-set with a TTL for `renew()` on every supported KV driver.

If the application role cannot run `CREATE TABLE`, create the table in a migration (PostgreSQL and SQLite 3.35 or later):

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

## Public entry points

| Import                   | Provides                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------- |
| `@vite-hub/runtime`      | Context, capability, policy, approval, trace, lease, diagnostic, error, execution-authority, public URL, and host binding APIs |
| `@vite-hub/runtime/operations` | `defineOperation()`, operation and plugin contribution types |
| `@vite-hub/runtime/duration` | `Duration`, `DelayInput`, `parseDuration()` and `parseDelay()`. A duration is a string such as `"30s"`; a bare number fails with the fix |
| `@vite-hub/runtime/grammar` | `Retries` and `normalizeRetries()`, `Page<T>` and `PageOptions`, the ID rule, and the run status names that every primitive uses |
| `@vite-hub/runtime/capabilities` | `defineDriverCapabilities()` for the flags of a driver, with a reason for each `false` flag, `inspectCapabilities()`, `unavailableCapabilities()` for the all-`false` placeholder of a handle that cannot read its driver, and `unsupportedOperation()` for the `<PRIMITIVE>_OPERATION_UNSUPPORTED` error |
| `@vite-hub/runtime/body` | `readBody()`, which reads a `Response` as text or bytes and throws `RUNTIME_BODY_TOO_LARGE` over `maxBytes`, or keeps the first `maxBytes` with `truncate: true` |
| `@vite-hub/runtime/defer` | `defer()`, which runs a task after the response through `waitUntil` and logs a failure |
| `@vite-hub/runtime/execution` | Types of the file grammar (`readFile`, `writeFile`, `appendFile`, `stat`, `exists`, `list`, `mkdir`, `rm`, `rename`, `copyFile`) and of the command result `{ exitCode, stdout, stderr }` |
| `@vite-hub/runtime/durability` | The `Durability` contract that each primitive reports, the boot table, and the instance check |
| `@vite-hub/runtime/fetch` | `publicFetch()`, a `fetch()` for URLs that users supply. It refuses non-http schemes, local names, and private, loopback, link-local, CGNAT, multicast, and reserved addresses on every redirect, and on Node.js it checks and pins each DNS answer. See [Public fetch](https://vitehub.dev/docs/reference/public-fetch) |
| `@vite-hub/runtime/event-loop` | `watchEventLoop()`, which logs when a Node process stops running its event loop |
| `@vite-hub/runtime/internal/node` | Node process observations, reconciliation, and graceful-drain lifecycle primitives                  |
| `@vite-hub/runtime/internal/shutdown` | Shared host shutdown: drain registration, stop signal handling, and shutdown state            |

Do not import from `src`, `dist`, or ViteHub's `_internal` paths.

## Go deeper

- [Runtime Context](https://vitehub.dev/docs/reference/context)
- [Runtime policy, approvals, and traces](https://vitehub.dev/docs/agents/runtime-policy)
- [Runtime events](https://vitehub.dev/docs/reference/events)
- [Runtime error contract](https://vitehub.dev/docs/reference/errors-diagnostics)
- [Stable import paths](https://vitehub.dev/docs/reference/import-paths)
- [Node Runtime diagnostics](https://vitehub.dev/docs/agents/capabilities/diagnostics)
- [Report a Runtime issue](https://github.com/vite-hub/vitehub/issues/new)
