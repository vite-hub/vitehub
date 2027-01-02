---
title: Invocation storage
description: Retain Invocation records, select a store, redact content, and recover or inspect recorded work.
navigation.order: 71
navigation.group: Operate
navigation.kind: Reference
icon: i-lucide-database
---

An Invocation is one run of an Agent. The Invocation journal logs each run's status, metadata, and chosen trace content, so you can inspect runs in the CLI and the Console. To run or stream an Agent, read [Invocations](/docs/agents/invocations) first.

The journal gives the model no conversation context. Use [Chat History](/docs/agents/chat-history-sessions) or [Memory](/docs/agents/capabilities/memory) for that. If your app uses [Database](/docs/database), including Postgres, start with `invocations: 'database'`. On the Node host, a Postgres `default` Database already holds the [default journal](#use-the-default-journal). If the host gives you a separate store, use the direct SQLite or D1 adapter. Choose content and retention settings before you store real conversations.

## Store invocation history

An Agent Definition that sets no `invocations` records into the [default journal](#use-the-default-journal), with the [Console](/docs/console) on or off. Set `invocations` on the Agent Definition to choose another journal:

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  invocations: 'database',
})
```

| Value | Journal |
| --- | --- |
| Omitted | The app-wide journal: [`agent.invocations`](#use-one-journal-for-every-agent), or the [default journal](#use-the-default-journal). |
| `'database'` | The `default` [ViteHub Database](/docs/database): SQLite, libSQL, D1, or Postgres. |
| `'memory'` | Process memory. Lost on restart, not shared between replicas. |
| `false` | No journal, also not the app-wide one. |
| `{ store: 'database' \| 'memory', ...options }` | A built-in store with journal options. |
| `{ store }` or `defineAgentInvocations({ store })` | A custom `AgentInvocationStore`. |

The object form accepts every `defineAgentInvocations()` option except `store`. Set `database` to use another Database. It works only with `store: 'database'`:

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  invocations: { store: 'database', database: 'journal', content: 'content' },
})
```

