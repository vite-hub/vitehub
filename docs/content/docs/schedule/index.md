---
title: Schedule
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Run server code on a schedule as native cron on Cloudflare, Vercel, or Netlify, or inside a long-running Node process.
navigation.order: 1
icon: i-lucide-calendar-clock
---

::product-hero{install="vitehub add schedule" headline="Run server code on a recurring schedule." tagline="Define cron files with `defineSchedule()` or start timers from code with `useSchedule()` from `vite-hub/schedule`."}
  :landing-demo{name="schedule"}
::

Run recurring server jobs with cron.

## How it works

::how-it-works
### [Set the time](/docs/schedule/configure#define-a-static-schedule)

The file name is the Schedule name. Cron times are UTC.

```ts [server/schedules/daily-report.ts] {2} fragment
export default defineSchedule({
  cron: '0 8 * * *',
  run({ scheduledAt }) {
    console.log('Report for', scheduledAt.toISOString())
  },
})
```

| Schedule | Status | Log |
| --- | --- | --- |
| `daily-report` | `completed` | `Report for 2026-12-01T08:00:00.000Z` |

### [Start one from code](/docs/schedule/server-api#start-a-schedule-from-code)

A Schedule without `cron` waits for your code. It runs once, at the time you pass.

```ts [server/api/reminders.post.ts] {1} fragment
const [error, schedule] = await useSchedule('reminder').start({ at, payload: { text } })
if (error) throw error
return { id: schedule.id }
```

| When | `get(id)` returns |
| --- | --- |
| Before `at` | The Schedule, with its `at` and `payload` |
| After the run | `SCHEDULE_NOT_FOUND`; the run stays in the history |
::

## Use it when

| You need | Use |
| --- | --- |
| Recurring cron jobs or user-scheduled timers | Schedule |
| Event-driven background jobs after a request | [Queue](/docs/queue) |
| Multi-step durable runs with status checks | [Workflow](/docs/workflow) |

## Hosts

::support-matrix{rows="schedule"}
::

## Limits

- A run can repeat, so make its external effects safe to repeat.
- Process Runtime polls every minute. KV and Default Database [retention](/docs/schedule/configure#keep-run-history-for-a-limited-time) defaults to 30 days, keeping the latest repeating run. `list()` returns 1–100 items per page.
- Started schedules require `@vite-hub/workflow`, run cron schedules in 6-hour windows, and are unsupported on Netlify and Deno.
- Vercel requires `CRON_SECRET`; Hobby runs crons at most once a day. Retries wait inside one host invocation.

See [Schedule hosts](/docs/schedule/hosts) and [Schedule errors](/docs/schedule/server-api#errors).

## Next

- [Schedule your first task](/docs/schedule/get-started)
- [Read the Schedule server API](/docs/schedule/server-api)
- [Run OS timers](/docs/schedule/os-timers)

::agent-only
Import `defineSchedule` and `useSchedule` from `vite-hub/schedule`. Enable with `vitehub add schedule` (`schedule: true` in `vitehub()`).

Place Schedule Definitions in `server/schedules/<name>.ts`. Write `cron` and `timeZone` as string literals so the build can generate host cron config. For user-picked times, omit `cron`, enable `workflow: true` with `@vite-hub/workflow`, and call `useSchedule(name).start({ at | cron, timeZone, payload })`.

`useSchedule()` methods return `[error, data]`. Key codes: `SCHEDULE_NOT_STARTABLE`, `SCHEDULE_NOT_FOUND`, `SCHEDULE_OPERATION_UNSUPPORTED`, `SCHEDULE_PAYLOAD_INVALID`, `SCHEDULE_WORKFLOW_MISSING`, `SCHEDULE_CRON_UNSUPPORTED`. Check `useSchedule(name).capabilities` before calling host-dependent methods.

Test manually with `vitehub schedule run <name>` and inspect runs with `vitehub schedule runs list`.
::
