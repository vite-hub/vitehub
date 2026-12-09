---
title: Testing
description: Test server routes with Vitest or node --test against local storage, captured emails, Queue jobs, scripted Browser runs, and signed-in users, with no mocks.
navigation.order: 34
navigation.group: Proof and recovery
icon: i-lucide-flask-conical
---

`vite-hub/test` runs your server code in Vitest or in Node's test runner against local backends. A route test calls the real route. It writes real Database rows and KV keys, and you read the emails, Queue jobs, and Workflow runs that it sent. You need no `vi.mock()`, no `mock.module()`, and no provider account.

## Set up a test file

Call `setupViteHubTest()` once in the test file, and `reset()` before each test. Every test then starts with empty storage.

Test mode is shared by the process. Run tests in the same file in sequence; `test.concurrent()` and `describe.concurrent()` are not supported. Keep separate app roots in separate test processes.

The test examples import routes and Definitions from your app. Adapt those imports and the Database schema to your project.

```ts [test/signup.test.ts] fragment
import { H3 } from 'vite-hub/server'
import { beforeEach, expect, test } from 'vitest'
import { useDatabase } from 'vite-hub/database'
import { kv } from 'vite-hub/kv'
import { setupViteHubTest } from 'vite-hub/test'

import signup from '../server/api/signup.post'

const hub = setupViteHubTest()
const app = new H3().post('/api/signup', signup)

beforeEach(async () => {
  await hub.reset()
  hub.setEnv({ MAIL_FROM: 'hello@example.com' })
})

test('signup saves the user and sends the welcome email', async () => {
  const response = await app.fetch(new Request('http://localhost/api/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'ada@example.com' }),
  }))
  expect(response.status).toBe(200)

  const { db, schema } = useDatabase('default')
  expect(await db.select().from(schema.users)).toEqual([{ id: 1, email: 'ada@example.com' }])
  expect(await kv.get('signups')).toEqual([undefined, 1])
  expect(hub.emails).toMatchObject([{ to: 'ada@example.com', subject: 'Welcome' }])
  expect(hub.jobs).toMatchObject([{ queue: 'welcome', payload: { userId: 1 } }])
})
```

Run the tests with the `vitehub()` plugin and Vitest's `node` environment. Vitest reads `vite.config.ts` when the app has no `vitest.config.ts`, so `vitehub()` resolves the generated modules that your code imports, such as `vite-hub/env` and the Database schema. It also adds the installed ViteHub packages to Vitest's `test.server.deps.inline`, so Vite transforms them instead of Node loading them as they are. The Queue and Workflow plugins also install their configuration and discovered Definitions through Vitest setup files. They start no providers or handlers.

```ts [vite.config.ts]
/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ database: true, email: { driver: 'resend' }, kv: true, queue: true })],
  test: { environment: 'node' },
})
```

If you keep a separate `vitest.config.ts`, add the same `vitehub()` plugin there. It needs only the options that the tests use. For example, it can leave out `agent` when `server/agents/` has Agents, because the tests import the Agent Definitions that they check.

