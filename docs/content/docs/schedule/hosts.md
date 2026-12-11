---
title: Schedule hosts
description: What Schedules can do on Cloudflare, Vercel, Netlify, Deno and Node, with the cron output and the limits of each host.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

The same Schedule file and the same `useSchedule(name)` calls run on every host. The conformance suite runs one set of tests on each host with a fake clock: the `run` context, `retries`, `timeout`, time zones, manual runs, and started Schedules. This page lists what still differs.

## Capabilities

`useSchedule(name).capabilities` returns this table for the host of the app. A method whose flag is `false` returns `SCHEDULE_OPERATION_UNSUPPORTED`. Its `error.data` has the `driver`, the `operation`, and the `reason` from the table. `vitehub inspect capabilities schedule` prints the same data. A test checks the table against the capabilities of each driver, so the two cannot differ.

| Capability | Cloudflare | Vercel | Netlify | Deno | Process (Node and Docker) |
| --- | --- | --- | --- | --- | --- |
| `catchUp` | No. Each Cron Trigger checks its own minute only. | No. Vercel Cron calls the route for the current time only. | No. Netlify calls a scheduled function for the current time only. | No. `Deno.cron` calls the handler for the current time only. | Yes. A wake after a restart runs the minutes that no wake ran, within `catchUp`. |
| `history` | Yes, with a Default Database. | Yes, with a Default Database. | No. Netlify scheduled functions record no runs. | No. The `Deno.cron` output runs without Nitro plugins. | Yes |
| `details` | No. The Workflow binding does not return the payload of an instance, so `get()` returns only `id`, `name`, and `createdAt`. | No. Workflow DevKit does not return the input of a run, so `get()` and `list()` return only `id`, `name`, and `createdAt`. | No. Netlify has no Workflow driver. | No. The `Deno.cron` output has no Workflow. | Yes |
| `list` | No. The Workflow binding cannot list instances. | Yes | No. Netlify has no Workflow driver. | No. The `Deno.cron` output has no Workflow. | Yes |
| `start` | Yes, on Cloudflare Workflows. | Yes, on Workflow DevKit. | No. Netlify has no Workflow driver, and started Schedules run on Workflow. | No. The `Deno.cron` output runs without Nitro plugins, so it has no Workflow for started Schedules. | Yes, on the Workflow driver of the app. |

`retries` and `timeout` work on every host. Each retry waits inside the same invocation of the host, so keep the delays and the timeouts below the time limit of the host.

## Set up each host

The build writes the cron output of the build's host. You add nothing to a Schedule file. Write `cron` and `timeZone` as string literals, because the build reads the file. Host cron is UTC, so a Schedule with a `timeZone` wakes on a wider UTC cron, and the runtime runs `run` only at its local times.

::tabs
:::tabs-item{label="Cloudflare"}
The build adds one Cron Trigger for each cron to the Wrangler config, and a `scheduled()` entry in the Nitro Worker. `scheduledAt` is the time that Cloudflare gives the event, so a retry of the same occurrence keeps its `id`.

Runs are recorded in the `vitehub_schedule_kv` table when the app has a Default Database. Without one, the build prints [`SCHEDULE_RUNS_IN_WORKER_MEMORY`](/docs/schedule/diagnostics/schedule_runs_in_worker_memory), and records stay in the isolate that wrote them.
:::

:::tabs-item{label="Vercel"}
The build writes one cron entry for each Schedule in the Vercel output. With Nitro, the cron route runs in Nitro's server function, so `run` has the same plugins and Database as a request.