ViteHub creates one journal per Agent Definition, not per request. The Database store connects on its first operation. Durability and recovery depend on the store and the host lifecycle. A local SQLite file and the `'memory'` journal belong to one server instance. D1, remote libSQL, and a [Postgres Database](#store-invocations-in-a-postgres-database) are shared, so every instance reads the same Invocations. Agent State still belongs to its store. With a Database, a [process host](/docs/agents/process-hosts#run-one-host-across-servers) runs on one instance at a time. The [recovery sweep](#recover-interrupted-invocations) works on every instance.

## Use the default journal

When an app has Agents and sets no journal, ViteHub installs the default journal from `@vite-hub/agent`. It is the same journal with the Console on or off, so turning the Console on does not change where Invocations are stored. The Console only reads it.

| Host | Default journal |
| --- | --- |
| Development and Node | Local SQLite at `.vitehub/data/agent-invocations.sqlite`. Development resolves it from the project root. A Node production build resolves it from the server's working directory, so you can move the output and run it as an unprivileged user with one writable `.vitehub/data` volume. On the Node host, when `agent.providers.state.url` is a `file:` URL, the journal is `agent-invocations.sqlite` in the same directory |
| Node production build with a Postgres `default` Database | That Database, tables `vitehub_default_agent_invocations` and `vitehub_default_agent_invocations_observations`. Every Node process that uses the Database shares the journal |
| Cloudflare production build | The D1 binding of the default or only Database, table `vitehub_agent_invocations`. Without a Database Definition, this is the default Database of the `database` option |
| Cloudflare production build without a selected D1 binding or remote libSQL URL | Memory of the Worker isolate |

The default journal keeps prompts, messages, final text, tool input and output, progress updates, generated session titles, and the values of [page changes](/docs/agents/capabilities/page#every-change-and-undo), so the Console and the CLI can show them. It suits development and Node hosts with a persistent filesystem or a Postgres `default` Database. A local file is local to one replica. Vercel and Nitro-hosted Deno production deployments should set a durable journal, such as `agent.invocations: 'database'` or a remote libSQL `databaseUrl`. A production build for these hosts logs a warning while it uses the local file.

A Cloudflare build warns when the default journal uses isolate memory. The journal loses its records when the isolate stops. To keep them, [configure a D1 binding](/docs/hosts/cloudflare#configure-the-host) on the `default` or only Database Definition, or set `agent.invocations.databaseUrl` to a remote libSQL URL.

On the Node host, a production build uses the resolved `default` Database, including plugin contributions. When it is Postgres, the default journal uses the [Postgres store](#store-invocations-in-a-postgres-database) of that Database, and the Database migrations create its tables. Development, a SQLite `default` Database, an explicit `databaseUrl`, and `dataDir` keep the local file. The `agent-invocations` line of the boot Durability report says `shared` only for a Postgres server, and `process` for PGlite. When no dev server runs, `vitehub agent invocations` reads the `default` Database Definition of the app and reads the journal from it. Run it in the app directory with the same environment variables as the server. Use `--url` if the Database comes from a plugin or the Nuxt app uses layers or custom `rootDir`, `srcDir`, or `serverDir` settings. The CLI does not infer the Database in those cases.

The default journal requires Nitro-hosted Agents. For the Netlify host or `agent.runtime: 'deno'`, set `agent.invocations: false` and configure `invocations` on each Agent Definition. These standalone outputs reject an omitted or configured app-wide journal with `VITE_HUB_R0132`, including a remote `databaseUrl`.

Set its options in `agent.invocations`:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    agent: {
      invocations: {
        databaseUrl: 'file:/var/lib/my-app/agent-invocations.sqlite',
        retention: { maxAge: '14d', maxSize: '30%' },
        observations: { maxCount: 1024, flushTimeoutMs: 10000 },
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({
    agent: {
      invocations: {
        databaseUrl: 'file:/var/lib/my-app/agent-invocations.sqlite',
        retention: { maxAge: '14d', maxSize: '30%' },
        observations: { maxCount: 1024, flushTimeoutMs: 10000 },
      },
    },
  })],
})
```
:::
::

- `databaseUrl` takes a `file:` or libSQL URL. A relative `file:` path resolves from the ViteHub project root. On the Cloudflare host, a remote libSQL URL replaces D1, and a `file:` URL fails the production build with `VITE_HUB_B0021`, because a Worker cannot open a local file.
- `retention` takes the [retention limits](#set-retention-limits). The SQLite and libSQL default journal keeps every terminal record by default. The D1 and Postgres default journals default to 30 days and 10,000 terminal records. They do not support `maxSize` and fail the build with `VITE_HUB_B0016`. An invalid limit fails the build with `VITE_HUB_B0015`.
- `observations` takes the [observation bounds](#bound-observation-storage).

`VITEHUB_AGENT_INVOCATIONS_DATABASE_URL` moves the journal at runtime and wins over `databaseUrl`, D1, and the Postgres `default` Database. Authenticated libSQL endpoints also need `VITEHUB_AGENT_INVOCATIONS_DATABASE_AUTH_TOKEN`:

```dotenv [.env]
VITEHUB_AGENT_INVOCATIONS_DATABASE_URL=libsql://my-database.turso.io
VITEHUB_AGENT_INVOCATIONS_DATABASE_AUTH_TOKEN=secret-token
```

On the Cloudflare host, a production build includes the libSQL client only when `databaseUrl` is set. A Worker that stores the journal in D1 or memory does not ship it, so `VITEHUB_AGENT_INVOCATIONS_DATABASE_URL` throws `AGENT_R1036` there. To move such a Worker to libSQL at runtime, set `databaseUrl` to a libSQL URL in the build. The variable still wins over it.

The server opens the journal on the first record or read, so libSQL does not load at server start. Read it in server code with `getAgentInvocations()` from `vite-hub/agent`. `await getAgentInvocationsDatabase()` from `vite-hub/agent/invocations/drizzle` opens Drizzle over the same database for queries and `db.batch()` writes. Check `driver` before you destructure `db` and `schema`. D1 inserts require non-null `search` and `summary`, and the D1 `db.transaction()` method rejects. It resolves to `undefined` when `agent.invocations` selects another store or `false`, for the memory journal of a Worker, and for the default journal in a Postgres Database. Query those tables with `useDatabase()`.

### AGENT_R1029: Local file on a Cloudflare Worker

The Worker rejects a selected `file:` URL at server start, including a `VITEHUB_AGENT_INVOCATIONS_DATABASE_URL` override. Set a remote libSQL URL, or remove the file URL to use the host default journal. This prevents the override from silently replacing D1 with memory.

### AGENT_R1036: libSQL journal without the libSQL driver

The default journal selected a SQLite file or a libSQL URL, but the server was built without the libSQL client. A Cloudflare production build without `agent.invocations.databaseUrl` leaves the client out, because its journal is D1 or memory. Set `databaseUrl` to the libSQL URL in the build, or remove `VITEHUB_AGENT_INVOCATIONS_DATABASE_URL` to use D1 or memory.

## Use one journal for every Agent

To give every Agent the same journal, set `agent.invocations` in the ViteHub options:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare',
    database: { driver: 'cloudflare' },
    agent: { invocations: 'database' },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({
    host: 'cloudflare',
    database: { driver: 'cloudflare' },
    agent: { invocations: 'database' },
  })],
})
```
:::
::

The app-wide journal applies to Agent Definitions that do not set `invocations`. An Agent's own `invocations` value replaces it, and `invocations: false` turns it off for that Agent.

`agent.invocations` accepts `'database'`, `'memory'`, `false`, the [default journal options](#use-the-default-journal), and the object form without the `redact` and `redactError` functions. Set those functions on the Agent Definition. `'database'` requires `database` in the ViteHub options. Every app-wide journal requires Nitro-hosted Agents. For Netlify and Deno Agent output, set `agent.invocations: false` and configure journals on each Agent Definition. `false` records no app-wide journal. When the Console is enabled, it shows the app-wide journal.

## Use a custom store

Pass a store to `defineAgentInvocations()`. The SQLite adapter accepts a local SQLite or remote libSQL URL:

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { createLibsqlAgentInvocationStore } from 'vite-hub/agent/invocations'
import { defineAgentInvocations } from 'vite-hub/agent/server'

const invocations = defineAgentInvocations({
  store: createLibsqlAgentInvocationStore({
    maxAge: '30d',
    maxRecords: 10_000,
    maxSize: '2GB',
    url: 'file:./.data/invocations.db',
  }),
})

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  invocations,
})
```

A local file gets WAL mode and `synchronous = NORMAL`: a process crash keeps committed updates, but a power loss can drop the latest ones. Remote libSQL URLs keep their own settings.

An observation is one trace event, such as a tool call. During a run, each one gets its own row in `vitehub_agent_invocations_observations`, so updates do not rewrite the record. The terminal update (the one that ends the run) moves them into the `record` column. If you query tables directly, read running records through `invocations.get(id)`.

`invocations.getSummary(id)` reads metadata without observations, or `undefined` for a missing Invocation. `get(id)` returns the full record. Every `AgentInvocationStore` must implement `getSummary(id)`.

### Rules for a custom store

- **Claims.** Enforce `claim(id, claimId, leaseMs, { expectedClaimIds })` atomically. Unless `replaceExisting` is `true`, it claims an unclaimed record or replaces a listed claim ID, and rejects any other owner, even an expired one.
- **Release.** `release(id, claimId)` releases only that claim ID. Journals rotate claim IDs on handoff and after an uncertain renewal, so a timed-out attempt's cleanup cannot release a newer claim.
- **Fencing.** When a claim replaces another claim ID, expired or not, the store keeps the replaced ID and rejects every later `claim()` with it, also after the new owner releases. So a paused run whose claim was taken over cannot claim again or write its outcome. A release does not replace a claim: an owner that released its own claim can claim again.
- **Step log.** [`stepLog`](#continue-an-interrupted-workflow-turn) needs `putStep(id, claimId, step)` and `getSteps(id)`. `putStep()` adds the step and returns `true` only when that claim ID holds the record, the record has no terminal status, and the Invocation has no step with that key. In every other case it returns `false` and changes nothing. Delete the steps of an Invocation when its status becomes terminal, and when the record is deleted.

The memory, libSQL, D1, and Postgres stores follow these rules.

An update with `reopen: true` moves a `failed` record to `pending` and clears `error`, `failedAt`, and `retryPending`. Other records stay unchanged. The webhook queue sends it when it retries a failed delivery, and `applyAgentInvocationStoreUpdate()` applies it. A store that returns the unchanged `failed` record keeps terminal reuse. An unconfirmed reopen blocks dispatch until confirmed.

A failed queued attempt with another attempt left sets `retryPending: true`. Cancelling such a record makes it `cancelled`, records `cancelRequestedAt` and `cancelledAt`, and clears `error`, `failedAt`, and `retryPending`, so the next attempt cannot reopen it. Other terminal records keep their usual cancellation behavior. Custom stores can apply these transitions atomically with `applyAgentInvocationStoreUpdate()`.

To read only some observations, pass `observationNames`:

```ts fragment
const record = await invocations.get(invocationId, {
  observationNames: ['agent.invocation.finish'],
})
```

Names match exactly and keep journal order. Other fields stay the same. An empty array returns no observations; omitting it returns all. Both forms return `undefined` for a missing Invocation.

To read only new observations, pass `afterSequence`. Each observation has a `sequence` number. Give the `sequence` of the last observation that you read:

```ts fragment
const record = await invocations.get(invocationId, {
  afterSequence: lastSequence,
})
const next = record?.observations.at(-1)?.sequence ?? lastSequence
```

The result has only observations with a greater `sequence`. `0` returns all observations. A reader on another instance, such as the Console or a stream reader, can poll a running Invocation this way and not read the whole record again. You can use `afterSequence` with `observationNames`; the result then matches both. A value that is not a non-negative integer fails with `AGENT_R1039` before the store reads.

The store can still add an observation with a lower `sequence` later, for example from a second writer, and size limits can drop observations. A follower can miss these observations. If you need every observation, read the whole record once when the Invocation ends.

D1 and libSQL filter in storage, so only the selected observations leave the database. Postgres filters the appended observation rows in storage and the record in the server. The memory store filters before it copies the record. Custom stores can ignore the read options, because the wrapper still filters the result.

## Set retention limits

Retention keeps the journal from growing forever. By default, the SQLite adapter keeps at most 10,000 terminal records (completed, failed, or cancelled) from the last 30 days. Pending and running records stay until they end. Retention takes an `AgentRetentionPolicy`:

| Limit | Value | Default |
| --- | --- | --- |
| `maxAge` | A duration such as `'14d'`, `'12h'`, `'30m'`, or `'1.5h'` (units `ms`, `s`, `m`, `h`, `d`, `w`), or a number of milliseconds | `'30d'` |
| `maxRecords` | A positive integer | `10_000` |
| `maxSize` | A size such as `'500MB'` or `'3 GB'` (units `B`, `KB`, `MB`, `GB`, `TB`, 1024-based, any case), a number of bytes, or a percent such as `'30%'` | `false` |

All set limits apply together, and the oldest terminal records go first. `false` turns a limit off.

An invalid value, including `null`, fails at store creation with `AGENT_R0632` (SQLite) or `AGENT_R0911` (D1 and Database). `maxAgeMs` is not a store option.

Age and count retention run when a record is created or ends, so a quiet journal can keep expired records. The age limit reads only what it deletes. The count limit reads about `maxRecords` rows, so SQLite and D1 run it on about 1 in `ceil(maxRecords / 100)` of these writes, and the count can exceed `maxRecords` by about 1%. `invocations.prune()` applies every limit at once.

### Limit the file size

`maxSize` limits the live data (pages minus free pages) of the whole database file, so give the journal its own file: other tables count too. A percent is a share of the volume's capacity, read with `statfs` and cached for 10 minutes, but only this file's bytes count. Only a local SQLite file supports `maxSize`. A remote libSQL URL fails at store creation, and an in-memory database on its first operation, both with `AGENT_R0632`.

After a create or terminal update, the adapter measures the file once the bytes written reach the larger of 64 KiB and 1% of the budget, or after 60 seconds with writes. Over budget, it deletes the oldest terminal records in batches until the data fits. It never deletes pending or running records, so a journal of active records can stay over. A failed check logs a warning and does not fail the write.

Deletes free pages inside the file. The file shrinks only with `auto_vacuum = INCREMENTAL`, which the adapter sets on new files, and a size prune then returns up to 1,000 free pages. An older file keeps its largest size until a `VACUUM`, and reuses its free pages.

Run [`vitehub agent invocations compact`](#compact-a-journal-file) once to rebuild such a file and set the mode. Later prunes then shrink it.

## Choose how storage failures affect a run

By default, a slow or unavailable store does not stop a run, because the journal is only history for the Console and CLI. Set `enforcement` to change this:

```ts fragment
const invocations = defineAgentInvocations({
  enforcement: 'strict',
  store,
})
```

| `enforcement` | When the store does not confirm a startup operation |
| --- | --- |
| `'best-effort'` (default) | The run starts. The journal retries in the background and logs one warning. |
| `'strict'` | The run does not start. |

Each store operation uses `storeTimeoutMs` (default 1,000 ms, range 1 to 60,000). A timeout, rejection, or missing result is not a confirmation.

A lazy store gets up to 10 seconds to open. If it cannot open, best-effort runs proceed and retry while the process stays alive, without waiting for those retries to return the result.

Before the Driver (the part that does the work) starts, a run needs the execution claim, the `running` state, and the first cancellation check. In best-effort mode, the journal retries `running` for up to 60 seconds and rereads cancellation every 10 seconds. A failed write never changes the run's result. A run still stops when the store reports another claim owner (it fails with `Could not persist the Invocation running state.`) or returns a cancellation request (it becomes `cancelled`).

For a custom `run` Driver, strict mode also needs the cancellation warning state before dispatch. Best-effort starts without it, and a remote `cancel()` can throw `AGENT_R0974` until that write succeeds.

::warning
Best-effort history can be missing or stale. Until a retry succeeds, a record can stay `pending` without `startedAt` or observations, and an unrecovered store may have no record at all. Keep product results in your own data. If the store does not answer, two runs with one run ID can both start. Use `'strict'` when the journal claim is your only duplicate guard.
::

Channel replay is always strict: `replayChannel()` and `dispatchChannelItems()` rely on the journal claim to avoid duplicate runs, and so does a Workflow worker that receives a replay claim. Other Workflow runs follow `enforcement`.

Live Channel webhooks do not rely on the journal. The route claims each delivery ID with `setIfNotExists()` in the State Adapter, and Chat SDK Channels such as Telegram skip repeated message IDs there. So a provider retry starts no second run, even in best-effort mode.

## Store invocations in a ViteHub Database

`invocations: 'database'` uses the Database adapter with defaults. For options such as retention, use it directly:

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { createDatabaseAgentInvocationStore } from 'vite-hub/agent/invocations/database'
import { defineAgentInvocations } from 'vite-hub/agent/server'

const invocations = defineAgentInvocations({
  store: createDatabaseAgentInvocationStore({
    database: 'default',
    maxAge: '30d',
    maxRecords: 10_000,
  }),
})

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  invocations,
})
```

The adapter looks up the named Database per operation. On local SQLite, hosted libSQL through Drizzle, and a native Cloudflare D1 binding, it creates the journal tables on first use. On [Postgres](#store-invocations-in-a-postgres-database), the Database migrations create them. It supports `maxAge` and `maxRecords`, but not `maxSize`, because the Database holds other tables. Set `database` to use another discovered Database. It does not open, close, or migrate an existing custom journal. On SQLite, libSQL, and D1 it applies the D1 rules, including the 1,000,000-byte observation cap and the 1,900,000-byte row budget. Postgres keeps the observation limits of the journal. See [D1 row limits](#store-invocations-in-cloudflare-d1) for truncation and rejected writes.

Use the direct SQLite adapter when the journal has its own URL, the [`d1` adapter](#store-invocations-in-cloudflare-d1) when the Agent gets a D1 binding, and the Database adapter, the portable choice, when the host already selects the Database.

### Store invocations in a Postgres Database

On a Postgres Database, the adapter uses three tables, and shared resumable web chat streams use two more. It works with each Postgres driver of a Database: postgres.js, `driver: 'node-postgres'`, and `driver: 'pglite'` in development.

| Table | Content |
| --- | --- |
| `vitehub_agent_invocations` | One row for each Invocation: the record and its summary as JSON text, the status, Agent name, and other columns that lists filter on, a revision, the claim of the run that owns it (`claim_id`, `claim_token`, `claim_expires_at`), and the claim IDs that another claim replaced (`superseded_claim_ids`). |
| `vitehub_agent_invocations_observations` | The observations that a running Invocation appends, one row each. When the Invocation ends, the store moves them into its record and deletes the rows. Deleting an Invocation deletes its rows. |
| `vitehub_agent_invocations_steps` | The [step log](#continue-an-interrupted-workflow-turn) of a running turn, one row for each step, when the journal sets `stepLog`. The store deletes the rows when the Invocation ends, and with the Invocation. |
| `vitehub_agent_chat_streams` and `vitehub_agent_chat_stream_chunks` | The streams of web chat routes with [`resumable.scope: 'shared'`](/docs/ui/web-chat#resume-a-web-chat): one row for each stream, and its bytes as chunk rows. |

The store does not create these tables, because the Database user can lack the `CREATE` privilege. ViteHub adds them to the schema of the target Database, the Database of `agent.invocations` or `default`, when that Database uses Postgres. The default journal of a Node build uses separate tables, `vitehub_default_agent_invocations` and `vitehub_default_agent_invocations_observations`, in the `default` Database. It keeps no step log, so it has no steps table. Its retention policy does not prune explicit journals. Write and apply their migration with the other tables:

```sh
pnpm vitehub database generate
pnpm vitehub database migrate
```

- Claims expire by the database clock, `now()`. Instances with different clocks agree on who owns an Invocation, and a stale owner cannot write after another instance takes over.
- Each update locks its record row in a transaction, so concurrent appends from several instances keep every observation.
- `maxAge` and `maxRecords` delete only terminal records. Retention skips a record that another transaction writes and deletes it on a later prune.
- `maxSize` is not supported, and `migrate` has no effect.
- For another Database, or another `tablePrefix`, add the tables yourself with `postgresAgentInvocationTables()` from `vite-hub/agent/invocations/postgres`, and pass the same `tablePrefix` to `createDatabaseAgentInvocationStore()`. On Postgres, the prefix has at most 25 lowercase letters, digits, and underscores, and does not start with a digit. Another prefix fails with `AGENT_R0910`:

```ts [server/databases/default.ts]
import { defineDatabase } from 'vite-hub/database'
import { postgresAgentInvocationTables } from 'vite-hub/agent/invocations/postgres'

const journal = postgresAgentInvocationTables({ tablePrefix: 'support_' })

export default defineDatabase({
  dialect: 'postgresql',
  schema: {
    supportInvocations: journal.invocations,
    supportInvocationObservations: journal.observations,
  },
})
```

#### AGENT_INVOCATION_POSTGRES_TABLES_MISSING: Postgres journal tables are missing

The first journal operation fails with `AGENT_INVOCATION_POSTGRES_TABLES_MISSING` when a table does not exist. The error names the tables. Run `vitehub database generate` and `vitehub database migrate`, or add `postgresAgentInvocationTables()` to the schema of the Database that the store uses.

The steps table is optional, so a Database that was migrated before the table existed keeps its journal. Without the table, a turn with `stepLog` logs one warning and runs without a step log. Run the two commands again to add it.

#### AGENT_INVOCATIONS_POSTGRES_DRIVER_UNSUPPORTED: the Postgres client is not supported

A journal operation fails with `AGENT_INVOCATIONS_POSTGRES_DRIVER_UNSUPPORTED` when the Postgres Database has a client other than postgres.js, a node-postgres Pool, or PGlite. The journal does not fall back to SQLite calls. Run the Database on one of these drivers, or keep Agent Invocations in another Database.

## Delete or prune records

To delete or prune terminal records:

```ts fragment
await invocations.delete(invocationId) // 'deleted' | 'not-found' | 'not-terminal'
await invocations.prune({ olderThanMs: 7 * 24 * 60 * 60 * 1000, dryRun: true })
await invocations.prune() // applies the store's maxAge, maxRecords, and maxSize now
```

`delete(id)` skips pending and running records and returns `'deleted'`, `'not-found'`, or `'not-terminal'`. It removes the record and its claim.

`prune()` returns `{ dryRun, ids, size? }`. With `olderThanMs`, it selects terminal records last updated before the cutoff. The age must be a non-negative safe integer within JavaScript's Date range, or it fails with `AGENT_R0929`. Without it, the store's retention applies. With `maxSize`, prune also applies that limit and returns `size: { beforeBytes, afterBytes, budgetBytes }`. `dryRun: true` only lists IDs: SQLite size pruning rolls back a transaction, and D1 only selects.

The SQLite, D1, Postgres, and memory stores support both operations. Custom stores need `store.delete()` and `store.prune()`. Your app owns retention of files that a Capability (a tool or behavior add-on) writes to Blob storage, because they are not keyed by the journal record.

## Delete the records of a user

When a user deletes the account with Auth [`deleteAccount`](/docs/auth/configure#let-users-delete-their-account), ViteHub deletes the Invocation records of that user. It does this in the app-wide journal and in the journal of each Agent. You can also call it yourself:

```ts fragment
const ids = await invocations.deleteUser(userId)
```

- A record belongs to a user through `authUserId`. The journal sets it when the Invoker is an `authUser`, or when `invoker.meta.authUserId` names the user. Other Invokers, such as a chat platform user or a tenant, own no record here.
- `deleteUser()` deletes pending and running records too, with their claims and step logs. Agent signals cancellation in this process immediately and in another process at the next claim renewal. A custom `run` Driver must honor `input.abortSignal` to stop. A late result does not restore the record.
- A turn that still waits in a hosted Workflow has no `authUserId` yet. `deleteUser()` does not find it, and the turn runs later and keeps its record. After it finishes, call `deleteUser()` again.
- Records written before ViteHub stored `authUserId` have no owner, so `deleteUser()` cannot find them. Delete them with `prune()`.
- A custom store needs `store.deleteUser(userId)`, which returns the deleted IDs. Without it, `deleteUser()` fails with `AGENT_R0932`, and Auth keeps the account.
- The app owns the stores of the [memory Capability](/docs/agents/capabilities/memory). Delete their entries in the Auth `beforeDelete` callback.
- Chat transcripts are keyed by the chat platform user, not by the Auth user, so they stay.

## Rerun a recorded prompt

To run a finished Invocation again, read its recorded prompt:

```ts fragment
import { agentInvocationRerunInput, runAgent } from 'vite-hub/agent'

const record = await invocations.get(invocationId)
const input = record ? agentInvocationRerunInput(record) : undefined
if (input?.available) {
  const [error] = await runAgent(agent, {
    prompt: input.prompt,
    ...(input.invokerProfileId ? { context: { invokerProfileId: input.invokerProfileId } } : {}),
  }, { runtimeContext })
  if (error) throw error
}
```

When the record cannot reproduce its input, the result has `available: false` and a `reason`:

| Reason | Input that cannot be reproduced |
| --- | --- |
| `invocation-not-terminal` | The record is pending or running. |
| `input-not-captured` | The prompt was not retained. |
| `replay-metadata-unavailable` | Replay metadata is missing or incomplete. |
| `input-has-invoker` | A direct Invoker identity, or a resolver-derived Invoker without a selected Invoker Profile. |
| `input-has-data` | Structured input. |
| `input-has-options` | Call options. |
| `input-has-messages` | A singular Message or prior Messages. |
| `input-redacted` | Changed input or Invoker Profile replay metadata. |
| `input-truncated` | A bounded prompt. |
| `input-has-context` | Direct context beyond an Invoker Profile selection. |
| `input-has-run-metadata` | Runtime run metadata beyond the run ID. |
| `input-has-timeout` | A timeout. |
| `input-has-dry-run` | Dry-run mode. |
| `input-has-abort-signal` | A caller-provided cancellation signal. |
| `input-prompt-changed` | A Capability or input hook changed the prompt. |

The journal keeps `input.prompt` only when `metadataContent` or `content: 'content'` includes it. An Invoker Profile (a saved run identity) is resolved again when the new Invocation starts. `invokerProfileId` holds the profile ID from the start observation, even if a resolver changed the identity. Direct identities, structured input, and call options are not replayed. [Channel history replay](/docs/channels/replay#replay-channel-history) is different: it uses Channel item identities and strict claims.

## Choose what to retain

A journal keeps only metadata by default.

- `configuration: 'content'` keeps resolved instructions and tool descriptions and schemas, apart from other trace content. The default is `'metadata'`. The default Agent journal turns it on. Older records cannot get it back. It follows the observation limits and marks truncated values.
- `content: 'content'` keeps prompts, messages, reasoning, tool inputs and outputs, and result text. Set it only when your app must keep them.
- [`stepLog: true`](#continue-an-interrupted-workflow-turn) keeps the model responses and the tool outputs of a Workflow turn or an inline Chat turn while the turn runs. `content` and `redact` do not change these steps. The store deletes them when the Invocation ends.

::warning
`content: 'content'` puts sensitive model content in a durable store, and `stepLog` does too while a turn runs. Give the store the same access control, retention, and encryption as the source data.
::

## Redact stored evidence

`redact` rewrites or drops an observation before the store gets it. `redactError` rewrites a failed record's error:

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { createDatabaseAgentInvocationStore } from 'vite-hub/agent/invocations/database'
import { defineAgentInvocations } from 'vite-hub/agent/server'

const invocations = defineAgentInvocations({
  store: createDatabaseAgentInvocationStore(),
  redact(observation) {
    if (observation.name === 'agent.tool.result') return undefined
    const { 'tool.input': _input, ...attributes } = observation.attributes ?? {}
    return { ...observation, attributes }
  },
  redactError: error => ({ message: error.message, name: error.name }),
})

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  invocations,
})
```

`redact` runs after the content policy and before size limits, on streamed and persisted observations and `appendObservation()` evidence. Return `undefined` to drop it. If `redactError` returns `undefined`, the record stays `failed` with no error details. Both hooks are synchronous.

## Inspect retained records

The journal records pending, running, completed, failed, and cancelled states, with bounded metadata and observations. Failed records keep bounded `cause` and `AggregateError.errors` trees, status and code fields, and public ViteHub error details.

`invocations.list()` returns paged summaries with a cursor. `invocations.get(id)` reads one record. `invocations.getByRunId(runId, agentName?)` reads by source run ID. Pass the name for a named Agent, because it is part of the durable identity.

Trace write failures do not change the result. With `enforcement: 'strict'`, a rejected, missing, or timed-out first cancellation check fails startup with `AGENT_R0973`. See [Choose how storage failures affect a run](#choose-how-storage-failures-affect-a-run).

`triggeredBy` filters summaries by the person label in `annotations.triggeredBy`, matching the trimmed label exactly. It combines with Agent, Capability, status, and text filters:

```ts fragment
const people = await invocations.listTriggeredBy('support')
const page = await invocations.list({
  agentName: 'support',
  triggeredBy: 'Alex',
  limit: 50,
})
const nextPage = page.cursor
  ? await invocations.list({
      agentName: 'support',
      triggeredBy: 'Alex',
      limit: 50,
      cursor: page.cursor,
    })
  : undefined
```

`listTriggeredBy(agentName?)` returns sorted, distinct, trimmed, non-empty labels, across all Agents without a name. Records without a label do not match a non-empty filter, and a blank filter is ignored. Keep the same filters when you follow a cursor. A custom store can implement `listTriggeredBy()`; otherwise the wrapper pages through summaries.

## Bound observation storage

Set limits for long traces with `observations`:

```ts
import { createLibsqlAgentInvocationStore } from 'vite-hub/agent/invocations'
import { defineAgentInvocations } from 'vite-hub/agent/server'

const invocations = defineAgentInvocations({
  content: 'content',
  observations: {
    maxCount: 512,
    maxStringLength: 256 * 1024,
    maxBytes: 2 * 1024 * 1024,
    flushTimeoutMs: 10_000,
  },
  store: createLibsqlAgentInvocationStore({ url: 'file:./.data/invocations.db' }),
})
```

| Option | Default | Maximum |
| --- | --- | --- |
| `maxCount` | 32,768 observations | 32,768 observations |
| `maxStringLength` | 65,536 UTF-16 code units of content strings per observation value budget | 1,048,576 code units |
| `maxBytes` | 16 MiB of serialized observation data | 64 MiB |
| `flushTimeoutMs` | 1 second finish drain | 60 seconds |

The byte limit counts the UTF-8 observations array after privacy filtering, not provider output, the live trace log, or process memory. A resumed record keeps its limits.

At a limit, the journal marks `observationsTruncated` and keeps lifecycle outcomes before ordinary observations, stripping large outcome content if needed. A shortened or dropped value adds `vitehub.observation.truncated: true` and the attribute names in `vitehub.observation.truncatedAttributes`. Metadata strings keep 512 characters, and `agent.run.id` the content string limit. When an input history loses only part data it does not show, such as a deeply nested part field, the list names `input.messages.parts` instead of `input.messages`.

The input history has its own budget of 256 messages and four times the content string limit. The journal fills it from the newest message back and keeps each message whole, so the messages next to the trigger survive. When older messages do not fit, it leaves them out and records `input.messages.omitted` and `input.messages.total`. `input.trigger.message` keeps the message that started the run, whole: the message with the run's `messageId`, else the last user message.

`flushTimeoutMs` sets how long finish waits for queued observations. A longer drain helps a long queue of working writes, not an unavailable store.

An operation slower than `storeTimeoutMs` (default one second, maximum 60) counts as unconfirmed, even if it lands later. In `strict` mode, an unconfirmed running transition stops the Invocation before the Driver starts. `best-effort` starts it and retries. Raise the limit for a distant store, such as a D1 primary in another region:

```ts
import { createDatabaseAgentInvocationStore } from 'vite-hub/agent/invocations/database'
import { defineAgentInvocations } from 'vite-hub/agent/server'

const invocations = defineAgentInvocations({
  store: createDatabaseAgentInvocationStore(),
  storeTimeoutMs: 10_000,
})
```

A store that connects on first use, such as one that loads its database client and creates its tables, can implement `open()`. The journal calls it once before its first operation and waits up to 10 seconds for it, outside `storeTimeoutMs`, so a slow cold start does not make the first operation unconfirmed. Concurrent callers share the underlying open, even after a wait times out. Only a rejected open is retried. The libSQL store and the default Agent journal implement it.

## Inspect and maintain from the CLI

Inspect the [default journal](#use-the-default-journal) of the project from the terminal:

```sh
vitehub agent invocations list --status running
vitehub agent invocations get INVOCATION_ID
vitehub agent invocations tail INVOCATION_ID
```

Without `--url`, the CLI uses the dev server of this project, found in `.vitehub/dev-server.json`, as every `vitehub` command does, and reads through its Console. When no dev server runs, `list`, `get`, `tail`, `export`, and `wait-idle` read the journal from the Postgres `default` Database when the [default journal](#use-the-default-journal) is there. They find its URL in the app config and the environment, as the server does, and load the app's Postgres driver. Otherwise the CLI fails with `AGENT_INVOCATIONS_NO_DEV_SERVER`: start the dev server, pass `--url`, or read the journal file with `--database`. `VITEHUB_AGENT_INVOCATIONS_URL` still names an invocation endpoint. An explicitly configured `VITEHUB_AGENT_INVOCATIONS_DATABASE_URL` selects a local journal file instead of dev server discovery. Use `--json` for scripts. `vitehub agent invocations cancel INVOCATION_ID` cancels inside the Nitro runtime of a Vite + Nitro Development Server. With `--url` and the app URL, such as `https://app.example.com` or `http://localhost:3000`, `list`, `get`, `tail`, and `cancel` use that app's Console, as every `vitehub` command does.

See [Cancel an Agent Invocation](/docs/cli/agents#cancel-an-agent-invocation) and [Inspect and cancel on a deployed app](/docs/cli/agents#inspect-and-cancel-on-a-deployed-app).

Before a rollout, wait until nothing is pending or running, so the restart interrupts no work:

```sh
vitehub agent invocations wait-idle --url https://app.example.com --timeout 30m
```

`wait-idle` reads the same target as `list` and prints what it waits on. It exits 0 when idle, or 1 when `--timeout` (default `30m`) passes first. A crashed process can leave a record running, so a record not updated for `--stale-after` (default `2h`) is reported but does not block. `--interval` sets polling (default `5s`), `--agent` limits it to one Agent, and `--json` prints one `invocations.waiting`, `invocations.idle`, or `invocations.timeout` event per line.

Export Invocations as JSON Lines for offline analysis or evals:

```sh
vitehub agent invocations export --url https://app.example.com --origin webhook --since 7d > invocations.jsonl
```

`export` reads the same target as `list` and prints one line per Invocation, oldest first: the record without observations, plus `prompt` and `runId` from `agent.invocation.start`, `final` (the final assistant text), and `deliveries`, each `agent.channel.delivery.effect` with its `channel`, `kind`, `intent`, `content`, and `skipped` reason. `--status`, `--origin`, and `--agent` select records. `--since` takes an age such as `7d` or a date such as `2026-10-01`. `--observations` adds every observation. Fields appear only if the journal kept them, so content settings decide whether `prompt`, `final`, and delivery content appear.

`--activity` adds a compact trace of what the Agent did, so you can see which tools ran, which failed, and where tokens went without the full observations:

```sh
vitehub agent invocations export --database /data/agent-invocations.sqlite --since 7d --activity > activity.jsonl
```

Each line then has `activity`, an array in observation order. Every entry has `at` (the time of its first observation) and `kind`:

| `kind` | Fields |
| --- | --- |
| `tool` | `id`, `name`, `title`, `status` (`running`, `completed`, or `failed`), `input`, `paths`, `exitCode`, `error`, `durationMs`, `outputBytes`, `output` |
| `message` | `phase` (`commentary` or `final`), `text` |
| `reasoning` | `text`, the reasoning summary that a provider Driver such as Codex streams |
| `usage` | `inputTokens`, `outputTokens`, `cachedInputTokens`, `reasoningTokens`, `totalTokens`, `costUsd`, `model`, `provider` |
| `approval` | `id`, `name`, `approved`, `reason` |
| `error` | `message`, `recoverable` |

One `tool` entry joins the start, the streamed output, and the result of one call. `input` is the command for a shell call, without the `bash -lc` wrapper, or the input as JSON. `paths` lists the files of a file change. A call with a non-zero `exitCode` is `failed`. `outputBytes` is the UTF-8 size of the output that the journal kept. `output` appears only for a failed call. A `usage` entry is one token usage update, so a model Driver reports one per model step and Codex one per update.

The export bounds each trace:

- `input`, `title`, `text`, `error`, `message`, and `reason` keep their first 1,000 characters and end with `…[+N chars]`.
- `output` keeps the last 2,000 characters and starts with `[N chars+]…`.
- A trace keeps its first 1,000 entries. `activityOmitted` counts the others.

`recordTruncated: true` marks an entry whose content the journal shortened when it recorded it. `contentOmitted` lists `tool.input` or `tool.output` when the journal content policy did not keep them, so `input`, `exitCode`, and `outputBytes` can be absent. The trace has no per-tool token counts, because Drivers report usage per model step, not per tool call.

Add up the token use and cost of the Invocations that ended:

```sh
vitehub agent invocations usage --database /data/agent-invocations.sqlite --window 7d --agent support
```

With `--database`, SQLite groups and adds up the rows in one query and creates no table. A search reads matching metadata first. Unusually large or precise prices require a separate read of usage evidence to keep the totals exact. With `--url`, the app adds up its own journal the same way, through the `invocations.usage` operation. Other journals, such as the dev server and Postgres, use `summarizeAgentUsage()` from `@vite-hub/agent/usage`. Each path gives the Console's totals, including nested calls. `--window` takes `24h`, `7d`, `14d`, `30d` (the default), or `90d`. `--status` takes `completed`, `failed`, or `cancelled`. `--search` keeps Invocations whose id, title, or Agent name has the text. `--json` prints the whole summary, with buckets, models, and the most expensive runs.

`delete` and `prune` open a SQLite or libSQL journal directly:

```sh
vitehub agent invocations delete INVOCATION_ID
vitehub agent invocations prune --older-than 30d --dry-run --json
vitehub agent invocations prune --database file:./.data/invocations.db --older-than 12h
vitehub agent invocations prune --database /data/agent-invocations.sqlite --max-size 30% --dry-run
vitehub agent invocations prune --max-records 1000 --max-size 2GB
```

- Without `--database` or `VITEHUB_AGENT_INVOCATIONS_DATABASE_URL`, the CLI uses `agent-invocations.sqlite` next to a `file:` Agent State URL if it can read that URL from the config. Otherwise it uses `.vitehub/data/agent-invocations.sqlite` in the project root.
- The CLI does not run the config. It needs `vite` and a literal `host: 'node'` and State URL, in the exported Vite `plugins` array or under Nuxt's `vitehub` key. If the config computes these options, has overrides such as Nuxt module options, or sets `dataDir`, pass the journal file with `--database`. The `agent-invocations` line of the boot Durability report shows the file the server uses.
- Set `VITEHUB_AGENT_INVOCATIONS_DATABASE_AUTH_TOKEN` for an authenticated libSQL endpoint.
- Durations accept `ms`, `s`, `m`, `h`, `d`, and `w`. `--older-than` defaults to `30d`.
- With `--max-size` or `--max-records`, prune removes the oldest terminal records first, and `--older-than` applies only if passed.
- `--max-size` takes the same values as `maxSize` and prints live data before and after, and the budget.
- Use `--table-prefix` when the store sets `tablePrefix`.
- They refuse a missing file and never print URL credentials or tokens.
- For D1, call `invocations.prune()` from a Worker. For Postgres, call it from the server.

## Compact a journal file

A journal file created before the adapter set `auto_vacuum = INCREMENTAL` keeps its largest size. Run `compact` once to rebuild it with `VACUUM` and set the mode:

```sh
vitehub agent invocations compact --database /data/agent-invocations.sqlite --dry-run
vitehub agent invocations compact --database /data/agent-invocations.sqlite --json
```

`compact` measures the file, WAL, page count, free pages, and `auto_vacuum` mode, then runs `PRAGMA auto_vacuum = INCREMENTAL`, `VACUUM`, and `PRAGMA wal_checkpoint(TRUNCATE)`. It prints the size before and after, reclaimed bytes, and the new mode. `--dry-run` prints the measurements, projected size, and free space check without changes, and exits 1 when compact would refuse. Prune first, so the rebuilt file holds only what you keep.

- Only a local SQLite file works. A remote libSQL URL or in-memory database fails with `AGENT_INVOCATIONS_COMPACT_FILE_REQUIRED`.
- `VACUUM` writes a copy of the live data to the SQLite temporary directory, then a journal or WAL of about the same size next to the database. Compact refuses when a volume lacks 1.1 times the live data per file, plus the current WAL, counting both files on a shared volume. Set `SQLITE_TMPDIR` to put the copy elsewhere.
- `VACUUM` holds the write lock until done, so server writes wait up to 5 seconds and then fail. Stop the server or run it when quiet. If another process holds the lock over 5 seconds, compact fails without changes.

`--database` reads another SQLite journal file in the same way, for example inside a running container:

```sh
vitehub agent invocations list --database /data/agent-invocations.sqlite --status running
vitehub agent invocations get INVOCATION_ID --database /data/agent-invocations.sqlite --json
```

It opens the file read-only with `node:sqlite` and never migrates or writes it, so the app can keep writing. It reads observations from the record and from the running-record table. It takes a path or `file:` URL, refuses remote libSQL (use `--url`), and honors `--table-prefix`. `cancel` still needs the running app. Without `node:sqlite`, it says so and exits 1.

## Host recovery limits

A Workflow is a durable runner that can retry steps after a crash. Journals also keep failures and cancellation during Workflow preparation, before provider dispatch. Fresh manual starts get distinct Invocation IDs. Durable Channel deliveries keep their run ID across preparation attempts.

Cloudflare and OpenWorkflow create the journal after durable recovery dispatch, and reconcile failures after the generated Agent module loads but before the handler starts. If that module cannot load, the store is unavailable: use Workflow inspection.

Each Agent turn on Cloudflare Workflows or OpenWorkflow starts two Workflow runs: the turn, and a recovery run named `vitehub-agent-invocation-recovery-<workflow>`. The recovery run reads the turn run until it ends, then writes the same final status to the journal record. The turn writes its own outcome when its handler returns or throws. But when the process stops and the provider fails the run after its last retry, or a run is cancelled or terminated from outside, no turn code runs, and only the recovery run can close the record. ViteHub starts the recovery run right after the provider accepts the turn, and creates the journal record only after that, so no record exists without a run that can close it. The recovery run cannot be skipped when a turn ends normally, because it must exist before anyone knows how the turn ends.

The recovery run first reads 10 seconds after the turn starts, then 30 seconds later, then every minute for one hour, then every 30 minutes, for up to one day. The reads are few because Cloudflare counts Workflow steps per day. After a normal turn it ends at its next read. When the provider fails a run that could not write its own outcome, the record closes at that read too: at most 30 seconds later in the first 40 seconds, then at most one minute later in the first hour. Count two runs per turn when you size the OpenWorkflow worker concurrency. In `vitehub workflow` output and `useWorkflow(name).get()`, the recovery run is a normal run; its result is empty.

An Agent turn on a Workflow runs its Driver at most once. When the process stops during the Driver, the provider retries the run, but the retry finds the record `running` and does not start the Driver again, because a second run could repeat model calls and tool side effects. This is true when the claim of the stopped attempt has expired too. The retry fails with `AGENT_INVOCATION_DRIVER_INTERRUPTED`, and the Workflow run and the journal record show `failed`. Further attempts of that run also fail before dispatch, even when error redaction removes the stored diagnostic. A retry of a turn that never reached `running` still starts the Driver. To try again, start a new turn, or set [`stepLog`](#continue-an-interrupted-workflow-turn) and the retry of a model Driver continues the turn.

For the same reason, a Workflow attempt starts the Driver only after the journal writes `running`. When that write fails, the attempt fails before the Driver and the record stays `pending`, so the Workflow retry can start the Driver. When the Workflow has no retries left, the recovery Workflow records `failed`.

On Vercel, Agents do not run as native Workflow runs, because Vercel's deterministic native Workflow bundle cannot embed arbitrary handlers. A turn runs in one of two ways.

**Queue.** When [Queue](/docs/queue/get-started) is on and all function instances share the Invocation store of the Agent, each Workflow turn travels as one message of a queue named `vitehub/agent-turns`. The build adds the queue and its consumer function. The function that accepts the turn sends the message and writes a `pending` record, and the consumer runs the turn. The run reports `mode: "queue"`. The turn of a [Channel replay](#choose-how-storage-failures-affect-a-run) also travels on the queue: the function that replays the item sends its journal claim in the message, the consumer takes the claim before it runs the turn, and the replay reports the item as `started`. When the send fails, the function sends the message again with the same idempotency key, at most three sends in total, unless the error has `retryable: false`. When no send succeeds, the caller gets the error and the record of the turn is `failed`, so a message that did arrive does not run the turn.

Before sending the turn, the host schedules a second message for 25 hours later. It contains only identifiers. If the first message expires or uses all its attempts, this check marks an unfinished turn as failed once its claim is free. The check needs access to the same Agent and journal. Both messages count toward Queue usage.

When the consumer function stops during a turn, Vercel delivers the message again, about one minute later. The new delivery continues the turn from its [step log](#continue-an-interrupted-workflow-turn) when the Agent sets `stepLog: true`. Without a step log, it ends the turn `failed` with `AGENT_INVOCATION_DRIVER_INTERRUPTED`. Vercel delivers a message at most four times, and the fourth delivery does not continue an interrupted turn: it ends the turn `failed`. A delivery of a turn that already ended does nothing. A delivery that arrives while another delivery still runs the turn fails at once with `AGENT_INVOCATION_CLAIM_CONFLICT` and does not call the model. Vercel delivers the message again two minutes later, and this delivery counts as one of the four.

For a turn on the queue, `inspect()` and `cancel()` use the journal record, because no Workflow run exists. `inspect()` returns the status and the error of the turn. For a completed turn, it also returns an `output` with the final `text`, or with the structured `output`, when the journal keeps the result. The default Agent journal keeps it, and a journal of `defineAgentInvocations()` keeps it with `content: 'content'`: see [Choose what to retain](#choose-what-to-retain). The output has no other part of the run result, such as `usage`.

D1, a Database store, remote libSQL, and a custom store are shared. A local SQLite file, which includes the default journal, and the memory store belong to one instance, so a turn with these stores does not use the queue.

**Inline.** Without Queue, or with a store of one instance, the turn runs in the function that accepted it, and it stops when that function stops. An accepted run starts its journal in the Agent worker, with bounded recovery inside the active execution. Vercel has no lifecycle hook that guarantees recovery after the execution settles, so treat this journal as best-effort. A synchronous start rejection is still recorded as failed. Run inspection reports `mode: "inline"`. A production build without Queue reports the hint `VITE_HUB_AGENT_TURN_QUEUE_OFF` for each Agent, and with Queue, a production function warns one time for each Agent that has a store of one instance.

### Continue an interrupted Workflow turn

Set `stepLog: true`, and a Workflow retry continues an interrupted turn of a model Driver from its last finished step:

```ts fragment
const invocations = defineAgentInvocations({
  stepLog: true,
  store,
})
```

On an Agent with a built-in store, use the object form: `invocations: { store: 'database', stepLog: true }`.

While the turn runs, the journal writes a step to the store for each model call that returned, and for the start and the end of each tool call. When the process stops, the provider retries the run. The retry reads the steps and starts the loop again, and each call of the stopped attempt gets this result:

| Call in the stopped attempt | In the retry |
| --- | --- |
| A model call that returned | Does not run. The loop gets the recorded response. |
| A tool call that returned or failed | Does not run. The loop gets the recorded output or error. |
| A tool call that started and did not end, on a tool with `replay: 'safe'` | Runs again. |
| A tool call that started and did not end, on any other tool | Does not run. The model gets `AGENT_TOOL_CALL_INTERRUPTED` as the error of the call, and decides what to do next. |
| A model call that did not return | Runs again. |

After the last recorded step, the turn continues with live calls.

`replay` is a field of a tool. Set `replay: 'safe'` only when a second run with the same input does no harm, such as a search or another read:

```ts fragment
const searchTicketsTool = {
  name: 'searchTickets',
  description: 'Search support tickets by query.',
  inputSchema: searchTicketsInput,
  replay: 'safe',
  execute: async input => searchTickets(input.query),
}
```

The default is `'never'`. These tools are `'safe'` without a setting:

- Console Operations with `kind: 'read'`.
- A tool of an [`mcp()`](/docs/agents/capabilities/mcp) server that the server lists with the annotation `readOnlyHint: true` or `idempotentHint: true`. These hints are a claim of the server, and ViteHub does not check them. To set the policy of one tool yourself, use `replay` in [`toolOverrides`](/docs/agents/capabilities/mcp); it wins over the hints.
- The tools of a built-in Capability that only read: `web_search`, `web_read`, `kv_read`, `blob_read`, `db_schema`, `memory_search`, `memory_read`, `gmail_search`, `gmail_read`, `page_snapshot`, `page_query`, and the `i18n_*`, `content_*`, and `forge_*` tools that read or list.

A built-in tool that writes, sends, or runs a command keeps the default. `db_query` keeps the default because a `SELECT` can call a function with side effects. The tools of `fetch()` and `openapi()` and the Git `shell` tool also keep the default.

Know these limits before you set `stepLog`:

- **Model Drivers on a Workflow or in an inline Chat turn.** An [inline Chat turn](#continue-an-interrupted-inline-chat-turn) has its own limits. Other inline turns, such as `runAgent()` in a route or a Schedule, keep no step log. Codex, Claude Code, and function Drivers keep none.
- **Explicit journals only.** The default journal keeps no step log. Set `invocations` on the Agent.
- **Stores.** The memory, libSQL, D1, and Database stores keep steps. With a custom store that has no `putStep()` and `getSteps()`, `defineAgentInvocations()` throws `AGENT_INVOCATION_STEP_LOG_UNSUPPORTED`.
- **Only a `running` record continues.** When the record already ended, for example because the recovery run closed it, the retry does not start the Driver.
- **An interrupted call can still be in progress.** An expired claim does not prove that the stopped attempt is dead. The store rejects its later steps, so it stops when its next model call returns. But a tool call that it already started can finish after the retry reported it as interrupted.
- **An unconfirmed step stops the turn.** A model response, or the start of a `'never'` tool call, that the store does not confirm fails the turn with `AGENT_INVOCATION_STORE_UNCONFIRMED`, for each value of `enforcement`. A step that was not recorded could run a second time. When the store did not open or refuses the first step, the turn logs one warning and runs without a step log. If the first write times out after `storeTimeoutMs` or the store loses the connection before it confirms the write, the turn fails before the model runs. The store could still have saved the step.
- **Large steps.** A step of more than 1,048,576 UTF-8 bytes is not stored. The turn continues without a step log, and a retry fails with `AGENT_INVOCATION_DRIVER_INTERRUPTED`.
- **After the last step.** A retry of an attempt that stopped after its last model step ends the turn from the log. It calls no model and runs no tool, and the record ends `completed` with the recorded text, tool results, and usage. The log holds only the loop. The work after the loop runs in the retry also when the stopped attempt did it, such as a correction call for a structured output, the `workspaceFallback` answer, a Channel delivery, and the `agent:finish` hook.
- **Approval.** An interrupted `'safe'` call that needs approval asks for approval again.
- **A changed Agent.** The first step of the log holds a fingerprint of the model and of the name and input schema of each tool. When a deploy between the two attempts changes one of them, the retry does not continue and fails with `AGENT_INVOCATION_DRIVER_INTERRUPTED`, because a recorded tool call can be invalid for the new tools. The result is the same when the tool list is different in each attempt, for example when an MCP server adds a tool. The fingerprint does not cover the instructions, the description or the code of a tool, or the `execution` settings of the Driver. After a change of these, the turn continues with the recorded steps and the new definition. A log that an earlier ViteHub version wrote has no fingerprint, and its retry continues too.

### Continue an interrupted inline Chat turn

With `stepLog: true`, an inline Chat turn of a model Driver keeps a step log too. When a persistent server stops during the turn, the next process [retries the message once](#recover-interrupted-invocations). The recovery at the start of that process reads the steps of the interrupted turn before it marks the record `failed`. The retry is a new Invocation. It gets these steps and continues after them, and each call of the stopped turn gets the result of the table above. The store deletes the steps when the retry ends.

A [shutdown](/docs/agents/process-hosts) that interrupts an inline Chat turn keeps its record `running` when the turn has recorded steps and the next process retries the message. The next process then handles the turn as it handles a turn of a crashed process, so the record ends `failed`, not `cancelled`. A tool call that fails after the shutdown aborted the turn gets no recorded end, and the retry handles it as a call that did not end. A turn without recorded steps ends `cancelled`, as it does without `stepLog`.

The limits of a Workflow turn apply, with these differences:

- **Only the recovery at start continues a turn.** Before it marks the Invocation `failed`, recovery saves the steps in the interrupted Chat record in State. The instance that claims the retry reads them there. When the [sweep](#recover-interrupted-invocations) of another instance fails the record first, the store deletes the steps, and the retry starts the turn from zero.
- **A log that cannot continue.** When the turn stopped before its first step, or the log is not complete, for example after a large step, the retry starts the turn from zero, as it does without `stepLog`. A Workflow retry fails in this case.
- **A changed Agent.** When the fingerprint of the new process is different, the retry fails with `AGENT_INVOCATION_DRIVER_INTERRUPTED`, as a Workflow retry does.
- **One retry.** A retry that stops too is not retried. The store deletes its steps.
- **The retry note.** The message of the retry still starts with a note that tells the model about the interruption. The recorded steps come after it.

## Store invocations in Cloudflare D1

Use the D1 adapter when the app has a D1 database. The binding resolves per operation, so the Agent needs no request bindings at module load. `useDatabaseBinding()` returns the D1 binding of a [ViteHub Database](/docs/database/server-api#pass-the-d1-binding-to-other-code):

```ts [server/invocations.ts]
import { createD1AgentInvocationStore } from 'vite-hub/agent/invocations'
import { defineAgentInvocations } from 'vite-hub/agent/server'
import { useDatabaseBinding } from 'vite-hub/database/cloudflare'

export const invocations = defineAgentInvocations({
  store: createD1AgentInvocationStore({
    database: () => useDatabaseBinding('default'),
    migrate: false,
    maxAge: '30d',
    maxRecords: 10_000,
  }),
})
```

With `cloudflare.readReplication`, `useDatabaseBinding()` returns a new D1 session for each request. The store's automatic setup runs once per database object, so leaving it enabled would run schema writes on the primary in every request. The example sets `migrate: false`; apply the schema with your deployment migrations before serving requests.

Print the schema statements with `d1AgentInvocationSchema()` and apply them to the D1 database:

```ts [scripts/invocation-schema.ts]
import { d1AgentInvocationSchema } from 'vite-hub/agent/invocations'

console.log(d1AgentInvocationSchema().join(';\n') + ';')
```

When you upgrade with `migrate: false`, apply the statements again.

When using a stable D1 binding without request sessions, you can omit `migrate: false` to create the table and indexes on first use of each binding in a Worker isolate. The statements use `CREATE ... IF NOT EXISTS`, so concurrent isolates and existing tables are safe. A failed creation is retried on the next operation.

`tablePrefix` defaults to `vitehub_agent_`. Pass the same prefix to the schema function and the store. The table is outside your Drizzle schema, so `vitehub database generate` ignores it. The schema is new and ViteHub-owned. It does not convert a custom journal or libSQL tables, so keep an old journal until you migrate it.

- D1 batches make creation and retention atomic.
- Conditional updates retry when another Worker changes the record, so concurrent observations survive.
- Claims use the database clock and fence updates after ownership changes.
- After 32 write conflicts, an update rejects instead of overwriting.
- Retention defaults and observation deduplication match libSQL.
- `maxSize` fails with `AGENT_R0911`, because D1 reports whole-database size. Use `maxAge` and `maxRecords`.
- It supports Agent, Capability, triggering-person, status, and text filters, `listTriggeredBy()`, summaries without observations, and `get(id, { observationNames, afterSequence })`.

[D1 limits a row to 2 MB](https://developers.cloudflare.com/d1/platform/limits/), so the adapter caps observations at 1,000,000 UTF-8 bytes, shown in `observationLimits`, even if the journal asks for more. It also checks the full row, including summary and search text. If the row is too large, it drops ordinary observations and marks `observationsTruncated`, keeping lifecycle fields and appended evidence. If it still cannot fit, the update rejects before writing. Use another store for complete long traces.

For ViteHub-managed SQLite or libSQL, use the [Database adapter](#store-invocations-in-a-vitehub-database). The host owns the binding, and the store never opens or closes it. Use [`redact`](#redact-stored-evidence) to keep sensitive values out of D1. Route authorization stays your app's policy.

On the Cloudflare host, the [default journal](#use-the-default-journal) uses this store with the D1 Database binding when no Agent Definition configures `invocations`. Local D1 tests cover the SQL and concurrency contract; they do not measure production D1 limits or latency.

## Append delivery evidence

Use `appendObservation()` to record an external delivery before or after an Invocation finishes:

```ts fragment
const record = await invocations.appendObservation(invocationId, {
  name: 'report.delivered',
  type: 'capability',
  attributes: { 'report.id': reportId },
}, { id: `report-delivered:${reportId}` })
```

The observation ID is required, at most 512 characters, and stored once per Invocation, so retries are idempotent. The store assigns the sequence atomically. The append keeps the status and lease, applies the content policy, and returns the stored record, or `undefined` for a missing Invocation. A failed write or full capacity throws. If `redact` drops or fails, it returns the existing record without appending. Confirm your observation ID in the returned record.

Appends use the limits saved with the record, also after a restart. If count, byte, or row capacity would drop evidence, the append rejects without changes. Accepted appends survive later trace pressure until retention removes the Invocation. Retry an unknown result with the same ID. Custom stores must implement `appendObservation` on `AgentInvocationStoreUpdateInput`, or fail explicitly. Trace ingest sends all observations of a trace as `appendObservations` in one update. `applyAgentInvocationStoreUpdate()` applies them in order and stops at the first one that does not fit. A store that ignores the field still works: ingest appends each observation missing from the returned record with `appendObservation`.

## Cancel an invocation

Call `invocations.cancel(id)` to cancel a pending or running Invocation. The journal records `cancelRequestedAt` first, so every process sharing the store sees it.

```ts fragment
const result = await invocations.cancel(id)
if (result.notEnforcedBy) console.warn(`Cancel requested, not enforced by ${result.notEnforcedBy}`)
```

| `outcome` | Meaning |
| --- | --- |
| `requested` | Recorded or sent locally. `delivery: 'local'`: a run in this process got an aborted signal. `delivery: 'journal'`: the store kept it for a current or future owner. Neither confirms a stop. Without a journal record, a local run still gives `requested` with local delivery. |
| `terminal` | `status` holds a final state. A stale Driver may still run. Local abort delivery and `notEnforcedBy` warnings stay in the result. A durable warning describes the Driver contract, not active execution. |
| `not-found` | No journal record and no local run. |
| `unavailable` | The store did not keep the request and no local run holds the Invocation. |

Runs check for a cancellation request before setup. In strict mode, a rejected, missing, or slower-than-`storeTimeoutMs` read fails startup with `AGENT_R0973`. In best-effort mode, the run starts and checks again at the next poll. A returned request always stops startup. After startup, runs check every 10 seconds, also after a lost lease stops claim renewal.

::warning
A crashed owner or expired lease does not prove that a Driver stopped. An orphaned record stays pending or running until recovery sees its request. Cancellation does not recover orphaned work or promise a deadline, and repeating it changes nothing. Read the final status to confirm.
::

The Development Server command `vitehub agent invocations cancel <id>` checks all registered journals first. If two journals hold the ID, it returns HTTP `409` and changes nothing; call `invocations.cancel(id)` on the right Agent instead. Shared journals are checked once. If any lookup fails, the request fails before cancelling, because uniqueness cannot be verified.

If the durable write fails, cancellation still aborts a local run and passes on the storage error, but other processes get no request.

After a lease replacement, a local abort can reach a stale owner, and results keep the current owner's durable Driver warning. The pending marker's `cancelWarningOwnerId` names its owner, and a local handle for another owner must verify it before reporting success. Custom stores keep both fields, and clearing `cancelWarningPending` clears the owner ID.

A cancel request aborts the Invocation signal, which stops the Driver capacity wait, the Driver, tool calls, queued webhook executions, and scheduled turns. A webhook failure caused by cancellation completes without retry. An unrelated failure still retries, even with an old cancel request. The record then becomes `cancelled` through `agent.invocation.cancelled`.

| Driver | Cancel |
| --- | --- |
| `model` | Enforced. The AI SDK request receives the abort signal. |
| `provider` (`claude-code`, `codex`) | Enforced. The provider session receives the abort signal. |
| `run` | Not enforced. The handler gets `context.input.abortSignal` and must stop itself. |

Cancellation before Driver dispatch stops startup without a `notEnforcedBy` warning.

For a custom `run` Driver:

- A new record stores `cancelWarningPending` until dispatch is verified. A reused record whose running update fails must confirm it before dispatch.
- After dispatch, the warning write retries for up to one minute.
- A canceller in another process waits up to five seconds for a durable warning or terminal record, else `cancel()` throws `AGENT_R0974`. The request is already recorded, so inspect the journal again.
- Terminal writes keep `cancelNotEnforcedBy`, even after a failed warning write.
- Custom stores keep `cancelWarningPending` on create and update, and clear it when `applyAgentInvocationStoreUpdate()` gets `false`.

When a started Driver does not enforce cancel, the result has `notEnforcedBy`, and the record keeps `cancelNotEnforcedBy` and `cancelRequestedAt`. It stays `running` until the Driver returns and is not reported as cancelled.

## Recover interrupted Invocations

A process that stops mid-run can leave records pending or running. Recovery marks them failed.

For a store that one process owns, `createProcessAgentInvocations` from `vite-hub/agent/process` recovers before it returns the journal. Pass the usual `defineAgentInvocations` options and `recovery: { recover(invocation) }`, which returns whether this process owns the Invocation. Use `recover: () => true` only when the database belongs to that service alone. A failed recovery rejects startup.

With a libSQL Agent state provider, a persistent Nitro server recovers each Agent journal when it resumes queued webhook deliveries, one second after start or on the first request that loads the Agent routes. It fails pending or running inline Invocations that started before the process. It leaves Workflow-owned Invocations and Invocations that a queued delivery reruns under the same run ID alone. A Workflow-backed route can still recover inline Invocations in its journal, including unnamed or undiscovered `runtime: false` Agents run by a Schedule or Channel. For older records without execution mode, recovery still handles records named for their inline route, but does not assume that unnamed or undiscovered records ran inline. A live run in another process keeps its claim, so recovery leaves it running. A failed recovery is logged, and the queue still resumes.

Every Node instance with a default or sole ViteHub Database sweeps the journal of each Agent every 15 seconds, even without durable webhook State. Only the instance that holds the Lease `agent-recovery:<agent>` in the [Leases](/docs/guides/run-one-at-a-time) table sweeps. It renews the 30-second Lease while it works and stops taking recovery work if it loses the Lease. When that instance stops, another one takes over. A sweep fails the pending or running Invocations that started more than 30 seconds ago and that no live run holds. Thus, when an instance crashes, another instance fails its Invocations about 30 seconds after the last claim renewal, without a restart. The sweep does not wait for a claim. The `agent-recovery` line of the boot Durability report shows whether the sweep runs.

Each instance has an owner label: `VITEHUB_INSTANCE_ID` when it is set, else `<hostname>:<pid>:<random>`, made once per process. Leases store it as their `owner`, and journal claims start with it. Give each instance its own value, such as the pod or machine name, so you can see which instance holds a Lease or runs an Invocation.

After recovery at start, the server sends each interrupted inline Chat turn again, once. A turn is interrupted when it started before the process and no live run holds the journal claim of its Invocation. A run renews its claim every 10 seconds, and a claim expires 30 seconds after its last renewal. Thus, when several processes share one journal and one Agent state, a process that starts does not run again a turn that another process still runs. When the journal has no record for the turn, or the journal check fails, the start time is the only test.

A sweep also sends an inline Chat turn again, once, when it fails the Invocation of that turn. Thus, when an instance crashes and does not start again, another instance that shares the journal and the Agent state runs its Chat turns again. The sweep sends no turn again when a live run renews the claim, when the Invocation ended before the sweep, or when the instance cannot read the Chat record of the turn in its Agent state.

If a server stops after it claims a retry but before it sends the message, another server can take over after 30 seconds. A server that starts before the claim expires checks again at expiry, even without a periodic sweep. The owner renews the claim while Chat accepts the retry. Once the retry starts, its record replaces the original.

Across all instances, a turn is sent again one time only. The retry needs no new message from the user. With [`sessionStorePath`](/docs/agents/agent-drivers#resume-threads-after-a-restart), a provider Driver continues the retry in the provider thread of the interrupted turn, also after a crash. The session store is a local file, so a retry on another instance starts a new provider thread with the full history.

With `stepLog: true`, the retry [continues from the steps](#continue-an-interrupted-inline-chat-turn) of the interrupted turn.

## Next steps

- [Observability](/docs/agents/observability) exports lifecycle events.
- [Evals](/docs/agents/evals) check behavior.
- The [Console](/docs/console) reads the configured journal. Its authorization stays your app's policy.
