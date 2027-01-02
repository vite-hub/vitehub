---
title: Schedule configuration
description: Configure Schedule in Vite, run schedules in a Node process, define schedules, and store run history.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Configure the Vite Integration

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'node',
    kv: true,
    schedule: {
      retention: '7 days',
      runtime: {
        driver: 'process',
        prefix: 'my-app:schedule',
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'node',
      kv: true,
      schedule: {
        retention: '7 days',
        runtime: {
          driver: 'process',
          prefix: 'my-app:schedule',
        },
      },
    }),
  ],
})
```
:::
::

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `cron` | `Record<string, string>` | Each Schedule's own cron | Cron per Schedule name for this build's host. See [Run a Schedule on another cron on one host](#run-a-schedule-on-another-cron-on-one-host). |
| `providerOutput` | `ScheduleOptions['providerOutput']` | `auto` | Controls generated provider cron output for the build's host. Values: `auto`, `standalone`, `nitro`, `false`. |
| `projectRoot` | `string` | ViteHub project root | Resolves discovered schedule files and generated registry output from a custom project root. |
| `retention` | `Duration` | `"30 days"` | How long the run store keeps a run in KV or the Default Database after a newer run of the same Schedule replaces it. The newest run of each Schedule stays. Must not be shorter than `runtime.catchUp`. See [Keep run history for a limited time](#keep-run-history-for-a-limited-time). |
| `timers` | `boolean` | `true` | Set to `false` on a host that only runs cron jobs. ViteHub skips Definitions without a cron and omits the timer Workflow. |
| `runtime` | `ScheduleProcessRuntimeOptions` | `{ driver: 'process' }` on the `node` host when `providerOutput` is `auto`. None on other hosts. | Installs the generated Nitro Process Runtime. Set it on Node to change its options. Accepts `driver: 'process'`, plus optional `prefix` (default `vitehub:schedule`), `interval` (default `"1m"`), `concurrency` (default `1`), `catchUp` (default `"1h"`), and `leaseTtl` (default `"1m"`). The three durations are strings, such as `"30s"`. A bare number fails with `RUNTIME_DURATION_INVALID`. |

Use `createScheduleNitroConfig()` when your Nitro integration merges config and needs Schedule's provider output in Nitro form.

The Process Runtime loads the discovered registry and runs each Static Schedule Definition on its cron inside the Node.js process.

- It records Schedule Runs under `runtime.prefix` in the default KV store when KV is on, in the Default Database (`vitehub_schedule_kv`) when KV is off and a Default Database is configured, and in memory otherwise. In-memory history is lost on restart. See [Run history](/docs/schedule/limits-and-errors#run-history). The runtime reports errors through Nitro and stops on Nitro shutdown.
- By default it checks once per minute, with one run at a time. `interval` cannot be more than `"1m"`.
- Each check covers the minutes since the last one that are still inside `catchUp`, plus the current minute.
- After a restart, it runs due minutes that no process checked, such as during a deploy, for each schedule that already has a run. It looks back at most one hour (`installProcessScheduleRuntime({ catchUp })`, `"0s"` turns it off).
- Run ids are fixed per minute, so a minute never runs twice.
- `runtime` and `providerOutput` are separate. Setting one does not set the other.

### Keep run history for a limited time

The KV and Default Database run stores start the `retention` TTL (set with `schedule: { retention: '7 days' }` as above) after a run finishes and a newer run of the same Schedule and source replaces it, in either order. For `useSchedule(name).start({ at })`, the TTL starts when the one-shot run finishes. Pending and running records do not expire. The newest run of each repeating Schedule and source stays available, and the Process Runtime can find the newest cron run without listing history keys.

`retention` defaults to 30 days or `runtime.catchUp`, whichever is longer. An explicit value must be longer than zero and not shorter than `runtime.catchUp`, or the build fails with `SCHEDULE_RETENTION_TOO_SHORT`. A new value applies to runs whose TTL starts after the change. A custom `ScheduleKVStorage` that ignores the `ttl` option of `set()` keeps every run.

When upgrading an existing shared KV store to retention, stop all old Schedule processes and writers first. Back up the KV store, start one new process and let it open the run history before starting other replicas. The first history access rebuilds the indexes and removes the old layout. Do not mix versions against the same KV prefix.

::warning
Do not use this driver on request-scoped or serverless hosts that may stop between requests. It scans inside the Node.js process and does not create cron, systemd, or another operating-system schedule. To let the operating system start a command on the cron, see [OS timers](/docs/schedule/os-timers).
::

### Run on more than one server

Every server checks every Schedule. While the holder keeps its lease, one server runs each occurrence. Before it runs an occurrence, a server takes a lease on `<prefix>/schedule/<run id>` in the `vitehub_leases` table of the Default Database. The prefix is `runtime.prefix`, which defaults to `vitehub:schedule`. Use a different prefix for each app that shares a Database, and the same prefix on every server of one app. The other servers skip the occurrence and try again at their next scan. These are the leases of [`useLeases()`](/docs/database/server-api#hold-a-lease). This works on Postgres, with postgres.js or node-postgres, remote libSQL such as Turso, and D1. A local libSQL file is safe for one server process only: `@libsql/client` can lose writes when several processes write to one file, so the server prints a warning at the first lease.

| Case | What happens |
| --- | --- |
| The run works for a long time | The server renews its lease every third of `leaseTtl`, from the time it gets the lease until the run ends. |
| The run ends | The server writes a done marker, `<prefix>/schedule/<run id>/done`, and frees the lease. The marker lasts for `catchUp` plus `leaseTtl` plus two minutes, so catch-up on another server does not run the occurrence again. |
| The done marker write fails | The server reports the error and tries to extend its claim for the same time as the marker, without releasing it. If that also fails, another server can run the occurrence after the claim expires. |
| A server reads the done marker late | At or after `catchUp` plus `leaseTtl` plus two minutes after the scheduled minute, the marker can have expired. The server does not run the occurrence. |
| The server loses the Database, or its event loop pauses, for two thirds of `leaseTtl` or longer | Its lease can expire while its `run` still runs. A renewal starts a third of `leaseTtl` after the previous one, so a renewal that waits for the rest of the TTL comes too late. Another server can then run the same occurrence at the same time. The runtime reports renewal failures, but cannot stop `run` or undo its effects. Choose a TTL longer than one and a half times the longest expected pause, and make external effects idempotent. |
| The lease store fails before the run starts | The server reports the error and retries at its next scan, while the occurrence is inside `catchUp`. |
| The run store fails before `run` starts | No done marker is written. The occurrence can retry after the store recovers. A one-time started Schedule stays until its `run` can start. |
| A Static occurrence waits for a free worker | It can start while its scheduled minute is inside `catchUp` of the current minute. Older queued occurrences are dropped. With `catchUp: "0s"`, queued work can start only in its scheduled minute. |
| `run` fails | The run follows its `retries`, as on one server. Without `retries`, the run is final and no server retries it. |
| The server stops during the run | Its lease ends after `leaseTtl`. Then another server runs the occurrence, unless a done marker exists. A server that found the lease held tries again until `catchUp` plus `leaseTtl` plus one minute after the scheduled minute, also with `catchUp: "0s"`. The run gets a new attempt, and the stopped attempt is marked as failed. A `run` that started before the stop runs again, so an occurrence runs at least once, not exactly once. Make external effects idempotent. |
| Every server restarts after a crash | At start, each server reads the Static Schedule runs inside `catchUp` that are still pending or running. It tries them like a held occurrence: one server runs each of them when the lease of the stopped server ends. |
| A started Schedule is due | Each occurrence takes the same lease, so one server runs it. |
| A manual run | The server that gets the request runs it once. Each manual run has its own run id. |

Without a Database, the leases stay in the memory of each server, and the build reports the hint [`SCHEDULE_PROCESS_CLAIMS_IN_MEMORY`](/docs/schedule/diagnostics/schedule_process_claims_in_memory) in its output and in `.vitehub/hints.json`. Then each server runs every occurrence, so run one server only. With a shared Default Database and no KV, every server shares run history in that Database. If you also enable KV, use a KV store that all servers share, such as Upstash, so catch-up, `vitehub schedule runs list`, and the Console see the runs of every server.

Inspect the leases with SQL, for example `select "key", owner, expires_at from vitehub_leases where "key" like 'vitehub:schedule/schedule/%'`. Replace `vitehub:schedule` with the app's prefix. `owner` is the `VITEHUB_INSTANCE_ID` of the server, or its host name, process ID, and a random part when that variable is not set.

## Run a Schedule on another cron on one host

Some hosts limit cron. Vercel Hobby runs cron jobs at most once a day. Set `cron` in that host's build config to give a schedule another cron there only:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'vercel',
    // server/schedules/cleanup.ts declares cron: '0 * * * *'
    schedule: { cron: { cleanup: '0 0 * * *' } },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'vercel',
      // server/schedules/cleanup.ts declares cron: '0 * * * *'
      schedule: { cron: { cleanup: '0 0 * * *' } },
    }),
  ],
})
```
:::
::

