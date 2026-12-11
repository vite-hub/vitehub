---
title: One grammar for every primitive
navigation.title: One grammar
description: Durations, delays, pages, retries, capabilities, the unsupported error, and check and require names work the same in every ViteHub primitive.
navigation.order: 65
navigation.group: Runtime and output
icon: i-lucide-spell-check
---

Every primitive reads the same words. Learn them once and you can guess the options of a primitive you have not used. Primitive pages link here and do not repeat these rules.

## Durations

A duration is a string: a number, an optional space, and a unit. See [Write a time as a duration](/docs/reference/helpers#write-a-time-as-a-duration) for the units.

```ts [server/api/session.post.ts] fragment
const [error] = await kv.set('session', session, { ttl: '1h' })
if (error) throw error
```

A bare number fails with [`RUNTIME_DURATION_INVALID`](/docs/development/runtime-diagnostics/runtime_duration_invalid), and the fix shows the string to write.

## Delays

A `delay` is a duration or a `Date`. A `Date` in the past starts now.

```ts [server/api/remind.post.ts] fragment
await useWorkflow('reminder').start(payload, { delay: '3 days' })
await useWorkflow('reminder').start(payload, { delay: new Date('2026-12-24T09:00:00Z') })
```

## Pages

A list call takes `limit` and `cursor`, and returns `{ items, cursor }`. `cursor` is `null` on the last page.

```ts [server/api/runs.get.ts] fragment
const [error, page] = await useWorkflow('reminder').list({ limit: 20 })
if (error) throw error
if (page.cursor) await useWorkflow('reminder').list({ cursor: page.cursor })
```

## Retries

Every primitive that retries reads the same object. The defaults are `{ limit: 3, delay: '10 seconds', backoff: 'exponential' }`.

```ts [server/workflows/reminder.ts] fragment
retries: { limit: 5, delay: '30s', backoff: 'linear', maxDelay: '5m' }
```

`backoff` is `constant`, `linear`, or `exponential`. A key that is not in the object fails with `RUNTIME_RETRIES_INVALID` when the Definition loads.

## Capabilities

Each handle has a `capabilities` object. It lists what the driver of your host can do. A flag is `true` or `false`. A limit is an object, such as `{ max: '12h' }`.

```ts [server/api/start.post.ts] fragment
const workflow = useWorkflow('reminder')
if (workflow.capabilities.pause) await workflow.pause(id)
```

`capabilities` is a property. It never throws. It is right on the first read when the build knows the driver or adapter. When a primitive is off, or the build cannot read the driver, every flag is `false` and each has the same reason, so `if (handle.capabilities.pause)` is safe on every handle. A handle that must load its driver first, such as a Channel with a custom adapter or a Workspace with a custom Store, also has `loadCapabilities()`. It returns `[error, capabilities]`.

```ts [server/api/send.post.ts] fragment
const [error, capabilities] = await useChannel('support').loadCapabilities()
if (error) throw error
```

Every `false` has a reason. Read them from the terminal:

```bash
vitehub inspect capabilities workflow
vitehub inspect capabilities --json
```

## The unsupported error

When a method reports that its driver does not support the operation, it returns `<PRIMITIVE>_OPERATION_UNSUPPORTED` in the `[error, data]` tuple. It does not throw. The error data is `{ operation, driver, reason }`, and the status is `501`. A capability can also describe how a supported call behaves. For example, a Shell command that tries to write to a read-only Workspace can report a nonzero exit code instead.

```ts [server/api/pause.post.ts] fragment
const [error] = await useWorkflow('reminder').pause(id)
if (error?.code === 'WORKFLOW_OPERATION_UNSUPPORTED') {
  console.warn(error.data.reason)
}
```

## check and require

A runtime operation returns `[error, data]`. Only a request guard named `require*` throws. Each `require*` has a `check*` twin that returns the tuple. No `require*` returns a tuple.

Use `check*` when you want to handle the failure. Use `require*` to stop the request at once.

The page of a Browser Session is the other exception. `session.page` and its locators throw, as Playwright does, because a Browser Definition runs many page steps in a row. `browser.open()`, `browser.content()`, and the Browser Client methods return the tuple. `useBrowser(name).run()` turns an error that `run` throws into `BROWSER_RUN_FAILED`.

## Instants

Workflow's `createdAt` and Schedule's `scheduledAt` are `Date` values when present. Over HTTP, a `Date` becomes an ISO string in JSON. Other `At` fields can use different types: Rate Limit's `resetAt` is a Unix timestamp in milliseconds, and Queue's `enqueuedAt` is an ISO string when present.

```ts [server/api/runs.get.ts] fragment
const [error, run] = await useWorkflow('reminder').get(id)
if (error) throw error
const waitedMs = run.createdAt === undefined ? undefined : Date.now() - run.createdAt.getTime()
```

A span of time that you pass in is a [duration](#durations). A span that you read back ends in `Ms` and is a number of milliseconds. `retryAfter` stays in seconds, because it is the value of the HTTP `Retry-After` header.

## Files

Sandbox and Workspace handles expose file methods on `fs`. Both have `readFile`, `stat`, `exists`, and `list`. Both also have `writeFile`, `appendFile`, `mkdir`, `rm`, `rename`, and `copyFile`, but Workspace exposes these methods only in write mode. Each returns `[error, data]`. Shell runs commands against the filesystem from its Workspace or driver. It does not expose an `fs` property.

```ts [server/api/report.get.ts] fragment
const [error, text] = await useSandbox().fs.readFile('report.json')
if (error) throw error
```

## Retryable

`error.retryable` is `true` when the same call can work later, and `false` when a retry cannot help. It is missing when the driver does not say. Read it on the error, not in `error.data`.

```ts [server/api/send.post.ts] fragment
const [error] = await email.send(message)
if (error?.retryable) console.warn('Try again later', error.code)
```

## Run

A Definition names its function `run`. This holds for Queue, Workflow, Schedule, Browser, and Sandbox Task. A Definition has no `handler` key.

```ts [server/queues/welcome.ts] fragment
export default defineQueue<{ userId: string }>({
  run: async ({ payload }) => { await sendWelcome(payload.userId) },
})
```

## Handles

A handle is `use<Primitive>(name)`. The name is the name of the Definition file, so `useQueue('welcome')` reads `server/queues/welcome.ts`. The same shape works for Workflow, Schedule, Channels, Realtime, Browser, Workspace, Source, and Sandbox Task. `useSandbox(id?)` takes an optional Sandbox id. KV and Blob export the ready handles `kv` and `blob`.

## Drivers

A driver is the code that runs a primitive on one host. The word is `driver` in options, in `capabilities`, and in `error.data`. It was `provider` in earlier releases. The `hosts` page of each primitive lists its drivers. See [Hosts for every primitive](/docs/reference/hosts).

## Disabled primitives

A primitive that you did not turn on, or that has no driver, fails at the call. Some primitives throw, and some return the error in the tuple.

| Primitive | A call on a disabled primitive | Code |
| --- | --- | --- |
| KV | Throws | `KV_DISABLED` |
| Blob | `blob.list()` returns the error in the tuple | `BLOB_OPERATION_FAILED` with cause `BLOB_DISABLED` |
| Database | Throws when you read a property of the handle | `DATABASE_DISABLED` |
| Queue | Throws | `QUEUE_DISABLED` |
| Workflow | Throws | `WORKFLOW_DISABLED` |
| Email | Throws | `EMAIL_NOT_CONFIGURED` |
| Sandbox | `useSandbox()` throws if it cannot resolve a driver | `SANDBOX_DRIVER_MISSING` |
| Browser | `useBrowser(name).run()` returns the error in the tuple | `BROWSER_UNAVAILABLE` |
| Browser | `browser.content()` returns the error in the tuple | `BROWSER_CONTENT_FAILED` with cause `BROWSER_UNAVAILABLE` |
| Realtime | Returns the error in the tuple | `REALTIME_UNAVAILABLE` |
| Rate Limit | Returns the error in the tuple | `RATE_LIMIT_UNAVAILABLE` |

A throw means the config must change, so fix the app or the deployment. Do not catch it to retry.
