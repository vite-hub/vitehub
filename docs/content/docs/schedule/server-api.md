---
title: Schedule server API
description: Start Schedules from code, run Static Schedule Definitions on demand, and read Schedule Runs from server code.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `defineSchedule` from `vite-hub/schedule` | Declare a Static Schedule Definition, or a Definition without `cron` that code starts. |
| `useSchedule(name)` from `vite-hub/schedule` | The handle of one Schedule: `run()` it now, `start()` it once or on a cron, `get()`, `list()` or `cancel()` what you started, and read its `capabilities`. |
| `@vite-hub/schedule/capabilities` | The capabilities of each Schedule driver, the same data as `vitehub inspect capabilities schedule`. |
| `discoverScheduleDefinitions`, `discoverStartableScheduleDefinitions` from `@vite-hub/schedule/vite` | Discover Schedule Definitions in a build integration. |
| `hubSchedule`, `createScheduleNitroConfig` from `@vite-hub/schedule/vite` | The plugin that `vitehub({ schedule })` adds, for `vitehub()` and library authors. It registers discovery and generated provider output. |
| `installOsSchedule`, `osScheduleStatus`, `uninstallOsSchedule` from `@vite-hub/schedule/os` | [Run a Schedule from an OS timer](/docs/schedule/os-timers) on Linux, macOS, or Windows. |

`vite-hub/schedule` exports the Definition, Run, and Store types. The main entry does not load file discovery or its build dependencies.

## Start a Schedule from code

A Static Schedule runs on the cron in its file. When the time comes from your users, such as a reminder that someone asks for in a chat, leave out `cron` and start the Schedule from code.

```ts [server/schedules/reminder.ts] fragment
import { defineSchedule } from 'vite-hub/schedule'

export default defineSchedule({
  async run({ payload, scheduledAt }) {
    await sendReminder(payload, scheduledAt)
  },
})
```

The route uses Valibot to validate the request body (`pnpm add valibot`):

```ts [server/api/reminders.post.ts]
import { defineEventHandler, readValidatedBody } from 'vite-hub/server'
import { object, parse, string } from 'valibot'
import { useSchedule } from 'vite-hub/schedule'

export default defineEventHandler(async (event) => {
  const { at, text } = await readValidatedBody(event, body => parse(object({ at: string(), text: string() }), body))
  const [error, schedule] = await useSchedule('reminder').start({ at, payload: { text } })
  if (error) throw error
  return { id: schedule.id }
})
```

`useSchedule(name).start(options)` starts a Workflow instance for the Schedule and returns it. The `run` of `name` runs:

- once, at `at`, when you pass `at`: a `Date` or an ISO 8601 date-time with `Z` or an offset;
- on each occurrence of `cron` in `timeZone` (UTC by default), when you pass `cron`, until you cancel it.

`useSchedule()` takes a `ScheduleName` from `.vitehub/schedule.d.ts`, so a typo fails typecheck. A `string` that your code reads at runtime still type-checks.

Pass `at` or `cron`, not both. `payload` is a JSON value that `run` gets as `context.payload`. Add a Standard Schema, such as a Valibot or Zod schema, as `schema` in the Definition to check it: `start()` and `run()` return `SCHEDULE_PAYLOAD_INVALID` when it fails or throws, and `run` gets the schema output. The schema also checks a missing `payload`, so it can refuse it or give a default. The run record has `scheduleId` set to the id of the started Schedule and `target` set to `name`.

| Method | Returns |
| --- | --- |
| `start({ at, payload })` or `start({ cron, timeZone, payload })` | `Result<StartedSchedule>` |
| `get(id)` | `Result<StartedSchedule>` for a Schedule of this name. |
| `list({ cursor, limit })` | `Result<Page<StartedSchedule>>`, oldest first. `limit` is 1 to 100, 20 by default. Pass the `cursor` of a page to read the next one. |
| `cancel(id)` | `Result<StartedSchedule>`, the Schedule that it removed. A run that already started finishes. |

Each method returns `[error, data]` and does not throw. A one-time Schedule ends after its run, also when `run` fails, and `get(id)` then returns `SCHEDULE_NOT_FOUND`. Its run stays in the run history: `vitehub schedule runs list <id>` lists it.

### How started Schedules run

When a Definition has no `cron`, the build adds the internal Workflow `vitehub/schedule-timers`. Each started Schedule is one instance of it, on the [Workflow](/docs/workflows) driver of the host. Install `@vite-hub/workflow` and enable `workflow` in `vitehub()`. Without it, a build that has a Definition without `cron` fails with `SCHEDULE_WORKFLOW_MISSING`.

- A one-time Schedule sleeps until `at`, runs once, and then ends.
- A cron Schedule runs the cron minutes of a 6-hour window, then starts the instance of the next window, `<id>-<window>`. `cancel(id)` stops the instance of the current window.
- Each occurrence is one Workflow step with the run id `srun_started_<id>_<time>`. When the run history cannot be written, the step tries again 5 times, one minute apart. A `run` that throws fails its run, and the Schedule goes on.
- When the Definition fails to load, the occurrence is skipped and logged once for each cause.
- The id holds a tag of the Definition name, so `get(id)` and `vitehub schedule cancel <id>` find the Definition without a name.
- `useSchedule(name).capabilities.details` tells if `get()` and `list()` return `at`, `cron`, `timeZone`, and `payload`. On Cloudflare and Vercel they return only `id`, `name`, and `createdAt`. `capabilities.list` is `false` on Cloudflare. [Hosts](/docs/schedule/hosts) has the table.

### Errors

#### `SCHEDULE_NOT_STARTABLE`

No Schedule Definition without `cron` has that name. A Definition with its own `cron` runs only on that cron. Add `server/schedules/<name>.ts` with `defineSchedule({ run })` and no `cron`.