The keys are schedule names. The new cron replaces the declared one in the host output: Vercel and Netlify cron jobs, Cloudflare cron triggers, `Deno.cron`, and the Process Runtime on a Node server. The override runs in UTC. `vitehub inspect definitions` shows it as `Cron`, next to `Declared cron`.

The build fails with `SCHEDULE_B0008` when a name matches no schedule.

## Define a static schedule

A Static Schedule Definition is a file in `server/schedules/<name>.ts` whose `cron` the build reads to write host cron entries, as in [Write the schedule](/docs/schedule/get-started#write-the-schedule). Cron uses UTC unless you set `timeZone`, and the file name is the schedule name. To run a Schedule on your own machine instead of the app host, set `runner` to a literal machine name and build with `VITEHUB_RUNNER`. See [Run an Agent on your own machine](/docs/hosts/runners).

## Schedule Definition options

| Option | Type | Required | Description |
| --- | --- | --- | --- |
| `cron` | `string` | Yes | Five-field cron expression, evaluated in `timeZone`. |
| `run` | `ScheduleRunFunction` | Yes | Function called with the run context. |
| `runner` | `string` | No | Literal runner name, such as `'home'`. Leaves the Schedule out of the app build and runs it on that machine instead. |
| `schema` | Standard Schema | No | Checks the `payload` of `start()` and `run()`. Only a Definition without `cron` takes one. |
| `manual` | `boolean` | No | Set `false` to stop `vitehub schedule run`, Console invocation, and `useSchedule(name).run()` from running this definition outside its cron. Defaults to `true`. |
| `timeZone` | `string` | No | IANA time zone of `cron`, such as `Europe/Madrid`. Defaults to `UTC`. Works on every host. |
| `retries` | `{ limit, delay, backoff, maxDelay }` | No | Runs a failed attempt again. Durations are strings, such as `'30s'`. A number fails with `RUNTIME_DURATION_INVALID`. Defaults to no retries. Works on every host. |
| `timeout` | `Duration` | No | The longest an attempt runs, such as `'5m'`. When it passes, `signal` aborts with a `ScheduleTimeoutError` and the attempt fails. Works on every host. |

For a cron that works across hosts, use numbers, `*`, `,`, `-`, and `/`, such as `0 9 * * 1-5`. The Process Runtime also accepts month and weekday names. For Schedules run by the Process Runtime, Vite checks a literal `cron` in dev and at build time. The Process Runtime checks a dynamically computed cron when it loads the Definition. Both report [`SCHEDULE_CRON_UNSUPPORTED`](/docs/schedule/diagnostics/schedule_cron_unsupported) when the parser cannot read the cron. Provider builds instead check the effective host cron, including any override. To run on the last day of a month, use days 28-31 instead of `L` and return early in `run` when tomorrow is not the 1st.

Each retry waits inside the same invocation of the host, so keep the delays and the timeouts below the time limit of the host. The run keeps one `id`, and `attempt` counts the attempts. A host that records runs keeps one record for each attempt.

Every Static Schedule Definition can run on demand. Set `manual: false` to allow only its cron:

```ts [server/schedules/daily-report.ts] fragment
export default defineSchedule({
  cron: '0 8 * * *',
  manual: false,
  async run() {
    await sendDailyReport()
  },
})
```

## Run a static schedule in a time zone

Set `timeZone` when the cron must follow a local clock:

```ts [server/schedules/morning-brief.ts] fragment
export default defineSchedule({
  cron: '0 8 * * 1-5',
  timeZone: 'Europe/Madrid',
  async run(context) {
    await sendMorningBrief(context.scheduledAt)
  },
})
```

This runs at 08:00 in Madrid: 06:00 UTC in summer and 07:00 UTC in winter. The value must be an IANA name. Abbreviations such as `PST` and numeric offsets are rejected.

Cloudflare, Vercel, Netlify, and Deno read cron in UTC only. The build gives the host a UTC cron that covers both offsets, `0 6,7 * * 1-5` here, and the Schedule runs only at the wake that is 08:00 in Madrid. On those hosts, write `timeZone` as a string literal, because the build reads it from the source file. The process driver (`runtime: { driver: 'process' }`) also accepts an expression, such as a shared constant. A `cron` override in the build config runs in UTC and replaces the time zone.

On daylight saving time changes, every host behaves the same. A local time that the clock skips runs once, shifted by the length of the gap: `30 2 * * *` in `Europe/Madrid` runs at 03:30 on the spring-forward day. A local time that occurs twice runs once, at its first occurrence, when the cron sets a fixed minute and hour. A cron with `*` in the minute or hour field runs on elapsed time, so it also runs in the repeated hour.

## Run the work once per occurrence

A host can deliver one cron wake twice. Each run gets `id`, `srun_static_<name>_<scheduledAt ISO>` for a run on `cron`. Cloudflare supplies the scheduled timestamp, and the Process Runtime records each occurrence, so their repeated deliveries keep the same `id`. Pass it to Email, a Channel `send()`, or a Queue on Vercel or the local driver to dedupe work with the same key:

```ts [server/schedules/daily-lesson.ts] fragment
export default defineSchedule({
  cron: '0 7 * * *',
  timeZone: 'Europe/Stockholm',
  async run({ id }) {
    const [error] = await email.send({ from, to, subject: "Today's lesson", text, idempotencyKey: id })
    if (error) throw error
  },
})
```

The process driver also stores one run per occurrence and does not run a repeated wake again.

Vercel, Netlify, and Deno do not supply a scheduled timestamp to these entries. They estimate `scheduledAt` as the latest host UTC cron match within the previous day, or the current minute when none matches. A late delivery or retry after another host cron match can get a different `id`. Time-zone filtering uses that estimate too: a summer Madrid 06:00 wake delivered after the extra 07:00 wake can be skipped. These hosts cannot guarantee occurrence identity or dedupe across that boundary. Use an application business key for side effects that must dedupe across delays and retries.

Start a manual run with `vitehub schedule run <name>` (locally, on a deployment with `--url`, or from the Console; see [Run and inspect Schedules during development](/docs/schedule/hosts#run-and-inspect-schedules-during-development)). The command accepts `--json`, `--at <ISO-8601>` to set `scheduledAt`, and `--timeout <ms>` for a CLI deadline (there is no default CLI deadline, though transport and host limits apply), and `--url` [signs the call](/docs/console/signed-requests) with `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>` when set. Manual runs never move the Process Runtime's catch-up cursor, even with a future time.

Write `manual` as a literal `true` or `false` in the exported definition, with a plain or quoted key without escapes. The build does not evaluate constants, spreads, computed keys, or getters. Other forms fail with the file and line, so a `manual: false` is never dropped in silence.

`ScheduleRunContext` has `id` (the run ID), `attempt` (the attempt number, `1` first), `scheduledAt` (a `Date`), `signal` (aborts when the attempt ends), `payload`, and `waitUntil`. Run statuses are `queued`, `running`, `completed`, and `failed`, as in Workflow.

Use `waitUntil(promise)` for important work that can outlive `run`. Direct and local runs wait for it before they record the result, and a rejection fails the run like an error in `run`. The Process Runtime keeps the work after `run` returns, reports rejections to `onError`, and waits for it on close.

## Contribute Schedules from a package

A package can add a schedule from its Vite plugin, so apps do not write `server/schedules/<name>.ts`. Add `vitehub.schedules` to the plugin. Each entry has a `name` and a `definition` with the module and export of a `defineSchedule()` result:

```ts [my-package/vite.ts]
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Plugin } from 'vite'
import type { ScheduleContributingPlugin } from '@vite-hub/schedule/vite'

export function myPackage(): Plugin & ScheduleContributingPlugin {
  return {
    name: 'my-package/vite',
    vitehub: {
      async schedules({ projectRoot }) {
        const module = join(projectRoot, '.vitehub/my-package/publish-schedule.ts')
        await mkdir(dirname(module), { recursive: true })
        await writeFile(module, [
          `import { defineSchedule } from '@vite-hub/schedule'`,
          `import { publishDue } from 'my-package/server'`,
          `export default defineSchedule({ cron: '*/5 * * * *', run: () => publishDue() })`,
          '',
        ].join('\n'))
        return [{
          name: 'my-package/publish',
          definition: { module, export: 'default' },
          reason: 'Publishes scheduled documents.',
        }]
      },
    },
  }
}
```

| Field | Type | Description |
| --- | --- | --- |
| `name` | `string` | Name for `vitehub schedule run <name>` and provider output. Letters, numbers, `.`, `_`, `-`, and `/`. |
| `definition.module` | `string` | Absolute file path or `file:` URL. Package names are not accepted (see below). |
| `definition.export` | `string` | Must be `default`, the export with `defineSchedule()`. Default `default`. |
| `reason` | `string` | Optional. Why the package adds it. Shown by `vitehub inspect definitions` and the Console. |

The build reads `cron` and `manual` from source without running the module. So the module follows the [file rules](#schedule-definition-options): a direct `export default defineSchedule({ ... })` with literal options. Bundled package output rarely keeps that form, so `definition.module` must be a file and `definition.export` must be `default`. Generate the module under `.vitehub/`, as above, or ship it as source and pass `fileURLToPath(new URL('./publish-schedule.ts', import.meta.url))`.

`vitehub.schedules` accepts an array or a factory, which can be async and gets `{ root, projectRoot, serverDirs }` (`root` is the Vite root). Schedule can read it before your `config` hook runs, so compute entries in the factory, not in your hooks. The factory runs once per discovery pass and must return the same result each time. ViteHub sorts entries by name.

A package schedule works like a `server/schedules/` file on every host, also with `providerOutput: 'auto'`. Its cron goes to Cloudflare Cron Triggers, Vercel cron config, Netlify Scheduled Functions, and the Nitro wake plugin. The Node Process Runtime runs it. `vitehub schedule run`, `vitehub inspect definitions`, and the Console list it, and inspection shows the plugin and its reason.

Build errors:

- `SCHEDULE_B0006`: the name is already used by a file or another plugin. The message names both.
- `SCHEDULE_B0007`: the entry is invalid, or the module does not exist.
- `SCHEDULE_B0005`: the module has no default export of `defineSchedule()`.

`collectScheduleContributions(plugins, context)` from `@vite-hub/schedule/vite` returns the checked list for other build steps.

## Storage

Manual runs and Process Runtime runs are recorded as Schedule Runs. Nitro-owned cron wakes on Cloudflare and Vercel also record runs in `vitehub_schedule_kv` when the app has a Default Database. Other host cron wakes run `run` without a record. See [Run history](/docs/schedule/limits-and-errors#run-history) for each host's storage order.

| Store | Configure with | Nuance |
| --- | --- | --- |
| Memory Schedule Run Store | `createMemoryScheduleRunStore()` | Default. In-process history, for tests and local use only. |
| KV Schedule Run Store | `createKVScheduleRunStore({ kvStore, prefix? })` | Keeps runs and attempts in KV storage. |
| Custom Store | `setScheduleRunStore(store)` | Your own `ScheduleRunStore`. |

The KV factory needs a `ScheduleKVStorage`. For ViteHub KV, pass `scheduleKVStorage`. It lives in the owner package, so import it from `@vite-hub/schedule/internal/runtime/kv` and install `@vite-hub/kv`. Static schedules, memory stores, and custom stores do not need it.

```ts
import { createKVScheduleRunStore } from "@vite-hub/schedule/internal/runtime"
import { scheduleKVStorage } from "@vite-hub/schedule/internal/runtime/kv"

const scheduleRunStore = createKVScheduleRunStore({ kvStore: scheduleKVStorage })
```

The generated Process Runtime picks the adapter for you.