Set `CRON_SECRET` in the Vercel project. Without it, the cron route returns `401` and no Schedule runs. See [Vercel Cron Jobs](/docs/guides/vercel-cron-jobs#set-cron_secret). Vercel Hobby runs a cron at most once a day.

Vercel does not send the scheduled time. ViteHub estimates `scheduledAt` as the latest cron match in the previous day, so a late retry can get another `id`. Use a business key for work that must happen once.
:::

:::tabs-item{label="Netlify"}
The build writes one scheduled function for each Schedule. With Nitro, each one gets its own copy of the server bundle, so `run` has the same plugins and Database as a request.

Netlify records no runs, and it does not send the scheduled time. ViteHub estimates `scheduledAt` as on Vercel.
:::

:::tabs-item{label="Deno"}
`.output/schedule/deno-cron.mjs` registers each Schedule with `Deno.cron`. The generated `.output/main.ts` loads it before the server. It runs without Nitro plugins, so it records no runs and cannot start Schedules. `start`, `get`, `list`, and `cancel` return `SCHEDULE_OPERATION_UNSUPPORTED`.
:::

:::tabs-item{label="Process"}
Node and Docker have no host cron. `vitehub({ host: 'node', schedule: true })` runs the Schedules in the server process with the Process Runtime. By default it checks once per minute for due occurrences. Server processes coordinate through shared leases in the Default Database, but an occurrence can run again after a crash. Make external effects idempotent. [Configure](/docs/schedule/configure#configure-the-vite-integration) lists its options.

Run history goes to KV when it is configured, to the `vitehub_schedule_kv` table when there is a Default Database, and to memory otherwise.
:::
::

## Started Schedules

When a Definition has no `cron`, the build adds the internal Workflow `vitehub/schedule-timers`. Each Schedule that code starts with [`useSchedule(name).start()`](/docs/schedule/server-api#start-a-schedule-from-code) is one Workflow instance. A one-time Schedule sleeps until `at` and then runs. A cron Schedule runs the occurrences of a 6-hour window, then starts the instance of the next window. The host adds no cron tick and no KV store for started Schedules.

Started Schedules need [Workflow](/docs/workflows). Install `@vite-hub/workflow` and enable `workflow` in `vitehub()`. Without it, the build fails with [`SCHEDULE_WORKFLOW_MISSING`](/docs/schedule/diagnostics/schedule_workflow_missing). The `details` and `list` rows of the table above say what `get()` and `list()` return on each host. Check `useSchedule(name).capabilities` in code.

## Provider output

`schedule.providerOutput` picks what the build writes.

| Mode | Output |
| --- | --- |
| `auto` | The output for the current build. The default. |
| `nitro` | Nitro output: the Cloudflare module and plugin, the Vercel cron routes, or the Netlify scheduled functions. |
| `standalone` | The host's wake output outside Nitro, without Nitro plugins. |
| `false` | Nothing. Start runs yourself, for example with `vitehub schedule run <name> --url <origin>`. |

On Node, `nitro` and `standalone` hand the wake to a host cron that does not exist, so they fail the build with `VITE_HUB_R0137`.

Each build writes one host's output and removes output that an earlier build wrote for another host. With Nitro, the host is Nitro's preset. Without Nitro, it comes from `nitro.preset` in the Vite config, then `NITRO_PRESET`, `SERVER_PRESET`, and `VITEHUB_HOST`. With no known host, it writes output for every host above.

## Failed runs

When `run` throws, the attempt fails. The run follows the `retries` of the Definition. When the last attempt fails, ViteHub logs `[vitehub:schedule] Schedule "<name>" failed (cron "<cron>").` with the message, stack, `status`, and `cause` chain. Other Schedules on that cron still finish. Then the wake rejects, so the host marks the cron call as failed. The next cron tick runs the Schedule again.

## Run and inspect Schedules during development

`vitehub()` adds the `vitehub schedule` commands, which call the [Console RPC](/docs/console/operations). Start the Vite dev server, then run a manual schedule or list runs from another terminal.

```bash [Terminal]
pnpm vitehub schedule run daily-report
pnpm vitehub schedule runs list daily-report --limit 5 --json
pnpm vitehub schedule runs get <runId>
```

The commands use the same run store and registry as the server. Read [CLI](/docs/cli/primitives#run-and-inspect-schedules) for every command and option.

The Console Schedules page lists the schedules, with cron and time zone under the process driver. Schedules with `cron` show a run action when Console invocation is on, unless they set `manual: false`. Each Schedule that code started has its own row with its id, time or cron, and payload. `vitehub schedule list` lists the Definitions with their cron and the started Schedules, and `start` and `cancel` change the started Schedules.

The CLI and the Console hide credentials in URLs, bearer tokens, and secret assignments in error messages.

| Host | `vitehub schedule` | Console Schedules page |
| --- | --- | --- |
| Vite + Nitro | Yes. They call the dev server's Console RPC in the Nitro dev environment. | Definitions and a run action. |
| Nuxt 5 | Yes. Nitro runs in the Vite process, as on Vite + Nitro. Use `--url http://localhost:3000` when the dev server file is not found. | Definitions and a run action. |
| Plain Vite without Nitro | No. There is no Console RPC. | Not available. |
| Deployed runtime | `vitehub schedule runs list` and `runs get` call the Console with `--url` and Console credentials. `schedule run --url` needs `console.invoke` and signs with `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>` when it is set. | Definitions, when the Console is on. |

::warning
Memory stores lose run records on restart. On a Node server, the Process Runtime keeps run history in KV when configured, in the `vitehub_schedule_kv` table when there is a Default Database but no KV, and in memory otherwise. On Cloudflare and Vercel, Nitro-owned cron wakes record runs in `vitehub_schedule_kv` when the app has a default or only Database. `vitehub schedule` and the Console can list these runs. Standalone Schedule Workers and Nitro cron wakes without a Default Database do not record static cron runs. A Cloudflare build without the Process Runtime prints [`SCHEDULE_RUNS_IN_WORKER_MEMORY`](/docs/schedule/diagnostics/schedule_runs_in_worker_memory) when the schedules use standalone output or lack a Default Database. In that case, records for manual runs and runs of Schedules started with `useSchedule(name).start()` stay in the isolate that wrote them, even with KV.
::
