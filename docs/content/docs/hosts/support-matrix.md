---
title: Runtime and host support
description: Check which ViteHub contracts exist for each host and whether CI tests them live, locally, or not at all.
navigation.title: Support matrix
navigation.order: 41
navigation.group: Learn
icon: i-lucide-table-properties
---

Use this page before you claim that a feature works on a host. Each row is a
server primitive, an app feature, or a deployment contract, and each column is a
host. Hover over a cell to see the provider that the host uses and the limits of
that support. [Test status](#test-status) says what CI checks on each host.
`Package-specific` means that the app must select the provider explicitly, or
that support belongs to the named package or generated output, not the host as
a whole.

The primitive and feature rows come from the ViteHub feature catalog in
`@vite-hub/internal/features`. A cell says what `vitehub({...})` does when the
app enables the feature for that host, including requirements from features it
enables implicitly. Comments and Connections require a hosted
`database.connection` on Vercel, Netlify, Deno, and AWS Lambda. The Local Vite column is
`vite dev` with the default Node host; development with a different host can
select different providers. The Nitro and UnJS column describes generic Nitro output.

::support-matrix
## Server primitives

<!-- support-matrix:server-primitives:start -->
| Primitive | Local Vite | Cloudflare | Vercel | Netlify | Deno | AWS Lambda | Nitro and UnJS | Node and self-hosted |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Browser | Local Chromium | Browser Run | Remote CDP | — | — | — | Local Chromium | Local Chromium |
| Blob | fs | R2 | Vercel Blob | Netlify Blobs | S3 | S3 | Host driver | fs / S3 |
| Compress | ETag only | Edge + ETag | Edge + ETag | Edge + ETag | Edge + ETag | ETag only | Node zlib / Host edge | zstd / br / gzip |
| Cache | fs-lite | Workers KV | Runtime Cache | KV | Deno KV | KV | Host driver | fs-lite |
| Daemon | process | Durable Object | Vercel Daemon | — | — | — | Nitro plugin | process |
| Database | SQLite | D1 | libSQL / D1 / Postgres | libSQL / D1 / Postgres | libSQL / D1 / Postgres | libSQL / D1 / Postgres | Nuxt D1 | SQLite / libSQL / Postgres |
| Device | IndexedDB | IndexedDB | IndexedDB | IndexedDB | IndexedDB | IndexedDB | IndexedDB | IndexedDB |
| Email | Log | Cloudflare Email | Resend / PostHog | Resend / PostHog | Resend / PostHog | Resend / PostHog | Host driver | Resend / PostHog / SMTP / custom |
| KV | fs-lite | Workers KV | Upstash | Upstash / Redis | Deno KV | Upstash / Redis | Host driver | Redis / Postgres / fs-lite |
| Queue | Local driver | Queues | Vercel Queues | Async Workloads | — | — | Cloudflare / Netlify / Vercel | Postgres / local driver |
| Quotas | Database | Database | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Host database | Database |
| Rate Limit | memory | Durable Object | KV (Upstash) | — | — | — | Cloudflare / KV | memory, or KV |
| Realtime | memory | Durable Objects | Redis or Postgres | — | — | — | Host driver | Postgres or Redis |
| Sandbox | Docker | CF Sandbox | Vercel Sandbox | Vercel Sandbox | — | — | Cloudflare / Vercel / Docker | Docker |
| Schedule | Local / process | Cron triggers | Vercel Cron | Scheduled fn | Deno.cron | — | Provider Wake | process |
| Shell | Just Bash / Sandbox | Just Bash / Sandbox | Just Bash / Sandbox | Just Bash / Sandbox | Just Bash / Sandbox | Just Bash / Sandbox | Just Bash / Sandbox | Just Bash / Sandbox |
| Source | Source | Source | Source | Source | Source | Source | Source | Source |
| Sync | SQLite / libSQL / D1 | SQLite / libSQL / D1 | libSQL / D1 | libSQL / D1 | libSQL / D1 | libSQL / D1 | SQLite / libSQL / D1 | SQLite / libSQL / D1 |
| Webhooks | Queue + Database | Queue + Database | Queue + Database + libSQL / D1 | Queue + Database + libSQL / D1 | — | — | Queue + Database | Queue + Database |
| Workflow | OpenWorkflow | CF Workflows | Vercel Workflow | OpenWorkflow | OpenWorkflow | OpenWorkflow | Host provider | OpenWorkflow |
| Workspace | local / memory | Artifacts / GitHub | memory / Blob / GitHub | GitHub | GitHub | GitHub | Host store | local / GitHub |
<!-- support-matrix:server-primitives:end -->

## Agents and app features

<!-- support-matrix:application-features:start -->
| Feature | Local Vite | Cloudflare | Vercel | Netlify | Deno | AWS Lambda | Nitro and UnJS | Node and self-hosted |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Agent | Nitro | Nitro | Nitro | Nitro | Nitro | Nitro | Agent routes | Nitro |
| Analytics | Database | Database | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Host database | Database |
| Auth | Better Auth | Better Auth | Better Auth | Better Auth | Better Auth | Better Auth | Auth route | Better Auth |
| Channels | Nitro | Nitro | Nitro | Nitro | Nitro | Nitro | Agent routes | Nitro |
| Choices | AI Gateways | AI Gateways | AI Gateways | AI Gateways | AI Gateways | AI Gateways | AI Gateways | AI Gateways |
| CMS | SQLite + filesystem | D1 + R2 | libSQL / D1 + Vercel Blob | libSQL / D1 + Netlify Blobs | libSQL / D1 + S3 | libSQL / D1 + S3 | SQLite-compatible Database + Blob | SQLite / libSQL + Blob |
| Comments | Database | Database | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Host database | Database |
| Connections | Database | Database | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Host database | Database |
| Console | Nitro | Nitro | Nitro | Nitro | Nitro | Nitro | Nitro routes | Nitro |
| Content | SQLite + filesystem | D1 + R2 | libSQL / D1 + Vercel Blob | libSQL / D1 + Netlify Blobs | libSQL / D1 + S3 | libSQL / D1 + S3 | SQLite-compatible Database + Blob | SQLite / libSQL + Blob |
| Env | Nitro | Nitro | Nitro | Nitro | Nitro | Nitro | Nitro runtime | Nitro |
| Flags | Database | Database | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Host database | Database |
| Forge | GitHub / GitLab / Forgejo / Gitea | GitHub / GitLab / Forgejo / Gitea | GitHub / GitLab / Forgejo / Gitea | GitHub / GitLab / Forgejo / Gitea | GitHub / GitLab / Forgejo / Gitea | GitHub / GitLab / Forgejo / Gitea | GitHub / GitLab / Forgejo / Gitea | GitHub / GitLab / Forgejo / Gitea |
| Forms | Database | Database | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Host database | Database |
| AI Gateways | HTTP | HTTP | HTTP | HTTP | HTTP | HTTP | HTTP | HTTP |
| I18n | Nitro 3 | Nitro 3 | Nitro 3 | Nitro 3 | Nitro 3 | Nitro 3 | Nitro 3 | Nitro 3 |
| MCP server | Nitro | Nitro | Nitro | Nitro | Nitro | Nitro | Nitro route | Nitro |
| Search | Database | Database | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Host database | Database |
| Observability | Evlog | Evlog | Evlog | Evlog | Evlog | Evlog | Evlog | Evlog |
| Payments | Stripe Checkout | Stripe Checkout | Stripe Checkout + libSQL / D1 / Postgres | Stripe Checkout + libSQL / D1 / Postgres | Stripe Checkout + libSQL / D1 / Postgres | Stripe Checkout + libSQL / D1 / Postgres | Stripe + host database | Stripe Checkout |
| Web Push | Database | Database | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Database + libSQL / D1 / Postgres | Host database | Database |
<!-- support-matrix:application-features:end -->

## Deployment

| Contract                  | Local Vite          | Cloudflare           | Vercel               | Netlify                      | Deno                         | AWS Lambda                   | Nitro and UnJS               | Node and self-hosted         |
| ------------------------- | ------------------- | -------------------- | -------------------- | ---------------------------- | ---------------------------- | ---------------------------- | ---------------------------- | ---------------------------- |
| Runtime helpers           | **Available**       | **Package-specific** | **Package-specific** | **Package-specific**         | **Package-specific**         | **Package-specific**         | **Package-specific**         | **Package-specific**         |
| Local providers           | **Available**       | **Package-specific** | **Package-specific** | **Package-specific**         | **Package-specific**         | **Package-specific**         | **Not provided**             | **Local-only**               |
| Provision support         | **Not provided**    | **Package-specific** | **Package-specific** | **Not provided**             | **Not provided**             | **Not provided**             | **Not provided**             | **Not provided**             |
::

## Provider notes

The table names built-in providers or adapters.

- **Content:** The table shows the editable Blob and Database starter. CMS uses a SQLite-compatible Database for editor sessions. The optional GitHub store replaces Blob, not Database. Read-only Sources do not use the CMS store.
- **Browser:** Browser Definitions use Browser Run on Cloudflare, a local Chromium on Node and in dev, and the Chromium at `BROWSER_CDP_URL` on Vercel. `BROWSER_EXECUTABLE_PATH` picks the local binary, and `BROWSER_CDP_URL` also works on Node. Cloudflare dev uses Browser Run with `remote: true`. Netlify, Deno, and AWS Lambda can use `BROWSER_CDP_URL`, but remote CDP is not tested on those hosts.
- **Compress:** On AWS Lambda, `auto` and `off` return uncompressed responses with weak ETag and 304 validation because Nitro's Lambda adapter (`srvx`) corrupts compressed text responses. `mode: 'always'` fails the build with `COMPRESS_ENCODINGS_UNSUPPORTED`, and static precompression is disabled.
- **Email:** `email: true` selects Cloudflare Email on the Cloudflare host. On other hosts, `vite dev` keeps each message in the development outbox and sends nothing, and a production build fails with `VITE_HUB_R0089` until you set `email.driver`, such as `resend`.
- **Realtime:** Production uses Cloudflare Durable Objects on Cloudflare. On Node, `auto` picks Redis with `REDIS_URL` or a Redis `KV_URL`, else Postgres with `REALTIME_POSTGRES_URL` or a Postgres Default Database, else memory in one process. On Vercel, Functions serve the WebSockets and `auto` picks the same way, but it has no memory fallback: without Redis or Postgres the first connection fails with `REALTIME_MISSING_SHARED_BUS`. Netlify, Deno, and AWS Lambda builds with Realtime Definitions fail.
- **Schedule:** Schedule is unsupported on AWS Lambda. Enabling `schedule` fails the build because ViteHub does not configure EventBridge.

Local Vite delivers Queue Jobs in the dev server through the local driver, which stores jobs in `.vitehub/data/queue`. For every Queue driver, development follows the retry, delay, and size rules of the driver of the build, and `vitehub queue jobs list` shows the jobs. The build still generates the hosted driver output. On Netlify, `vitehub({ queue })` uses Async Workloads, and a person turns on that extension first. See [Run on Netlify](/docs/queue/hosts#run-on-netlify). `vitehub({ sandbox: { tasks: true } })` runs each Sandbox Task in a Docker container on the Node host and in Local Vite, and fails on the Netlify host. Set `sandbox: { tasks: { driver: 'vercel' } }` to use Vercel Sandbox with Vercel credentials. Cloudflare Sandbox works only on the Cloudflare host, because it needs a Cloudflare binding.

Workspace on Cloudflare uses the memory store by default, so its state stays in one Worker isolate. Select the Cloudflare Artifacts or GitHub Workspace Store for durable state. On other hosts, `BLOB_STORE_ID` or `BLOB_READ_WRITE_TOKEN` at build time selects Vercel Blob. Without them at build time, Vercel uses process-local memory. On the other hosts, Workspace Definitions without a Workspace `store` or `root` check them at runtime and use local files when they are missing. Realtime on Node and Vercel shares rooms across instances with Redis or Postgres. With `memory`, rooms stay in one process.

When enabled, Workflow defaults to OpenWorkflow on Node and in Local Vite with the `node` preset, and each server runs the OpenWorkflow worker. It uses `OPENWORKFLOW_POSTGRES_URL`, then the app's Postgres Default Database, else a SQLite file on one host. Local Vite uses the SQLite file unless `workflow.remote` is `true`. On Node with Workflow enabled, Agent turns are OpenWorkflow runs: any server's worker executes them, and a queued turn runs after a restart. Netlify builds with Workflow enabled require an explicit `workflow.driver`. On Deno and AWS Lambda, setting `workflow.postgres.url` selects OpenWorkflow. An explicit `workflow.driver` always wins.

## Test status

The tables show what CI exercises on each host. See the [live smoke runs](https://github.com/vite-hub/vitehub/actions/workflows/live-smoke.yml) for the latest results.

- **Live tested:** a nightly CI job deploys the shared playground to the real host and calls the primitive.
- **Live tested (markers missing):** the nightly smoke runs, but it does not see the expected job markers.
- **Tested locally:** CI calls the primitive on a local runtime of the host, such as Wrangler, a Vercel function bridge, or Node. No CI job calls it on the real host.
- **Experimental:** ViteHub has a provider or output for the host, but no CI run calls the primitive there. Unit tests, mocks, or build-output checks can exist.

| Host | Status | What CI checks |
| --- | --- | --- |
| Cloudflare | Live tested | The live smoke calls the nine primitives in the next table. CI on `main` runs the same checks, except Sandbox, on Wrangler. |
| Vercel | Live tested | The live smoke calls the eight primitives in the next table. CI on `main` runs Database, KV, Schedule, and Workflow on a local function bridge with local Redis and libSQL. |
| Netlify | Experimental | CI on `main` builds one Agent app and sends one chat request to it through Netlify CLI. No CI run calls a primitive on Netlify. |
| Deno | Experimental | CI builds one app and starts its Deno server. No CI run calls a primitive on Deno. |
| AWS Lambda | Experimental | CI builds the AWS Lambda host fixture to `.output/server/index.mjs`. No CI run deploys to AWS Lambda yet. |
| Node and self-hosted | Tested locally | Package tests run Node providers, such as Blob `fs`, KV `fs-lite`, the local Queue, and Rate Limit `memory`. Service tests run Database, KV, and Schedule with real Postgres and Redis. No CI job deploys a Node server. |

Local Vite and Nitro and UnJS have no test status. Local Vite is the dev server, and Nitro is integration glue.

On Cloudflare and Vercel, the status changes per primitive. A dash means that the host has no provider for the primitive.

<!-- support-matrix:test-status:start -->
| Primitive | Cloudflare | Vercel |
| --- | --- | --- |
| Browser | Experimental | — |
| Blob | Live tested | Live tested |
| Cache | Experimental | Experimental |
| Database | Live tested | Live tested |
| Email | Experimental | Experimental |
| KV | Live tested | Live tested |
| Queue | Live tested | Live tested (markers missing) |
| Rate Limit | Live tested | — |
| Realtime | Experimental | — |
| Sandbox | Live tested | Live tested |
| Schedule | Live tested | Live tested |
| Workflow | Live tested | Live tested |
| Workspace | Live tested | Live tested |
<!-- support-matrix:test-status:end -->

The [Vercel Queue live smoke](https://github.com/vite-hub/vitehub/actions/runs/45181386544/job/137716993575) accepted the direct send, but observed neither the direct nor the deferred job marker. Verify both paths on your deployment before relying on Vercel Queue delivery.

Agent routes are not in the live smoke on any host.

### Nuxt

The Nuxt module has its own check. CI packs the ViteHub packages, installs them in one Nuxt app with a row for each package that `vite-hub/nuxt` installs, starts the app, and calls the routes of each row. One job runs it on the Nuxt 5 nightly and one on Nuxt 4.7 with the `nitro` package, so each cell holds for both. Each row runs in four modes: `nuxt build` with the Node server, `nuxt dev`, `nuxt build` with the `cloudflare_module` preset under `wrangler dev`, and `nuxt dev` with the Cloudflare host. `Not tested` means that the mode has a written exemption below. `Not checked yet` means that the package has no row yet.

<!-- support-matrix:nuxt:start -->
| Package | Node build | Node dev | Cloudflare build | Cloudflare dev |
| --- | --- | --- | --- | --- |
| `payments` | Tested | Tested | Tested | Tested |
| `kv` | Tested | Tested | Tested | Tested |
| `database` | Tested | Tested | Tested | Tested |
| `blob` | Tested | Tested | Tested | Tested |
| `cache` | Tested | Tested | Tested | Tested |
| `sync` | Tested | Tested | Tested | Tested |
| `rate-limit` | Tested | Tested | Tested | Tested |
| `daemon` | Tested | Tested | Tested | Tested |
| `queue` | Tested | Tested | Tested | Tested |
| `schedule` | Tested | Tested | Tested | Tested |
| `workflow` | Tested | Tested | Tested | Tested |
| `sandbox` | Tested | Tested | Not tested | Tested |
| `realtime` | Tested | Tested | Tested | Tested |
| `agent` | Tested | Tested | Tested | Tested |
| `channels` | Tested | Tested | Tested | Tested |
| `connections` | Tested | Tested | Tested | Tested |
| `gateways` | Tested | Tested | Tested | Tested |
| `mcp` | Tested | Tested | Tested | Tested |
| `choices` | Tested | Tested | Tested | Tested |
| `source` | Tested | Tested | Tested | Tested |
| `content` | Tested | Tested | Tested | Tested |
| `cms` | Tested | Tested | Tested | Tested |
| `workspace` | Tested | Tested | Tested | Tested |
| `markdown-template` | Tested | Tested | Tested | Tested |
| `i18n` | Tested | Tested | Tested | Tested |
| `seo` | Tested | Tested | Tested | Tested |
| `web-container` | Tested | Tested | Tested | Tested |
| `env` | Tested | Tested | Tested | Tested |
| `email` | Tested | Tested | Tested | Tested |
| `flags` | Tested | Tested | Tested | Tested |
| `forms` | Tested | Tested | Tested | Tested |
| `web-push` | Tested | Tested | Tested | Tested |
| `webhooks` | Tested | Tested | Tested | Tested |
| `auth` | Tested | Tested | Tested | Tested |
| `comments` | Tested | Tested | Tested | Tested |
| `quotas` | Tested | Tested | Tested | Tested |
| `search` | Tested | Tested | Tested | Tested |
| `console` | Tested | Tested | Tested | Tested |
| `logs` | Tested | Tested | Tested | Tested |
| `observability` | Tested | Tested | Tested | Tested |
| `bundle` | Tested | Tested | Tested | Tested |
| `device` | Tested | Tested | Tested | Tested |
| `forge` | Tested | Tested | Tested | Tested |
| `shell` | Tested | Tested | Tested | Tested |
| `browser` | Tested | Tested | Tested | Tested |
| `compress` | Tested | Tested | Tested | Tested |
| `analytics` | Tested | Tested | Tested | Tested |

Not tested:

- `sandbox`, Cloudflare build: `wrangler dev` does not start the Sandbox Container on a local machine: workerd logs `kj/timer.c++:30: overloaded: operation timed out` and then `exec() cannot be called on a container that is not running`, with rootless Docker and with rootful Docker 29. The repository's local e2e also treats Sandbox as live-only, and the `Sandbox Task Live E2E` job in live-smoke.yml runs it on Cloudflare.

Packages without a row:

- `cli`: The `vitehub` command, which the Database row runs.
- `docs`: A Nuxt module of its own, `vite-hub/docs/nuxt`, that `vite-hub/nuxt` does not install. It adds Nuxt UI and owns `/sitemap.xml`, `/mcp`, and the trailing-slash rule of the site, so it cannot share the primitives app. packages/docs/test/nuxt-consumer.test.ts builds it in a Nuxt app.
- `codemods`: Rewrites app source before it moves to ViteHub. It adds nothing to a Nuxt app.
- `presets`: Agent presets built from the other primitives.
- `runtime`: The shared error and request contracts of every primitive.
- `ui`: Vue parts that the other primitives render.
<!-- support-matrix:nuxt:end -->

## Qualifications

- **Local Vite:** Active integrations expose their imports, generated registries, and local state (Blob `fs`, KV `fs-lite`, Rate Limit `memory`, Workspace `local` or `memory`), and can still build output for an explicit or detected host.
- **Cloudflare and Vercel:** Integrations write host output (`wrangler.json` or `.vercel/output`), bindings, routes, and package-owned output; ViteHub can provision R2, D1, KV, and Queues on Cloudflare, and Blob stores plus project env on Vercel.
- **Netlify and Deno:** Netlify writes `.netlify/v1/functions` for Agent HTTP routes and static Schedules and uses `netlify-blobs`. Deno stages the Nitro app under `.output` (plus `.output/main.ts` and `Deno.cron` output with `schedule: true`) and needs documented Deno permissions for `deno-kv` and routes. Neither host has provisioning or live tests.
- **AWS Lambda:** Builds a Nitro `aws-lambda` bundle at `.output/server/index.mjs` for Node 24. It outputs the Lambda function bundle only and adds no new AWS drivers. Blob uses the existing `s3` driver with the Lambda execution role, and KV needs shared storage. Configure Redis, Upstash, or a Postgres Default Database for KV and KV-backed Cache. Schedule, Queue, Rate Limit, Realtime, Sandbox, and Daemon are unsupported, and Compress returns uncompressed responses with weak ETags. ViteHub provides no AWS provisioning, `vitehub link`, or `vitehub deploy` for AWS Lambda.
- **Nitro and UnJS:** Nitro is integration glue for package handlers and bridges, not a storage or execution provider, and has no provisioning or live matrix.
- **Node and self-hosted:** Local memory and filesystem providers stay single-process after deployment. ViteHub emits no single Node deployment bundle, provisioning plan, or live suite. Do not import generated package files in app code.