In a Nuxt app, `vitehub()` in `vitest.config.ts` reads `nuxt.config.ts` to find the server directories of the app and its [layers](https://nuxt.com/docs/getting-started/layers). The tests and the generated files in `.vitehub/` then include the layer Definitions, such as Database tables. This uses the default `nuxt prepare` environment: Nuxt loads the app's `.env` and applies `$production` overrides, not `$test` overrides. ViteHub loads only the Nuxt config files in a worker. It does not initialize Nuxt or its modules, and it does not change the test process environment.

When only a layer has the Definition files of a feature, such as `layers/billing/server/queues/`, set the key of that feature in `vitest.config.ts`: `queue: true` to use it in the tests, or `queue: false`. The run stops with `VITE_HUB_DEFINITION_ROOT_MISMATCH` and the names of the keys when one is not set.

## Run with Node's test runner

Import the test functions from `node:test` in place of `vitest`, and start Node with `vite-hub/test/register`:

```json [package.json]
{
  "scripts": {
    "test": "node --import vite-hub/test/register --test"
  }
}
```

`vite-hub/test/register` starts one Vite server of your app in `test` mode with its `vite.config.ts`, or with the Vite options of its `nuxt.config.ts`, as Vitest does. Node then loads the modules that `vitehub()` generates, such as the Database schema and Server Env, from that server. It also resolves app imports without extensions, such as `import { users } from '../databases/default/schema'`. The test processes that `node --test` starts share the server.

Node 24.15 or newer runs TypeScript test files without a flag. Nuxt auto-imports are not available in a test: import `h3`, `vite-hub/*`, and your own server files by path.

`reset()` is a plain function, so the same setup works with any runner that has a `beforeEach` hook.

## Test a signed-in route

`hub.signIn()` signs in a user of your Auth Definition and returns headers with the session cookie. Pass them to the request, and `requireAuth()` accepts it.

```ts [test/me.test.ts] fragment
import { H3 } from 'vite-hub/server'
import { expect, test } from 'vitest'
import { setupViteHubTest } from 'vite-hub/test'

import me from '../server/api/me.get'

const hub = setupViteHubTest()
const app = new H3().get('/api/me', me)

test('a signed-in user reads their email', async () => {
  const { headers } = await hub.signIn({ email: 'ada@example.com', role: 'admin' })

  const response = await app.fetch(new Request('http://localhost/api/me', { headers }))

  expect(await response.json()).toEqual({ email: 'ada@example.com' })
})
```

Auth creates the user when no user has this email. Other fields, such as the `role` of Better Auth's `admin()` plugin, go to the new user. The user and the session go to the Auth database: `authDatabase()` writes them to the test Database, and a Definition without `database` keeps them in memory until `reset()`. A Definition with the `stateless()` preset has no database, so `signIn()` fails with `AUTH_TEST_SIGN_IN_STATELESS`.

## What each Primitive uses in a test

| Primitive | Backend in a test | Inspect it with |
| --- | --- | --- |
| KV | An `fs-lite` store in a folder under `.vitehub/test` | `kv.get()`, `kv.list()` |
| Blob | An `fs` store in a folder under `.vitehub/test` | `blob.get()`, `blob.list()` |
| Database | In-memory SQLite with the migrations of each SQLite Definition. In-memory PGlite with the migrations of each Postgres Definition. | `useDatabase(name).db` |
| Queue | A list of the jobs that `useQueue(name).send()`, `useQueue(name).defer()`, and `useQueue()` sent. No handler runs. | `hub.jobs` |
| Workflow | A list of the runs that `useWorkflow(name).start()`, `startBatch()`, and `defer()` started. No `run` function runs. A second start with the same run id returns the first run. | `hub.workflows`, `useWorkflow(name).get()`, `.list()` |
| Schedule | `hub.runSchedule()` runs a Definition once, with a run record in memory. No cron fires in a test. | The returned run record |
| Email | A list of the messages that `email.send()` accepted. No provider runs. | `hub.emails` |
| Rate Limit | Memory counters, also when the host is Cloudflare. A request without a client address counts as one client. | `checkRateLimit()` |
| Server Env | The values of `hub.setEnv()`, read before `process.env` | `useServerEnv()` |
| Auth | The Definition's database. Without `database`, memory tables that `reset()` empties. | `hub.signIn()`, `requireAuth()` |
| Browser | No Chromium. `useBrowser(name).run()` returns what `hub.setBrowser()` set for the name. | `hub.browserRuns` |

`reset()` deletes the test folders, closes the databases, empties the lists, and clears the `setEnv()` values. The configured drivers are not used: a test never writes to `.vitehub/data` or to a provider.

Code that ViteHub generates for a Cloudflare host imports `cloudflare:workers`. In a test, that import gives the stub of Node development: `env` reads `process.env`, and the Cloudflare runtime classes throw.

Database applies the Drizzle Kit migrations in the Definition's migrations folder, such as `server/databases/default/migrations/`. Run `vitehub database generate` after a schema change, as for `vite dev`.

## Test a Postgres Database

A Postgres Definition gets an in-memory [PGlite](https://pglite.dev), a Postgres in the test process, with its migrations applied. Postgres SQL, such as `jsonb` operators and `tx.$query()`, runs as on a Postgres server. An `int8` value, such as `bigint` or `count(*)`, has the type that the Definition's driver returns: a string, or a `bigint` with `driver: 'drizzle-postgres'`. A test never connects to `connection.url`, a Hyperdrive binding, or the PG* variables, whatever the `driver` is. Install PGlite in the app:

```bash
pnpm add -D @electric-sql/pglite
```

```ts [test/events.test.ts] fragment
import { sql } from 'drizzle-orm'
import { beforeEach, expect, test } from 'vitest'
import { useDatabase } from 'vite-hub/database'
import { setupViteHubTest } from 'vite-hub/test'

const hub = setupViteHubTest()

beforeEach(async () => {
  await hub.reset()
})

test('finds the signup events', async () => {
  const { db, schema } = useDatabase('default')
  await db.insert(schema.events).values({ payload: { kind: 'signup' } })

  const rows = await db.select().from(schema.events).where(sql`${schema.events.payload} @> '{"kind":"signup"}'::jsonb`)

  expect(rows).toHaveLength(1)
})
```

Without PGlite, the first query fails with [`DATABASE_PGLITE_NOT_INSTALLED`](/docs/database/limits-and-errors#database_pglite_not_installed). In a test, `db.$client` is the PGlite client, so `db.execute()` returns PGlite's `{ rows }` result, not the array of postgres.js. Use Drizzle queries and `tx.$query()` for SQL that runs the same on every driver. `getPostgresConnectionUrl()` fails with [`DATABASE_CONNECTION_URL_ON_PGLITE`](/docs/database/diagnostics/database_connection_url_on_pglite), because no other client can open the in-memory PGlite.

To run a Queue handler, import its Definition and call the handler with a job from `hub.jobs`.

## Run a Schedule

Import the Schedule Definition and pass it to `hub.runSchedule()`. Its `run` function runs as if its cron fired at `scheduledAt`, with the test backends of the other Primitives. The promise resolves after the work that `run` starts with `waitUntil()`, and rejects with the error of `run`.

```ts [test/reset-signups.test.ts] fragment
import { expect, test } from 'vitest'
import { kv } from 'vite-hub/kv'
import { setupViteHubTest } from 'vite-hub/test'

import resetSignups from '../server/schedules/reset-signups'

const hub = setupViteHubTest()

test('the nightly Schedule resets the counter', async () => {
  const [setError] = await kv.set('signups', 3)
  expect(setError).toBeUndefined()

  const run = await hub.runSchedule(resetSignups, { scheduledAt: new Date('2026-11-08T00:00:00Z') })

  expect(run.status).toBe('succeeded')
  expect(await kv.get('signups')).toEqual([undefined, null])
})
```

## Script a Browser Definition

Tests start no Chromium. `hub.setBrowser(name, run)` sets what `useBrowser(name).run(input)` returns until the next `reset()`: `run` receives the input, and its value is the result. Your code still calls `useBrowser()`, so it needs no test seam.

```ts [test/capture.test.ts] fragment
import { expect, test } from 'vitest'
import { blob } from 'vite-hub/blob'
import { setupViteHubTest } from 'vite-hub/test'

import { captureScreenshot } from '../server/utils/capture'

const hub = setupViteHubTest()

test('the screenshot goes to Blob', async () => {
  hub.setBrowser('capture', ({ url }) => ({ image: new Uint8Array([1, 2, 3]), url }))

  const key = await captureScreenshot('https://example.com')

  expect(hub.browserRuns).toEqual([{ browser: 'capture', input: { url: 'https://example.com' } }])
  const [, file] = await blob.get(key)
  expect(new Uint8Array(await file!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
})
```

With the generated types of your app, `run` gets the Definition's input type and must return its result type. A throw in `run` gives `BROWSER_RUN_FAILED` with the error in `error.cause`, as a failed page does. A Definition without a stand-in returns `BROWSER_UNAVAILABLE`, so code that handles a missing browser runs as on a host without one. A stand-in runs even when the test cannot see the Definition, such as under `node --test` without `vite-hub/test/register`. A name with no Definition and no stand-in returns `BROWSER_DEFINITION_NOT_FOUND`. When the test sees no Browser Definitions at all, its fix names `--import vite-hub/test/register`.

The stand-in replaces the whole Definition, so this does not test the Definition's own `run`. The `useBrowser()` actions without a name, such as `useBrowser().screenshot()`, have no test backend yet.

`hub.browserRuns` stores a copy of each input when it can clone it. If it cannot clone the input, such as a Node.js `URL`, it records the original value. The stand-in always gets the original input.

## Deliver a Channel message to an Agent

`hub.deliverChannel()` sends one webhook delivery to an Agent Channel, as the provider would. It returns the webhook response after the Agent run and its replies finish. Pass the header that the Channel checks.

```ts [test/telegram.test.ts] fragment
import { expect, test } from 'vitest'
import { setupViteHubTest } from 'vite-hub/test'

import agent from '../server/agents/calories/agent'

const hub = setupViteHubTest()

test('a Telegram message starts a run', async () => {
  const response = await hub.deliverChannel(agent, 'telegram', {
    update_id: 1,
    message: { message_id: 1, date: 1788358000, chat: { id: 42, type: 'private' }, from: { id: 42, is_bot: false, first_name: 'Ada' }, text: 'Two eggs' },
  }, { agentName: 'calories', headers: { 'x-telegram-bot-api-secret-token': 'test-secret' } })

  expect(response.status).toBe(200)
})
```

The Channel adapter still calls the provider API for replies and files, so stub `fetch` for those calls, or give the Agent a test model. Only a test that calls `deliverChannel()` loads `@vite-hub/agent`, and only a test that calls `hub.runSchedule()` loads `@vite-hub/schedule`.

## API

`setupViteHubTest(options?)` turns on test mode for the process and returns the test handle.

| Option | Default | Behavior |
| --- | --- | --- |
| `root` | `process.cwd()` | The app folder that has `server/`. Database reads migrations relative to it. |

| Member | Behavior |
| --- | --- |
| `reset()` | Empties every backend and clears the `setEnv()` values. Call it in `beforeEach`. |
| `setEnv(values)` | Sets Server Env values until the next reset. `undefined` removes a value. |
| `signIn(user?)` | Signs in the user with this email, or creates one, and returns `{ headers, cookie, user, session }`. |
| `emails` | Messages that `email.send()` accepted during the current test. |
| `jobs` | Queue jobs as `{ queue, payload, options, id }`, in send order. |
| `workflows` | Workflow runs as `{ workflow, payload, id, deferred, status }`, in start order. |
| `runSchedule(definition, options?)` | Runs a Schedule Definition once and returns its run record. `options.scheduledAt` (default now) and `options.name` (default `schedule`) shape the run. |
| `setBrowser(name, run)` | Sets what `useBrowser(name).run(input)` returns until the next reset. `run` receives the input. A throw gives `BROWSER_RUN_FAILED`. |
| `browserRuns` | Browser runs as `{ browser, input }`, in call order. |
| `deliverChannel(agent, channel, body, options?)` | Sends one webhook delivery and waits for its work. `options.headers` and `options.agentName` (default `agent`) shape the request. A string or bytes body goes as is; any other body goes as JSON. |

`vite-hub/test` loads no Primitive. Each Primitive switches to its test backend only when your code calls it, so a test pays only for the features that the app uses. Only a test that calls `signIn()` loads `@vite-hub/auth`.

Queue and Workflow still check enabled configuration, discovered Definitions, and provider operation support before recording work. Deferred Queue dispatch and Workflow starts keep the host's `waitUntil()` behavior; wait for that work before reading `jobs` or `workflows`. The test backend runs no steps, so `sendEvent()` only checks that the run exists, and `pause()`, `resume()`, and `restart()` return the recorded run unchanged. `cancel()` marks the recorded run `cancelled`. Test `run(event, step)` itself in a Workflow test with a stub `step`.
