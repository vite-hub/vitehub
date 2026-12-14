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

A file in `server/schedules/` turns Schedule on in the framework integration. Import application helpers from its feature path:

```ts
// vite.config.ts
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({ host: "cloudflare" })],
});
```

```ts
import { defineSchedule } from "vite-hub/schedule";
```

Install the owner package directly when a library needs Schedule without the framework distribution.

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

## Discover a static schedule

Turn Schedule on in `vitehub()`.

```ts
// vite.config.ts
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({ schedule: true })],
});
```

Then export a definition from `server/schedules/<name>.ts` or `src/<name>.schedule.ts`.

```ts fragment
// server/schedules/daily-report.ts
import { defineSchedule } from "@vite-hub/schedule";

export default defineSchedule({
  cron: "0 8 * * *",
  async run({ scheduledAt, waitUntil }) {
    await sendDailyReport(scheduledAt);
    waitUntil(recordDelivery());
  },
});
```

Static Schedule Definitions use five-field cron expressions. The cron uses UTC unless the definition sets `timeZone` to an IANA name, such as `Europe/Madrid`. `timeZone` works with the Process Runtime and with every host's cron output.

The integration can generate host-specific output for Cloudflare Cron Triggers, Vercel Cron Jobs, Netlify Scheduled Functions, standalone `Deno.cron`, Nitro's Cloudflare schedule hook, Vercel cron routes in Nitro's server function, and Netlify Scheduled Functions that run in Nitro's server bundle. A build writes only the output of its host: Nitro's resolved preset, or else `nitro.preset`, `NITRO_PRESET`, `SERVER_PRESET`, or `VITEHUB_HOST`. It writes the output of every host only when no host is known. Host selection, local execution, deployment proof, limits, and billing still come from the selected host. Check the [runtime and host support matrix](https://vitehub.dev/docs/hosts/support-matrix) before deploying. Write weekdays as standard cron numbers, 0 to 6 from Sunday. Cloudflare and Deno number weekdays 1 to 7 from Sunday, so their output writes weekday names: `0 4 * * 1-5` becomes `0 4 * * MON,TUE,WED,THU,FRI`.

Applications that use the framework distribution turn Schedule on with a file in `server/schedules/`, with no `schedule` key, and import the definition helper from `vite-hub/schedule`. On Deno, the build writes standalone cron output and a `.output/main.ts` entrypoint that loads it before the Nitro server.

Nuxt projects enable Schedule with `vite-hub/nuxt` and a file in `server/schedules/`. The module installs the Vite integration and merges Schedule output into Nitro config.

## Start a Schedule from code

Leave out `cron` when your users pick the time, such as a reminder. Code then starts the Definition with `useSchedule(name).start()`, once at `at` or on a `cron` in a `timeZone`, and `run` gets `payload`. Add a Standard Schema as `schema` to check the payload. `start()` and `run()` return `SCHEDULE_PAYLOAD_INVALID` when it fails.

```ts
// server/schedules/reminder.ts
import { defineSchedule } from "@vite-hub/schedule";

export default defineSchedule({
  run({ payload }) {
    console.log("Reminder", payload);
  },
});
```

```ts
import { useSchedule } from "@vite-hub/schedule";

const reminders = useSchedule("reminder");
const [error, reminder] = await reminders.start({ at: "2026-11-08T09:00:00Z", payload: { text: "Call Ana" } });
const [, standUp] = await reminders.start({ cron: "0 9 * * 1-5", timeZone: "Europe/Madrid", payload: { text: "Stand-up" } });
const [, page] = await reminders.list({ limit: 20 });
await reminders.cancel(standUp!.id);
```

The build writes the discovered names to `.vitehub/schedule.d.ts`. `useSchedule()` takes a `ScheduleName`, so a typo fails typecheck. A `string` that code reads at runtime still type-checks.

The methods return `[error, data]` and do not throw. `list()` returns a page, `{ items, cursor }`. `useSchedule(name).capabilities` tells what the driver of the host can do, and `vitehub inspect capabilities schedule` prints the same data. Started Schedules run on Workflow. When a Definition has no `cron`, the build adds the internal Workflow `vitehub/schedule-timers`, and each started Schedule is one Workflow instance. A one-time Schedule sleeps until `at`. A cron Schedule runs the occurrences of a 6-hour window, then starts the instance of the next window. Install `@vite-hub/workflow` and enable `workflow` in `vitehub()`, or the build fails with `SCHEDULE_WORKFLOW_MISSING`. If the same app ships to a host without Workflow, set `schedule: { timers: false }` for that build. ViteHub keeps the cron jobs and skips Definitions without a cron. Only call `start()` on hosts with timers.

What works depends on the Workflow driver of the host:

| Host | `start`, `get`, `cancel` | `list` | `details` |
| --- | --- | --- | --- |
| Node, Docker, and local dev | Yes | Yes | Yes |
| Cloudflare | Yes | No. The Workflow binding cannot list instances. | No |
| Vercel | Yes | Yes | No |
| Netlify | No. There is no Workflow driver. | No | No |
| Deno | No. `Deno.cron` runs without Nitro plugins. | No | No |

When `details` is `false`, `get()` and `list()` return only `id`, `name`, and `createdAt`, because the driver does not return the payload of an instance. An operation that the host cannot do returns `SCHEDULE_OPERATION_UNSUPPORTED` with the reason. `vitehub schedule start` and `cancel` and the Console Schedules page show and change started Schedules. `vitehub schedule cancel <id>` reads the Definition name from the id. `vitehub schedule list` lists them after the Static Schedule Definitions. Read the [server API](https://vitehub.dev/docs/schedule/server-api#start-a-schedule-from-code) for the delivery rules.

## Understand time zones

The value of `timeZone` must be an IANA name. Abbreviations such as `PST` and numeric offsets such as `+01:00` are rejected. The Process Runtime accepts any expression, such as a shared constant. Host cron output reads `timeZone` from the source file at build time, so write it as a string literal there. A dynamic value fails the build with `SCHEDULE_R0003`.

Cloudflare, Vercel, Netlify, and Deno read cron in UTC only. For a Schedule with a `timeZone`, the build writes a UTC cron that covers every offset of the time zone in the next two years, and the runtime checks the local time on each wake. `0 8 * * *` in `Europe/Madrid` becomes `0 6,7 * * *`: the host wakes the Schedule twice a day, and the Schedule runs at the wake that is 08:00 in Madrid. When a local time moves to another UTC day, the UTC cron wakes every day, or on the shifted weekdays, and the runtime checks the local date. A `cron` override in the build config replaces both the cron and the time zone: the host runs the override in UTC. Rebuild when a time zone changes its rules.

On daylight saving time changes, every host and the Process Runtime behave the same:

- A local time that the clock skips runs once, shifted by the length of the gap, as RFC 5545 and `Temporal` read it. `30 2 * * *` in `Europe/Madrid` runs at 03:30 on the spring-forward day.
- A local time that occurs twice runs once, at its first occurrence, when the cron sets a fixed minute and hour. A cron with `*` in the minute or hour field runs on elapsed time, so it also runs in the repeated hour.

## Run a Schedule once per occurrence

Each run gets `id`, `srun_static_<name>_<scheduledAt ISO>` for a run on `cron`. Cloudflare supplies the scheduled timestamp, and the Process Runtime records each occurrence. Repeated deliveries of those occurrences keep the same `id`. Pass it to Email, a Channel `send()`, or a Queue on Vercel or the local driver to dedupe work with the same key:

```ts fragment
export default defineSchedule({
  cron: "0 7 * * *",
  timeZone: "Europe/Stockholm",
  async run({ id }) {
    const [error] = await email.send({ from, to, subject: "Today's lesson", text, idempotencyKey: id });
    if (error) throw error;
  },
});
```

The Process Runtime also stores one run per occurrence, so it does not run a repeated wake again. Host cron output does not store runs.

Vercel, Netlify, and Deno do not supply a scheduled timestamp to these entries. They estimate `scheduledAt` as the latest host UTC cron match within the previous day, or the current minute when none matches. A late delivery or retry after another host cron match can get a different key. Time-zone filtering uses that estimate too: a summer Madrid 06:00 wake delivered after the extra 07:00 wake can be skipped. These hosts cannot guarantee occurrence identity or dedupe across that boundary. Use an application business key for side effects that must dedupe across delays and retries.

## Run schedules in the server process

The generated Process Runtime runs each Static Schedule Definition on its cron inside the Node.js process. It records Schedule Runs in the default KV store. Use it on long-lived servers, one or more. `vitehub({ host: "node", schedule: true })` turns it on for you. To set its options, pass `runtime`:

```ts
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    vitehub({
      host: "node",
      kv: true,
      schedule: {
        runtime: {
          driver: "process",
          prefix: "my-app:schedule",
        },
      },
    }),
  ],
});
```

Its defaults are prefix `vitehub:schedule`, scan `interval` of `"1m"`, concurrency `1`, `catchUp` of `"1h"`, and `leaseTtl` of `"1m"`. These options are duration strings, and a bare number fails with `RUNTIME_DURATION_INVALID`. The interval cannot exceed one minute. `concurrency` limits runs only inside that process. A queued occurrence can start while its scheduled minute is within `catchUp` of the current minute; older queued work is dropped. With `catchUp: "0s"`, it can start only in its scheduled minute. After a restart, the runtime runs the due minutes that no process checked, within `catchUp`, for each Schedule that already has a run. Run ids are deterministic, so a minute that already ran does not run again. Request-scoped and serverless hosts must not use the Process Runtime because the process may stop between requests.

### Run on more than one server

Every server checks every Schedule. Before a server runs an occurrence, it takes a lease on the key `<prefix>/schedule/<run id>`, such as `vitehub:schedule/schedule/srun_static_daily_2026-11-09T08:00:00.000Z`. The prefix is `runtime.prefix`, which defaults to `vitehub:schedule`. Use a different prefix for each app that shares a Database, and the same prefix on every server of one app. One server gets the lease and runs the occurrence while it holds that lease. The others skip it and try again at their next scan. Started Schedules do not use these leases, because each one is a Workflow instance. Manual runs have their own run id, so the server that gets the request runs them once.

- The server that holds the lease renews it every third of `leaseTtl`, from the time it gets the lease until the run ends. When the run ends, it writes a done marker (`<prefix>/schedule/<run id>/done`) and frees the lease. The marker lasts for `catchUp` plus `leaseTtl` plus two minutes, so a server that starts later does not run the occurrence again. If the marker write fails, the server reports the error and tries to extend its claim for the same time, without releasing it. If that also fails, another server can run the occurrence after the claim expires. A server that reads the done marker at or after `catchUp` plus `leaseTtl` plus two minutes after the scheduled minute does not run the occurrence, because a missing marker no longer proves that it did not run.
- If the server loses the Database, or its event loop pauses, for two thirds of `leaseTtl` or longer, its lease can expire while its `run` still runs. A renewal starts a third of `leaseTtl` after the previous one, so a renewal that waits for the rest of the TTL comes too late. Another server can run the same occurrence at the same time. The runtime reports renewal failures, but cannot stop `run` or undo its effects. Choose a TTL longer than one and a half times the longest expected pause, and make external effects idempotent.
- If the lease store fails before a run starts, the server reports the error and retries at its next scan while the occurrence is inside `catchUp`.
- A failed run follows its `retries`, as on one server. Without `retries`, it is final and no server retries it.
- When a server stops during a run, for example after a crash, its lease ends after `leaseTtl`. Then another server runs the occurrence, unless it has a done marker. A server that found the lease held tries the occurrence again until `catchUp` plus `leaseTtl` plus one minute after its scheduled minute, also with `catchUp: "0s"`. With shared run history, the run gets a new attempt, and the stopped attempt is marked as failed. So a `run` that started before the stop runs again: a Schedule occurrence runs at least once, not exactly once, when a server stops after its `run` starts and before it saves the end of the run. This also works when every server restarts: at start, a server reads the runs inside `catchUp` that are still pending or running, and tries them again.

The generated runtime keeps the leases in the `vitehub_leases` table of the Default Database, through `useLeases()` from `@vite-hub/database`. That works on Postgres, with postgres.js or node-postgres, remote libSQL, and D1. With `VITEHUB_INSTANCES` greater than 1, a Node server with a Postgres or remote libSQL Default Database reports Schedule as `shared` at boot. A local libSQL file is safe for one server process only, because `@libsql/client` can lose writes when several processes write to one file. The server prints a warning at the first lease in that case. Without a Database, the leases stay in memory and the build reports the hint `SCHEDULE_PROCESS_CLAIMS_IN_MEMORY` in its output and in `.vitehub/hints.json`: each server then runs every occurrence, so run one server only. The run history stays in KV. Use a KV store that all servers share, such as Upstash, so catch-up and the Console see the runs of every server.

With the Process Runtime, the default `providerOutput: "auto"` emits no host Provider Output, so the process owns Static Schedule wakes. Set `providerOutput: "standalone"` or `"nitro"` to move Static Schedule wakes to that Provider Output. `providerOutput: false` records the same wake ownership as `"auto"` in this configuration.

A custom long-running host can call `installProcessScheduleRuntime({ registry, scheduleRunStore, leases, prefix })` from `@vite-hub/schedule/internal/runtime/process`. Pass the same shared `LeaseStore` and prefix to every process of one app. `prefix` defaults to `vitehub:schedule`; use the same prefix for the app's Schedule stores. Without `leases`, it uses `createMemoryLeaseStore()`, which is for one process only. Call and await `controller.close()` during shutdown. It waits for active runs and their `waitUntil()` work, then stops the timer. It does not delete Schedule Definitions or run history. The generated Nitro Process Runtime registers the same close operation with ViteHub shutdown. See [graceful shutdown](../runtime/README.md).

## Install an OS timer

A CLI or a desktop tool has no server that stays on. `@vite-hub/schedule/os` installs the cron of a Schedule as a systemd timer on Linux, a launchd job on macOS, or a Task Scheduler task on Windows. The operating system then starts your command at each time.

```ts
// src/cli.ts
import { defineSchedule } from "@vite-hub/schedule";
import { installOsSchedule } from "@vite-hub/schedule/os";

const photoSync = defineSchedule({
  cron: "0 * * * *",
  timeZone: "Europe/Madrid",
  run() {
    console.log("Syncing photos");
  },
});

const [error, unit] = await installOsSchedule("photo-sync", photoSync, {
  command: [process.execPath, process.argv[1], "sync"],
});
if (error) throw error;
console.log(unit.changed ? unit.files : "The timer is up to date.");
```

`command[0]` must be an absolute path. An install with the same input changes nothing. `unit.status()` and `unit.uninstall()` read and remove the timer. A cron or time zone that the OS cannot run exactly returns a typed error, such as `SCHEDULE_OS_TIME_ZONE_UNSUPPORTED`. Read [OS timers](https://vitehub.dev/docs/schedule/os-timers) for scopes, logs, catch-up, and time zones.

## Choose storage

Schedule Runs record manual runs and Process Runtime runs. Provider cron output runs `run` without a run record.

The memory store is the default for direct calls. It is process-local and loses Schedule Run history on restart. Use `createKVScheduleRunStore({ kvStore })` when runs must survive a restart. The factory requires an explicit `ScheduleKVStorage`. To use ViteHub KV, install `@vite-hub/kv` and import the adapter explicitly:

```ts
import { createKVScheduleRunStore } from "@vite-hub/schedule/internal/runtime"
import { scheduleKVStorage } from "@vite-hub/schedule/internal/runtime/kv"

const scheduleRunStore = createKVScheduleRunStore({ kvStore: scheduleKVStorage })
```

Generated Process Runtime wiring selects this adapter automatically. Use `setScheduleRunStore(store)` to install a custom `ScheduleRunStore`.

### Keep run history for a limited time

The KV store starts the `retention` TTL after a run finishes and a newer run of the same Schedule and source replaces it, in either order. One-shot Schedules (`useSchedule(name).start({ at })`) start the TTL when their run finishes. Pending and running records have no TTL. The newest run of each repeating Schedule and source stays available for catch-up.

```ts
import { createKVScheduleRunStore } from "@vite-hub/schedule/internal/runtime"
import { scheduleKVStorage } from "@vite-hub/schedule/internal/runtime/kv"
import { vitehub } from "vite-hub"

vitehub({ schedule: { retention: "7 days", runtime: { driver: "process" } } })
createKVScheduleRunStore({ kvStore: scheduleKVStorage, retention: "7 days" })
```

`retention` defaults to 30 days or `runtime.catchUp`, whichever is longer. An explicit value must be longer than zero and not shorter than `runtime.catchUp`, or the build fails with `SCHEDULE_RETENTION_TOO_SHORT`. A new value applies to runs whose TTL starts after the change. Cloudflare KV deletes a value at the earliest 60 seconds after it is written. A custom `ScheduleKVStorage` that ignores the `ttl` option of `set()` keeps every run. The memory store keeps runs until the process stops.

Custom stores must apply the `listRuns({ scheduleId, idPrefix, limit })` filters before the limit. The KV store answers the Process Runtime's `listRuns({ scheduleId, idPrefix: "srun_static_", limit: 1 })` lookup with at most two key reads and no listing. General history queries still list index keys.

When upgrading an existing shared KV store to retention, stop all old Schedule processes and writers before starting the new version. Back up the KV store, start one new process and let it open the run history before starting other replicas. The first history access rebuilds the indexes and removes the old layout. Do not mix versions against the same KV prefix.

## Run and inspect schedules

Schedule contributes the `schedule.runs`, `schedule.attempts`, `schedule.run`, `schedule.list`, `schedule.start`, and `schedule.cancel` operations. They are the `vitehub schedule runs list [id] [--limit <n>]`, `runs get <runId>`, `run <name>`, `list [name]`, `start <name>`, and `cancel <id>` commands, and the Console runs them too. Each command accepts `--json` and `--url`. Without `--url` the command calls the dev server of the project, whose Nitro runtime owns the same stores and registry as the running app.

Every Static Schedule Definition can run on demand with `vitehub schedule run <name>`. Set `manual: false` to allow only its cron. The name is the discovered schedule file name. Add `--url <app-url>` to run it on a deployment that enables `console.invoke`. The command signs the call with `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>`, so a CI job needs only that secret. `vitehub secret console-key ci` prints a new key pair. Server code can call `useSchedule(name).run()` from `@vite-hub/schedule`. It reads the generated registry and returns `[error, run]`. A failed `run` gives a run with `status: "failed"`. An unknown name, a Definition with `manual: false`, an invalid `scheduledAt`, or a failed run store gives `error`. Each manual run gets a new `srun_manual_` id.

Add `--at <ISO date-time>` to run it as if the cron fired at that time, for example `vitehub schedule run close-month --at 2026-01-31T23:59:00Z`. `run` gets the time as `scheduledAt`, and the run records it, so `vitehub schedule runs list` lists it under that time. `run()` takes the same value as `scheduledAt`. The value needs `Z` or an offset. A value without a time zone, a date only, or a day that does not exist fails with `SCHEDULE_INVALID_SCHEDULED_AT` before `run` starts. `run()` returns it as `error`. The time is not checked against the cron. Manual runs do not advance the Process Runtime's catch-up cursor, even when their scheduled time is in the future.

Discovery reads `manual` as a literal boolean from directly exported Definitions. Use identifier keys or quoted keys without escape sequences. Spreads, computed keys, escaped keys, and metadata getters or methods fail with the source file and line.

The Console Schedules section lists Schedule Definitions with their cron, time zone, and manual state. It reads them at build time. When the server runs the Process Runtime, the cron and time zone come from the loaded Definitions on each request, so they are the values that the runtime uses. `vitehub inspect definitions` reads them from the source file and shows `Not a static string` for a value that it cannot read there. Use `vitehub schedule runs list <name>` to list the runs that the runtime recorded. The CLI and the Console redact credentials in error messages.

## Runs in logs

With the evlog Nitro module registered, each Schedule run inside Nitro gets its own evlog event, `schedule: { name, source, scheduledAt, ms, outcome }`, with the error when it fails. Standalone provider wakes do not send these events. This includes Deno cron wakes by default, and Cloudflare, Vercel, or Netlify when you select standalone output. Without evlog, failures go to the console. See [Server API](https://vitehub.dev/docs/schedule/server-api#see-schedule-runs-in-logs).

On Cloudflare, Nitro records cron runs in the table `vitehub_schedule_kv` when the app has a default or only Database. The CLI and Console list these runs like on other hosts. Standalone Schedule Workers and Nitro cron wakes without a Default Database do not record static cron runs. The build prints `SCHEDULE_RUNS_IN_WORKER_MEMORY` for those cases. Without recording, records for manual runs and runs of Schedules started with `useSchedule(name).start()` stay in the isolate that wrote them, even with KV.

## Import runtime helpers

The main `@vite-hub/schedule` entry exports `defineSchedule`, `useSchedule`, and public types. Import the driver capabilities from `@vite-hub/schedule/capabilities`. Import execution, storage, and runtime state helpers from `@vite-hub/schedule/internal/runtime`. Import `installProcessScheduleRuntime` from `@vite-hub/schedule/internal/runtime/process`. Import `installOsSchedule`, `osScheduleStatus`, and `uninstallOsSchedule` from `@vite-hub/schedule/os`. Import `discoverScheduleDefinitions` from `@vite-hub/schedule/vite` when writing a build integration. Applications use `vite-hub/schedule`. The `internal` entries are for ViteHub wiring and can change in any release.

Static Schedule execution logs each failed `run` as `[vitehub:schedule] Schedule "<name>" failed` with the message, stack, status, and cause chain. The other schedules on the same cron still finish. The run rejects with the error, or with an `AggregateError` when several failed.

`executeSchedule()` accepts `captureHandlerFailure: true` to return the persisted failed run after an error in `run`. Pre-execution guards still throw.

## Documentation and support

- Read the [Schedule guide](https://vitehub.dev/docs/schedule) for every public import, Runtime Helper, store, and Vite option.
- Check [Provider Output](https://vitehub.dev/docs/reference/provider-output) for generated files and deployment inspection.
- Check [runtime and host support](https://vitehub.dev/docs/hosts/support-matrix) for current proof and host qualifications.
- Report package problems in the [ViteHub issue tracker](https://github.com/vite-hub/vitehub/issues).

The Process Runtime uses [`cron-schedule`](https://github.com/P4sca1/cron-schedule). Vite uses the same parser to check literal crons for Schedules run by the Process Runtime in dev and at build time. The Process Runtime checks computed crons when it loads their Definitions. A cron the parser cannot read, such as one with `L` or `?`, fails with `SCHEDULE_CRON_UNSUPPORTED`. Provider builds check the host cron, including any override.
