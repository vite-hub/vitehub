---
title: One grammar for every primitive
navigation.title: Grammar
description: Durations, delays, pages, retries, capabilities, the unsupported error, and check and require names work the same in every ViteHub primitive.
navigation.order: 7
navigation.group: Reference
icon: i-lucide-spell-check
---

Every primitive reads the same words. Learn them once and you can guess the options of a primitive you have not used. Primitive pages link here and do not repeat these rules.

## Durations

A duration is a string: a number, an optional space, and a unit. See [Write a time as a duration](/docs/runtime/helpers#write-a-time-as-a-duration) for the units.

```ts [server/api/session.post.ts] fragment
const [error] = await kv.set('session', session, { ttl: '1h' })
if (error) throw error
```

A bare number fails with [`RUNTIME_DURATION_INVALID`](/docs/runtime/diagnostics/runtime_duration_invalid), and the fix shows the string to write.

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

A call that the driver cannot run returns `<PRIMITIVE>_OPERATION_UNSUPPORTED` in the `[error, data]` tuple. It does not throw. The data is `{ operation, driver, reason }`, and the status is `501`.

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
