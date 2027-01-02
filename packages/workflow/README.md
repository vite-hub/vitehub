# @vite-hub/workflow

<p>
  <a href="https://vitehub.dev"><img alt="ViteHub" src="https://img.shields.io/static/v1?label=ViteHub&amp;message=vitehub.dev&amp;color=blue"></a>
  <img alt="TypeScript" src="https://img.shields.io/static/v1?label=TypeScript&amp;message=ready&amp;color=blue">
  <img alt="Vite" src="https://img.shields.io/static/v1?label=Vite&amp;message=discovery&amp;color=blue">
  <img alt="Workflow" src="https://img.shields.io/static/v1?label=Workflow&amp;message=durable+steps&amp;color=blue">
</p>

`@vite-hub/workflow` runs long work as a Workflow: one `run(event, step)` function, with durable steps, retries, sleeps, and events. The same file runs on Cloudflare Workflows, Vercel Workflow, OpenWorkflow (Node and Docker), and inline in `vite dev`.

Use a Workflow when the application needs a run id, durable state, retries, cancellation, or resumable work. Use [Queue](https://vitehub.dev/docs/queue) when background delivery is enough and the application does not need to inspect a run.

## Install

```sh
pnpm add vite-hub @vite-hub/workflow
```

Importing the package root does not load OpenWorkflow types. Worker helpers live at `@vite-hub/workflow/openworkflow`. `@vite-hub/workflow/vite` exports `hubWorkflow()`, the plugin that `vitehub({ workflow })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). `@vite-hub/workflow` depends on `openworkflow` and `postgres` for OpenWorkflow; Vercel requires `@vercel/functions`, `workflow`, and `@workflow/builders`.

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

## User reference

- [Workflows configuration](https://vitehub.dev/docs/workflow/configure) for discovery, `defineWorkflow()`, `schema`, `concurrency`, host driver selection, and driver options.
- [Workflow steps](https://vitehub.dev/docs/workflow/steps) and [Sleep and events](https://vitehub.dev/docs/workflow/sleep-and-events) for `step.do()`, `step.sleep()`, `step.sleepUntil()`, `step.waitForEvent()`, retries, timeouts, `NonRetryableError`, and rules for code in `run`.
- [Workflows server API](https://vitehub.dev/docs/workflow/server-api) for `useWorkflow(name)`, `start()`, `startBatch()`, `get()`, `list()`, `sendEvent()`, `pause()`, `resume()`, `restart()`, `cancel()`, `defer()`, `capabilities`, statuses, and `vitehub workflow` CLI commands.
- [Workflows hosts](https://vitehub.dev/docs/workflow/hosts) for host capabilities and Cloudflare, Vercel, OpenWorkflow, and inline dev behavior.
- [Workflows limits and errors](https://vitehub.dev/docs/workflow/limits-and-errors) for result codes (`WorkflowResultErrorCode`), run errors, build errors, host limits, and [migrating from 0.9](https://vitehub.dev/docs/workflow/limits-and-errors#migrate-from-09).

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

If you disabled automatic migrations, [upgrade the OpenWorkflow storage schema](https://vitehub.dev/docs/workflow/configure#upgrade-openworkflow-storage) before starting app instances or workers that use OpenWorkflow 0.12. Use a direct or session-pooled Postgres URL for setup.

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

## Contributor notes

- `vite-hub` includes `.vitehub/workflow.d.ts` through `.vitehub/types.d.ts`.
- Setting `concurrency` on a Workflow caps simultaneous runs across all servers; a Queue `concurrency` only limits starts.
- To give app callers a stable failure, throw a `ViteHubError` from `@vite-hub/runtime` with your own code and JSON-safe `details`; it does not change the retry policy. Return a `Response` for binary data or for status and headers.
- In `vite dev`, the dev Nitro plugin records the newest 200 inline runs in memory until a restart. The production runtime does not include the recorder.
- `vitehub doctor` flags removed 0.9 names and numbered step files.

## Documentation

- [Workflow guide](https://vitehub.dev/docs/workflow)
- [Runtime and host support](https://vitehub.dev/docs/hosts/support-matrix)
- [OpenWorkflow](https://openworkflow.dev/docs/overview)
- [Cloudflare Workflows](https://developers.cloudflare.com/workflows/)
- [Vercel Workflow](https://vercel.com/docs/workflow)
