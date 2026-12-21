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

## Run history

- The Node Process Runtime stores runs in KV when configured, in the Default Database (`vitehub_schedule_kv`) otherwise, or in memory if neither is configured.
- Nitro-owned Cloudflare and Vercel cron wakes record runs in `vitehub_schedule_kv` when a Default Database is configured. Standalone cron output, Netlify, Deno, and Nitro cron wakes without that Database do not record static cron runs.
- On Cloudflare, standalone output or the absence of a Default Database leaves manual and started Schedule run records in the isolate that wrote them, even with KV. See [Schedule hosts](/docs/schedule/hosts) for CLI and Console access.

## Handle errors

`useSchedule(name)` runtime methods (`run()`, `start()`, `get()`, `list()`, `cancel()`) return `[error, data]`. Build, Definition, and configuration checks throw.

- A method unsupported on the current host returns `SCHEDULE_OPERATION_UNSUPPORTED` with `driver`, `operation`, and `reason` in `error.data`. Check `useSchedule(name).capabilities` first ([Schedule hosts](/docs/schedule/hosts#capabilities)).
- When a Schedule handler throws on its final retry, ViteHub logs `[vitehub:schedule] Schedule "<name>" failed`, finishes any other Schedules on that cron tick, and rejects the wake so the host marks the invocation failed.

See [Schedule diagnostics](/docs/schedule/diagnostics) for every code and fix.
