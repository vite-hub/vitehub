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

## Use it when

| You need | Use |
| --- | --- |
| Recurring cron jobs or user-scheduled timers | Schedule |
| Event-driven background jobs after a request | [Queue](/docs/queue) |
| Multi-step durable runs with status checks | [Workflow](/docs/workflow) |

## Hosts

::support-matrix{rows="schedule"}
::

## What you get

- [One file per schedule](/docs/schedule/configure#define-a-static-schedule): add files in `server/schedules`. Cron uses UTC unless you set an IANA `timeZone` literal.
- [Start from code](/docs/schedule/server-api#start-a-schedule-from-code): omit `cron` and call `useSchedule(name).start()` for user timers backed by Workflow.
- [Retries and timeouts](/docs/schedule/configure#schedule-definition-options): set `retries` and `timeout` per file across all hosts.
- [Manual runs](/docs/schedule/hosts#run-and-inspect-schedules-during-development): run any static schedule on demand with `vitehub schedule run <name>` unless `manual: false`.
- [Shared leases](/docs/schedule/configure#run-on-more-than-one-server): Node replicas coordinate through the Default Database while a lease is held. Make external effects idempotent.

## Limits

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
