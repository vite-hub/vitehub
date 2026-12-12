# @vite-hub/workflow

<p>
  <a href="https://vitehub.dev"><img alt="ViteHub" src="https://img.shields.io/static/v1?label=ViteHub&amp;message=vitehub.dev&amp;color=blue"></a>
  <img alt="TypeScript" src="https://img.shields.io/static/v1?label=TypeScript&amp;message=ready&amp;color=blue">
  <img alt="Vite" src="https://img.shields.io/static/v1?label=Vite&amp;message=discovery&amp;color=blue">
  <img alt="Workflow" src="https://img.shields.io/static/v1?label=Workflow&amp;message=durable+steps&amp;color=blue">
</p>

`@vite-hub/workflow` runs long work as a Workflow: one `run(event, step)` function, with durable steps, retries, sleeps, and events. The same file runs on Cloudflare Workflows, Vercel Workflow, OpenWorkflow (Node and Docker), and inline in `vite dev`.

Use a Workflow when the application needs a run id, durable state, retries, cancellation, or resumable work. Use [Queue](https://vitehub.dev/docs/queue) when background delivery is enough and the application does not need to inspect a run.

## Define and start a workflow

```ts fragment
// server/workflows/onboard-user.ts
import { defineWorkflow } from "@vite-hub/workflow";

export default defineWorkflow<{ email: string }>({
  async run(event, step) {
    const user = await step.do("create user", async () => {
      return await upsertUser(event.payload.email, { idempotencyKey: `onboard-user:${event.payload.email}` });
    });

    await step.sleep("wait a day", "1 day");

    const approval = await step.waitForEvent<{ by: string }>("approval", { type: "approved", timeout: "7 days" });
    if (!approval) return { userId: user.id, approved: false };

    await step.do("send welcome", { retries: { limit: 5, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" }, async ({ signal }) => {
      await sendWelcomeEmail(user.email, { idempotencyKey: `onboard-user:${user.id}:welcome`, signal });
    });
    return { userId: user.id, approved: true, by: approval.payload.by };
  },
});
```

```ts fragment
// server/api/onboard.post.ts
import { useWorkflow } from "@vite-hub/workflow";
import { defineEventHandler, readBody } from "nitro/h3";

export default defineEventHandler(async (event) => {
  const [error, run] = await useWorkflow("onboard-user").start(await readBody<{ email: string }>(event));
  if (error) throw error;
  return run;
});
```

ViteHub discovers `server/workflows/<name>.ts`, folder workflows such as `server/workflows/onboard-user/index.ts`, and `src/<name>.workflow.ts`. The file or folder path is the Workflow name. `defineWorkflow()` takes one object and no name. Pass the name to `useWorkflow(name)`. ViteHub writes the names and payload types to `.vitehub/workflow.d.ts`, so `useWorkflow("onboard-user").start(payload)` checks both. `vite-hub` includes that file through `.vitehub/types.d.ts`.

`defineWorkflow({ schema?, concurrency?, run(event, step) })` takes:

- `run(event, step)`. `event` has `payload`, `id`, `name`, and `timestamp`. `step` has the four methods below.
- `schema`, a [Standard Schema](https://standardschema.dev) such as Zod or Valibot. `start()` checks the payload with it and returns `WORKFLOW_PAYLOAD_INVALID` when it fails.
- `concurrency`, the most runs of this Workflow that run at once.

## Steps

Give each step a name that is unique in the run. A host stores the result of a step under its name and returns it on replay without running the work again. A name used twice gets a suffix by call order, so a loop can call `step.do("send", ...)` many times. Put every side effect and every changing value, such as `Date.now()`, in a `step.do()`. The code between steps can run again on replay.

| Method | What it does |
| --- | --- |
| `step.do(name, fn)`, `step.do(name, options, fn)` | Runs `fn` once and stores its result. `fn` gets `{ attempt, signal }`. Options: `retries: { limit, delay, backoff, maxDelay }` and `timeout`. |
| `step.sleep(name, duration)` | Sleeps for a duration such as `"30s"` or `"1 day"`. |
| `step.sleepUntil(name, date)` | Sleeps until a `Date`. A date in the past returns at once. |
| `step.waitForEvent<T>(name, { type?, timeout? })` | Waits for `sendEvent()`. Without `type`, the type is the step name, on every host. Returns `{ payload, type, timestamp }`, or `null` when `timeout` passes. An event that comes before the wait is kept for it. |

The result of a step is JSON on every host: a `Date` comes back as its ISO string, and `undefined` in an object goes away. A duration is a string like `"30s"`, `"5m"`, `"2 hours"`, or `"1 day"`. A number is not a duration and fails with `RUNTIME_DURATION_INVALID`. A month or a year is not a duration: use `step.sleepUntil()` with a `Date`.

A step gets 3 retries after the first attempt, 10 seconds apart and then twice as long each time. `retries` sets `limit`, `delay`, `backoff` (`constant`, `linear`, or `exponential`), and `maxDelay`, the longest wait. Cloudflare does not support `maxDelay`. `timeout` limits one attempt: when it passes, the `signal` of the step aborts and the attempt fails with `WORKFLOW_STEP_TIMEOUT`. Pass `signal` to `fetch()` and other calls. Code that ignores it keeps running. Every host applies the same options, natively or through ViteHub.

Throw `NonRetryableError` when another attempt cannot succeed. The run fails at once on every host.

```ts fragment
import { NonRetryableError } from "@vite-hub/workflow";

throw new NonRetryableError("The card was declined.", { cause });
```

To give app callers a stable failure, throw a `ViteHubError` from `@vite-hub/runtime` with your own code and JSON-safe `details`. It does not change the retry policy.

## Use a workflow from code

`useWorkflow(name)` returns the client of one Workflow. Every method returns `[error, data]`. A provider failure, an unsupported operation, or an invalid option is `error`, and its `code` is a `WorkflowResultErrorCode`. A config error, such as an unknown Workflow name, throws.

```ts fragment
import { useWorkflow } from "@vite-hub/workflow";

const wf = useWorkflow("onboard-user");

const [startError, run] = await wf.start({ email }, { id: `onboard-${userId}`, delay: "10 minutes" });
const [batchError, batch] = await wf.startBatch([{ payload: { email: "a@example.com" } }, { payload: { email: "b@example.com" }, id: "onboard-b" }]);
const [getError, found] = await wf.get(run.id);
const [listError, page] = await wf.list({ status: "running", limit: 20 });
const [eventError] = await wf.sendEvent(run.id, { type: "approved", payload: { by: "ada" } });
await wf.pause(run.id);
await wf.resume(run.id);
await wf.restart(run.id);
await wf.cancel(run.id);
wf.defer({ email });
console.log(wf.capabilities.pause);
```

- `start(payload, { id?, delay? })` starts one run. `id` is the run id on every host, with the same rule: start with a letter, a digit, or `_`, then use letters, digits, `-`, and `_`, up to 100 characters. A second `start()` with the same id returns the first run. On Vercel, the id reserves the run for 30 days after it starts, and after that the same id starts a new run. `delay` takes a duration or a `Date`, and a `Date` in the past starts the run now.
- `startBatch(items)` starts many runs. A failed item is in `errors` with its index, and the others start.
- `get(id)` reads the status, `result`, `error`, `driver`, and steps of a run. `name`, `payload`, and `createdAt` are optional, because some hosts do not keep them. A run that the host does not know has `status: "unknown"`.
- `list({ status?, limit?, cursor? })` returns `{ items, cursor }`, one page of the runs of the Workflow, newest first, with `id`, `status`, and dates. Pass `cursor` for the next page, and keep paging until `cursor` is null. On Vercel and OpenWorkflow, `status` filters after the page is read, so a page can have fewer runs than `limit`, or none, while `cursor` is set. `get(id)` reads one run in full.
- `sendEvent(id, { type, payload })` gives an event to `step.waitForEvent()`.
- `cancel`, `pause`, `resume`, and `restart` (the whole run again, from the start, with the same id and payload. Saved step results are dropped) change one run. A run that already ended keeps its status.
- `defer(payload)` starts a run after the response, through `waitUntil`. It returns nothing and logs a failure.
- `capabilities` tells what the host can do. A method that the host cannot run returns `WORKFLOW_OPERATION_UNSUPPORTED`, and `error.data` has the `driver`, the `operation`, and the `reason`.

A run has the same statuses on every host: `queued`, `running`, `waiting` (a sleep or an event wait), `paused`, `completed`, `failed`, `cancelled`, and `unknown`. A failed run has `error: { message, name?, code? }`, safe to send as JSON. `run.driver` names the driver that runs it. The `result` of a completed run is the value that `run` returned, stored as JSON. Return a `Response` for binary data or for status and headers.

Inline runs live in the memory of the process. Completed inline runs stay for five minutes, up to 1,024 per runtime, and a restart loses them. Use a durable host when a run must survive.

## Host capabilities

| `capabilities` flag | Cloudflare | Vercel | OpenWorkflow | Inline |
| --- | --- | --- | --- | --- |
| `cancel`, `sendEvent`, `startBatch`, `customId`, `delay` | yes | yes | yes | yes |
| `backoffs` | all three | all three | all three | all three |
| `retryMaxDelay` | no: a Cloudflare step retry has no longest wait | yes | yes | yes |
| `durable` | yes | yes | yes | no |
| `list` | no: the binding has no list call | yes | yes | yes |
| `pause`, `resume` | yes | no | no | yes |
| `restart` | yes | no | yes | yes |
| `concurrency` | yes | no: the build fails | yes | yes |

## Limit runs at once

Set `concurrency` on the Workflow to let at most that number of its runs execute at the same time, on all servers. A Queue `concurrency` only limits starts.

```ts
import { defineWorkflow } from "@vite-hub/workflow";

export default defineWorkflow<{ pullRequest: number }>({
  concurrency: 3,
  run: async (event, step) => await step.do("review", () => ({ reviewed: event.payload.pullRequest })),
});
```

A run that finds no free place sleeps before `run` and tries again, after 1 second and then after up to 60 seconds. The build reads `concurrency` from the object literal. A value that is not a whole number of 1 or more throws `WORKFLOW_CONCURRENCY_INVALID`.

| Driver | Count kept in |
| --- | --- |
| Cloudflare | The `ViteHubWorkflowConcurrency` Durable Object, one per Workflow. The build exports it and binds it as `VITEHUB_WORKFLOW_CONCURRENCY`. |
| OpenWorkflow | The `vitehub_workflow_slots` table of the OpenWorkflow database. |
| Inline | The process. |
| Vercel | Not supported. The build fails with `WORKFLOW_CONCURRENCY_VERCEL_UNSUPPORTED`. |

## Install

```sh
pnpm add vite-hub @vite-hub/workflow
```

Then install the dependency that the selected driver needs:

| Driver | Additional dependency | Durable state |
| --- | --- | --- |
| Cloudflare Workflows | None in application code | Cloudflare owns run state. Without the binding, only `vite dev` runs inline. A Worker fails with `WORKFLOW_R0036`. |
| Vercel Workflow | `@vercel/functions`, `workflow`, and `@workflow/builders` | Workflow DevKit runs every discovered Workflow. |
| OpenWorkflow | None. `@vite-hub/workflow` depends on `openworkflow` and `postgres` | Postgres Default Database, else a local SQLite file. |

Importing the package root does not load OpenWorkflow types. Worker helpers live at `@vite-hub/workflow/openworkflow`. `@vite-hub/workflow/vite` exports `hubWorkflow()`, the plugin that `vitehub({ workflow })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

Set `driver` when the deployment target should not decide it. Without it, ViteHub selects Cloudflare on Cloudflare hosting, OpenWorkflow on Node and Docker (also in `vite dev` with the `node` host), and Vercel on Vercel. Deno requires an explicit driver or OpenWorkflow storage for builds. Netlify cannot infer a driver.

### Vercel

A Vercel build compiles `run` and each `step.do()` callback into Workflow DevKit functions, so every discovered Workflow is durable. Write the Workflow so the build can read it:

- Write `run` inline in the `defineWorkflow()` object.
- Name the second parameter `step` and do not destructure it.
- Call `step.do()` directly in `run`, with a name and a function. Write the options as an object literal with no spread, and `retries` as an object literal with no spread and a whole number `limit`.
- Use `step` only to call its methods in `run`. Do not pass it to a function, save it in a variable, or call it in a callback.

A build that breaks one of these rules fails with `WORKFLOW_VERCEL_RUN_UNSUPPORTED` and names the file. `vite dev` runs the same code inline.

### OpenWorkflow storage and worker

OpenWorkflow reads its storage at runtime. Set `workflow.sqlite.path` or `workflow.postgres.url` to select it yourself, not both. An explicit value wins over environment variables. Without it, `OPENWORKFLOW_SQLITE_PATH` selects SQLite, then `OPENWORKFLOW_POSTGRES_URL` selects Postgres, then a Postgres Default Database (`getPostgresConnectionUrl()` from `@vite-hub/database/postgres`). A `DATABASE_URL` alone is not used. If it holds a `postgres://` URL and storage would fall back to SQLite, resolution fails with `WORKFLOW_OPENWORKFLOW_DATABASE_URL_IGNORED`. With no configuration, runs go to `.vitehub/data/openworkflow.sqlite.db`, and the server logs that other instances do not see them. `vite dev` keeps runs in that local file unless `workflow.remote` is `true`. `workflow.database` is not an option and rejects.

`start()` only puts an OpenWorkflow run in storage, and a worker runs it. With `vitehub()`, the Nitro startup plugin of a Node or Docker server starts one worker when the registry has discovered Workflows or Agents. It runs 10 runs at once. Set `workflow.worker.concurrency` to change it. Each Agent turn uses two runs. The worker stops when Nitro closes or the process gets `SIGTERM`. Several servers can share one Postgres database: they set up the schema one at a time under an advisory lock, and OpenWorkflow claims each run with `FOR UPDATE SKIP LOCKED`, so one worker runs it. When setup or the worker start fails, the server reports the error and tries again with a growing delay, up to 30 seconds, except for the two `DATABASE_URL` errors, where only a config change helps.

Set `workflow: { worker: false }` to keep the servers from starting a worker, then run one in a long-lived process:

```ts fragment
// worker.ts
import { startOpenWorkflowWorker } from "@vite-hub/workflow/openworkflow";
import { installWorkflowRuntime } from "./server/workflow-runtime.ts";

installWorkflowRuntime();
const worker = await startOpenWorkflowWorker();
```

`startOpenWorkflowWorker()` installs `SIGINT` and `SIGTERM` handlers. If the host owns shutdown, await `worker.stop()` there. The worker runs the Workflows of the build registry, so give it the same storage as the servers. `installWorkflowRuntime()` is your own file that calls `setWorkflowRuntimeConfig()` and `setWorkflowRuntimeRegistry()` from `@vite-hub/workflow/runtime/state` with the same driver config and registry as the build.

If you disabled automatic migrations, [upgrade the OpenWorkflow storage schema](https://vitehub.dev/docs/workflows/configure#upgrade-openworkflow-storage) before starting app instances or workers that use OpenWorkflow 0.12. Use a direct or session-pooled Postgres URL for setup.

## Add a Workflow from another plugin

A package can add a Workflow Definition from its Vite plugin, so the app needs no file in `server/workflows/`. Put the entry in `vitehub.workflows`:

```ts
import { fileURLToPath } from "node:url"

import type { Plugin } from "vite"
import type { WorkflowContributingPlugin } from "@vite-hub/workflow/vite"

export function reminders(): Plugin & WorkflowContributingPlugin {
  return {
    name: "@acme/reminders",
    vitehub: {
      workflows: [{
        name: "acme/remind",
        definition: { module: fileURLToPath(new URL("./remind.js", import.meta.url)) },
        reason: "Sends a reminder after a delay.",
      }],
    },
  }
}
```

`definition.module` is an absolute path or `file:` URL of a module with `export default defineWorkflow(...)`. `vitehub.workflows` can also be a function that gets `{ root, projectRoot, serverDirs }` and returns the list. The build treats the entry like a discovered file on every host: it goes in the registry and the generated types, gets its Cloudflare Workflow class and binding, runs on Vercel and OpenWorkflow, and shows in `vitehub inspect` with the plugin and the reason. A name that a file or another plugin also uses fails with `WORKFLOW_DEFINITION_DUPLICATE`. An invalid entry fails with `WORKFLOW_CONTRIBUTION_INVALID`.

## Inspect from the CLI

`vitehub workflow` runs the same operations against the running app:

```sh
pnpm vitehub workflow start onboard-user '{"email":"ada@example.com"}'
pnpm vitehub workflow start-batch onboard-user '[{"payload":{"email":"a@example.com"}}]'
pnpm vitehub workflow list onboard-user --status running
pnpm vitehub workflow runs get <runId>
pnpm vitehub workflow send-event <runId> approved '{"by":"ada"}'
pnpm vitehub workflow pause <runId>
pnpm vitehub workflow resume <runId>
pnpm vitehub workflow restart <runId>
pnpm vitehub workflow cancel <runId>
```

`list` is `useWorkflow(name).list()`. `runs get` shows one run, with its steps when `vite dev` recorded it. In `vite dev`, the dev Nitro plugin records every inline run in memory (the newest 200, until a restart). `vitehub workflow runs clear --yes` removes that history. The production runtime does not include the recorder.

## Migrate from the old API

| Old | New |
| --- | --- |
| `defineWorkflow({ handler })`, `native`, `rootStep` | `defineWorkflow({ run(event, step) })` |
| Numbered step files (`01.create-user.ts`) | `step.do("create user", fn)` in `run` |
| `context.sleep()` | `step.sleep(name, duration)`, `step.sleepUntil(name, date)` |
| `context.createSignal()`, `resumeWorkflow()` | `step.waitForEvent()`, `useWorkflow(name).sendEvent()` |
| `startWorkflow(name, payload)` | `useWorkflow(name).start(payload)` |
| `getWorkflowRun()`, `cancelWorkflow()`, `deferWorkflow()` | `useWorkflow(name).get()`, `.cancel()`, `.defer()` |
| `createWorkflow(name, handler)` | A file in `server/workflows/` |
| `run.provider` | `run.driver` |
| A month or a year as a duration | `step.sleepUntil()` with a `Date` |
| A number as a duration, such as `step.sleep(name, 1500)` | A string, such as `"1500ms"` |
| `list()` result `runs` | `items`, with `cursor: null` on the last page |
| `error.data.provider` of a failed call | `error.data.driver` |
| `WORKFLOW_RUN_ID_UNSUPPORTED`, `WORKFLOW_START_DELAY_INVALID` | `WORKFLOW_OPERATION_UNSUPPORTED`, `RUNTIME_DURATION_INVALID`, `RUNTIME_DELAY_INVALID` |
| `vitehub workflow runs list` | `vitehub workflow list <workflow>` |

`vitehub doctor` flags the removed names and numbered step files.

## Production checklist

- Confirm that the selected driver is durable enough for the work. Inline runs are not.
- Make side-effecting steps idempotent so retries do not duplicate work. Derive keys from stable input.
- Keep provider credentials and database URLs in Server Env.
- Configure durable OpenWorkflow storage before serving traffic.
- Verify start, inspection, failure, retry, cancellation, timeout, and restart behavior on the deployment host.

## Documentation

- [Workflow guide](https://vitehub.dev/docs/workflows)
- [Runtime and host support](https://vitehub.dev/docs/frameworks-hosts/support-matrix)
- [OpenWorkflow](https://openworkflow.dev/docs/overview)
- [Cloudflare Workflows](https://developers.cloudflare.com/workflows/)
- [Vercel Workflow](https://vercel.com/docs/workflow)