#### `SCHEDULE_DEFINITION_LOAD_FAILED`

The module of the Definition threw when `start()` or `run()` loaded it, such as a failed import or an invalid `defineSchedule()`. `error.cause` has the error.

#### `SCHEDULE_INVALID_OPTIONS`

The options are not valid: both or neither of `at` and `cron`, a cron that is not five fields, a `timeZone` that is not an IANA name or that comes with `at`, an `at` without a time zone, or a `payload` that is not JSON.

#### `SCHEDULE_NOT_FOUND`

No started Schedule has that id. It ran its last time, someone cancelled it, or it never existed.

#### `SCHEDULE_STORE_MISSING`

This server cannot run started Schedules. They run on the `vitehub/schedule-timers` Workflow, and this build has no such Workflow. Add a Definition without `cron`, enable `workflow` in `vitehub()`, and build with Nitro.

#### `SCHEDULE_STORE_FAILED`

The Workflow that runs started Schedules failed. `error.cause` has the Workflow error.

#### `SCHEDULE_OPERATION_UNSUPPORTED`

The driver of this host cannot do the operation. `error.data` has the `driver`, the `operation`, and the `reason`. Read `useSchedule(name).capabilities` or run `vitehub inspect capabilities schedule` before you call it. On Deno, `start`, `get`, `list`, and `cancel` return this error, because `Deno.cron` registers each cron at startup and cannot add one later.

#### `SCHEDULE_RUNTIME_INSTALL_FAILED`

`start()` and `run()` wait for the first Process Runtime install on hosts that use it. If the install fails, they return this error without storing the Schedule. Read `error.cause` or the server startup log for the install error.

## Run a Definition now

`useSchedule(name).run()` runs one Schedule Definition immediately. It reads the Schedule Definitions that ViteHub discovered. A Definition with `manual: false` cannot run this way. Each call creates a new Schedule Run with a `srun_manual_` id, so a manual run never collides with a cron occurrence.

```ts [server/api/reports/run.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useSchedule } from 'vite-hub/schedule'

export default defineEventHandler(async () => {
  const [error, run] = await useSchedule('daily-report').run()
  if (error) throw error
  return { id: run.id, status: run.status }
})
```

ViteHub writes the discovered names to `.vitehub/schedule.d.ts`. `useSchedule()` takes a `ScheduleName`, so a typo such as `useSchedule('daily-reprot')` fails typecheck. A name that your code reads at runtime as a `string` still type-checks.

Pass `scheduledAt` to run the Definition as if its cron fired at that time: `useSchedule('daily-report').run({ scheduledAt: '2026-01-31T23:59:00Z' })`. It takes a `Date` or an ISO 8601 date-time with `Z` or an offset. `run` gets it as `scheduledAt`, and the run records it. It defaults to now.

`run()` returns `[error, run]` and does not throw. When `run` fails, `run` has `status: 'failed'`, and `error` is `undefined`. `error` is:

- `SCHEDULE_DEFINITION_NOT_FOUND` for an unknown name.
- `SCHEDULE_MANUAL_RUN_DISABLED` when the Definition sets `manual: false`.
- `SCHEDULE_RUNTIME_INSTALL_FAILED` when the first Process Runtime install failed.
- `SCHEDULE_INVALID_SCHEDULED_AT` when `scheduledAt` is not a valid date-time.
- `SCHEDULE_RUN_STORE_FAILED` when the store of Schedule Runs fails. `error.cause` has the store error. Before retrying, confirm that `run` did not already finish or that it is safe to repeat.

## See Schedule runs in logs

With the evlog Nitro module, added through `vitehub({ observability })` or by hand, each Schedule run inside Nitro gets its own evlog event. Standalone provider output runs outside Nitro and does not send these events. Standalone is the default for Deno cron wakes and can also be selected on Cloudflare, Vercel, and Netlify.

A run has no request, so it has no request fields:

```json
{ "level": "info", "action": "schedule", "message": "Schedule run succeeded", "schedule": { "name": "digest", "source": "static", "scheduledAt": "2026-11-17T08:00:00.000Z", "ms": 412, "outcome": "success" } }
```

| Field | Meaning |
| --- | --- |
| `name` | The Schedule Definition. |
| `id` | The id of a started Schedule. |
| `runId`, `attempt` | The run and its attempt number, when the runtime records runs. |
| `source` | `static` for a cron run, `started` for a started Schedule, `manual` for `run()`. |
| `scheduledAt`, `ms` | The time of the occurrence, and how long `run` ran. |
| `outcome` | `success`, or `failure` with level `error` and the error in the event's `error` field. |

A Schedule with the cron `* * * * *` makes 1,440 `info` events a day. To keep fewer, sample them with evlog's `sampling: { rates: { info: 10 } }`. evlog keeps every `error`. A failure of the runtime itself, such as a lost lease store, is an event with `schedule: { op: "runtime" }`, or `{ op: "started", name, id }` for a started Schedule that could not run. A started Schedule whose Definition keeps failing to load logs once, until the cause changes. When `run` finishes but the run store fails, the run event says `success` and a second event says `{ op: "record-run" }`. Without evlog, Schedule logs failures to the server console as before, and successful runs only in the run history.

## Read Schedule Runs

`getScheduleRunStore()` returns the installed store.

- `listRuns({ scheduleId, idPrefix, limit })` lists runs, newest first. `idPrefix` filters run IDs before `limit`, so the Process Runtime reads only the newest `srun_static_` run for catch-up.
- `listAttempts(runId)` lists the attempts of one run.
- In development, `vitehub schedule runs list <name>` and `vitehub schedule runs get <runId>` read the same store.
