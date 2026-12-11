---
title: Schedule limits and errors
description: Cron, retention, timeout, Workflow window, and host limits for Schedules, plus how Schedule errors work.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

Check Schedule timing limits, host constraints, and `SCHEDULE_*` error codes before deploying.

## Limits

| Limit | Value | Notes |
| --- | --- | --- |
| `cron` and `timeZone` | Static string literals | Read at build time to emit host cron output. |
| `runtime.interval` (Process Runtime) | Greater than `0s`, at most `1m` | Controls how often the Node Process Runtime checks due Schedules. |
| `retention` | Greater than `0s`, at least `runtime.catchUp` | Defaults to the greater of 30 days and `runtime.catchUp`. Shorter values fail with `SCHEDULE_RETENTION_TOO_SHORT`. |
| Started cron Schedule window | 6 hours per Workflow instance | Started Schedules (`useSchedule(name).start()`) run on the `vitehub/schedule-timers` Workflow and require `@vite-hub/workflow`. |
| `retries` and `timeout` | Bounded by host invocation timeout | Retries wait inside the same invocation; keep delays and timeouts below your host limit. |
| Vercel Hobby cron frequency | At most once per day | Requires `CRON_SECRET` in Vercel project env, or cron wakes return `401`. |
| Occurrence `scheduledAt` | Exact on Cloudflare and Process Runtime; estimated on Vercel, Netlify, and Deno | Use a business key for idempotent work on hosts that estimate `scheduledAt`. |
| Run history storage | Durable with Default Database or KV; ephemeral in memory | Memory stores lose history on restart. Cloudflare without a Default Database logs `SCHEDULE_RUNS_IN_WORKER_MEMORY`. |

## Handle errors

`useSchedule(name)` runtime methods (`run()`, `start()`, `get()`, `list()`, `cancel()`) return `[error, data]`. Build, Definition, and configuration checks throw.

- A method unsupported on the current host returns `SCHEDULE_OPERATION_UNSUPPORTED` with `driver`, `operation`, and `reason` in `error.data`. Check `useSchedule(name).capabilities` first ([Schedule hosts](/docs/schedule/hosts#capabilities)).
- When a Schedule handler throws on its final retry, ViteHub logs `[vitehub:schedule] Schedule "<name>" failed`, finishes any other Schedules on that cron tick, and rejects the wake so the host marks the invocation failed.

## Common codes

| Code | Cause |
| --- | --- |
| `SCHEDULE_DEFINITION_NOT_FOUND`, `SCHEDULE_DEFINITION_LOAD_FAILED` | Unknown Schedule name or module load failure in `server/schedules/`. |
| `SCHEDULE_INVALID_CRON`, `SCHEDULE_CRON_UNSUPPORTED` | Invalid cron expression or expression unsupported by the target host. |
| `SCHEDULE_INVALID_SCHEDULED_AT` | Missing time zone offset (`Z` or `+-HH:MM`) or invalid date-time passed to `--at` or `run()`. |
| `SCHEDULE_MANUAL_RUN_DISABLED` | Manual run attempted on a Definition with `manual: false`. |
| `SCHEDULE_NOT_STARTABLE`, `SCHEDULE_INVALID_OPTIONS`, `SCHEDULE_PAYLOAD_INVALID`, `SCHEDULE_NOT_FOUND` | Invalid `useSchedule(name).start()` target, options, schema payload, or unknown started Schedule ID. |
| `SCHEDULE_WORKFLOW_MISSING`, `SCHEDULE_STORE_MISSING` | Started Schedules used without `@vite-hub/workflow` and `workflow` enabled in `vitehub()`. |
| `SCHEDULE_RETENTION_TOO_SHORT` | Configured `retention` is zero or shorter than `runtime.catchUp`. |
| `SCHEDULE_RUNS_IN_WORKER_MEMORY` | Cloudflare build has no Default Database or uses standalone output, so runs stay in isolate memory. |

See [Schedule diagnostics](/docs/schedule/diagnostics) for every code and fix.
