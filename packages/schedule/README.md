# @vite-hub/schedule

[![npm version](https://img.shields.io/npm/v/@vite-hub/schedule)](https://npmx.dev/package/@vite-hub/schedule)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/schedule)](https://npmx.dev/package/@vite-hub/schedule)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/schedule` discovers recurring work, generates cron output for supported hosts, and can run Static Schedule Definitions in one long-lived process.

## Choose the package

Install `vite-hub` and `@vite-hub/schedule` for an application. `vite-hub` exposes application imports under `vite-hub/schedule` and loads Schedule from the app.

```sh
pnpm add vite-hub @vite-hub/schedule
```

A file in `server/schedules/` turns Schedule on in the framework integration. Install the owner package directly when a library needs Schedule without the framework distribution:

```sh
pnpm add @vite-hub/schedule
```

Direct integrations use `@vite-hub/schedule`, `@vite-hub/schedule/internal/runtime`, and `@vite-hub/schedule/vite`. The last one exports `hubSchedule()`, the plugin that `vitehub({ schedule })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). Add `@vite-hub/kv` when using the KV Schedule Run store through `@vite-hub/schedule/internal/runtime/kv` or the generated Process Runtime. Static Schedule Definitions, memory stores, and custom `ScheduleKVStorage` implementations do not require KV.

Both packages require Node.js 24.15 or newer.

## Run one occurrence

This smoke test uses the direct owner-package import. If the application installed `vite-hub`, use `vite-hub/schedule` for the Definition and `useSchedule`. It defines a Static Schedule and executes one fixed occurrence without a Vite config or hosted scheduler.

```ts
import { defineSchedule } from "@vite-hub/schedule";
import { executeStaticSchedule } from "@vite-hub/schedule/internal/runtime";

const dailyReport = defineSchedule({
  cron: "0 8 * * *",
  run({ scheduledAt }) {
    console.log(`Report scheduled for ${scheduledAt.toISOString()}`);
  },
});

const run = await executeStaticSchedule({
  cron: dailyReport.cron,
  definition: dailyReport,
  name: "daily-report",
  scheduledAt: new Date("2026-08-27T08:00:00.000Z"),
});

console.log(run.status);
```

```txt
Report scheduled for 2026-08-27T08:00:00.000Z
completed
```

The example uses the default in-memory Schedule Run store. It proves `run` and the run bookkeeping, but it does not install a recurring wake or generate Provider Output.

## User reference

- [Define a static schedule](https://vitehub.dev/docs/schedule/configure#define-a-static-schedule) and [Configure the Vite Integration](https://vitehub.dev/docs/schedule/configure#configure-the-vite-integration) for discovery (`server/schedules/<name>.ts` or `src/<name>.schedule.ts`), Nuxt integration, and Process Runtime options.
- [Start a Schedule from code](https://vitehub.dev/docs/schedule/server-api#start-a-schedule-from-code) and [Schedule hosts](https://vitehub.dev/docs/schedule/hosts#capabilities) for `useSchedule(name)`, started Schedules on Workflow, and driver capabilities.
- [Run a static schedule in a time zone](https://vitehub.dev/docs/schedule/configure#run-a-static-schedule-in-a-time-zone) and [Run the work once per occurrence](https://vitehub.dev/docs/schedule/configure#run-the-work-once-per-occurrence) for `timeZone`, DST handling, occurrence IDs, and host timestamp estimates.
- [Run on more than one server](https://vitehub.dev/docs/schedule/configure#run-on-more-than-one-server) and [Keep run history for a limited time](https://vitehub.dev/docs/schedule/configure#keep-run-history-for-a-limited-time) for multi-server leases and KV retention.
- [OS timers](https://vitehub.dev/docs/schedule/os-timers) for `@vite-hub/schedule/os` (`installOsSchedule`, `unit.status()`, `unit.uninstall()`, `osScheduleStatus`, `uninstallOsSchedule`).
- [Run and inspect Schedules during development](https://vitehub.dev/docs/schedule/hosts#run-and-inspect-schedules-during-development) and [Run a Definition now](https://vitehub.dev/docs/schedule/server-api#run-a-definition-now) for CLI commands, Console operations, and manual runs.
- [See Schedule runs in logs](https://vitehub.dev/docs/schedule/server-api#see-schedule-runs-in-logs) and [Schedule limits and errors](https://vitehub.dev/docs/schedule/limits-and-errors) for evlog events and error codes.

## Contributor contracts and host invariants

- **Weekday conversion**: Write weekdays as standard cron numbers, 0 to 6 from Sunday. Cloudflare and Deno number weekdays 1 to 7 from Sunday, so their output writes weekday names: `0 4 * * 1-5` becomes `0 4 * * MON,TUE,WED,THU,FRI`.
- **Time zone expansion**: A dynamic `timeZone` in a host cron build fails with `SCHEDULE_R0003`. Host UTC cron output covers every offset of the time zone in the next two years; rebuild when a time zone changes its rules. When a local time moves to another UTC day, the UTC cron wakes every day, or on the shifted weekdays, and the runtime checks the local date. Skipped DST times follow RFC 5545 and `Temporal` semantics.
- **Process Runtime**: `concurrency` limits runs only inside that process. If the same app ships to a host without Workflow, set `schedule: { timers: false }` for that build: ViteHub keeps the cron jobs and skips Definitions without a cron. Only call `start()` on hosts with timers. With `VITEHUB_INSTANCES` greater than 1, a Node server with a Postgres or remote libSQL Default Database reports Schedule as `shared` at boot. With the Process Runtime, `providerOutput: false` records the same wake ownership as `"auto"`. The Process Runtime uses [`cron-schedule`](https://github.com/P4sca1/cron-schedule).
- **Custom long-running host**: Call `installProcessScheduleRuntime({ registry, scheduleRunStore, leases, prefix })` from `@vite-hub/schedule/internal/runtime/process`. Pass the same shared `LeaseStore` and `prefix` (default `vitehub:schedule`) to every process of one app. Without `leases`, it uses `createMemoryLeaseStore()`, which is for one process only. Call and await `controller.close()` during shutdown: it waits for active runs and their `waitUntil()` work, then stops the timer, without deleting Schedule Definitions or run history. The generated Nitro Process Runtime registers the same close operation with ViteHub shutdown (see [graceful shutdown](../runtime/README.md)).
- **Run stores and retention**: See [Storage](https://vitehub.dev/docs/schedule/configure#storage) for memory, KV, and custom stores. Cloudflare KV deletes a value at the earliest 60 seconds after it is written. Custom stores must apply `listRuns({ scheduleId, idPrefix, limit })` filters before the limit. The KV store answers the Process Runtime's `listRuns({ scheduleId, idPrefix: "srun_static_", limit: 1 })` lookup with at most two key reads and no listing; general history queries still list index keys.
- **`manual` option**: Discovery reads `manual` as a literal boolean from directly exported Definitions. Spreads, computed or escaped keys, and metadata getters or methods fail with the source file and line.
- **Inspection and manual time**: `vitehub inspect definitions` reads cron and time zone from the source file and shows `Not a static string` for a value that it cannot read there. `vitehub schedule run <name> --at <ISO date-time>` runs a schedule as if the cron fired at that timestamp and records `scheduledAt`.

## Import runtime helpers

The main `@vite-hub/schedule` entry exports `defineSchedule`, `useSchedule`, and public types. Import the driver capabilities from `@vite-hub/schedule/capabilities`. Import execution, storage, and runtime state helpers from `@vite-hub/schedule/internal/runtime`. Import `installProcessScheduleRuntime` from `@vite-hub/schedule/internal/runtime/process`. Import `installOsSchedule`, `osScheduleStatus`, and `uninstallOsSchedule` from `@vite-hub/schedule/os`. Import `discoverScheduleDefinitions` from `@vite-hub/schedule/vite` when writing a build integration. Applications use `vite-hub/schedule`. The `internal` entries are for ViteHub wiring and can change in any release.

Static Schedule execution logs each failed `run` as `[vitehub:schedule] Schedule "<name>" failed` with the message, stack, status, and cause chain. The other schedules on the same cron still finish. The run rejects with the error, or with an `AggregateError` when several failed.

`executeSchedule()` accepts `captureHandlerFailure: true` to return the persisted failed run after an error in `run`. Pre-execution guards still throw.

## Documentation and support

- Read the [Schedule guide](https://vitehub.dev/docs/schedule) for every public import, Runtime Helper, store, and Vite option.
- Check [Provider Output](https://vitehub.dev/docs/reference/provider-output) for generated files and deployment inspection.
- Check [runtime and host support](https://vitehub.dev/docs/hosts/support-matrix) for current proof and host qualifications.
- Report package problems in the [ViteHub issue tracker](https://github.com/vite-hub/vitehub/issues).
