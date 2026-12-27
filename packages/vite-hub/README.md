# vite-hub

[![npm version](https://img.shields.io/npm/v/vite-hub)](https://npmx.dev/package/vite-hub)
[![npm downloads](https://img.shields.io/npm/dm/vite-hub)](https://npmx.dev/package/vite-hub)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`vite-hub` is the ViteHub application distribution. It registers enabled integrations through one `vitehub()` call and exposes application APIs on explicit `vite-hub/*` feature imports.

Use it for a Vite or Nuxt application that needs Server Primitives, Agents, or both. Install an `@vite-hub/*` owner package directly when you are building a library.

`VITEHUB_HOST` selects the deployment host and is reserved. For an application Env field named `host`, use `env.source("APP_HOST", { canonical: false })` or a custom Env prefix.

## Install

```sh
pnpm add vite-hub
```

`vite-hub` includes Env, Source, Logs, and the Console endpoint. Every other feature is an optional peer, so an app installs and loads only what it enables. An app without features installs no feature package.

The CLI supports the features listed by `pnpm vitehub catalog`.

To turn on a feature, run `vitehub add`. It shows the plan, installs the packages, and edits the config or creates a starter file.

```sh
pnpm vitehub add <feature>
```

<!-- install-table:start -->
For example, `pnpm vitehub add forms` creates a starter file in `server/forms/` and installs the packages for Forms and Database.

For features outside the CLI catalog, such as Presets, install the packages by hand. The table lists the packages for each feature.

| Feature | Add these packages |
| --- | --- |
| `agent` | `@vite-hub/agent` |
| `analytics` | `@vite-hub/analytics` |
| `auth` | `@vite-hub/auth better-auth @better-auth/drizzle-adapter drizzle-orm@1.0.0-rc.6` |
| `blob` | `@vite-hub/blob` |
| `browser` | `@vite-hub/browser` |
| `channels` | `@vite-hub/channels`, and `@vite-hub/agent` for built-in adapters from `vite-hub/channels/adapters` |
| `server/comments.ts` | `@vite-hub/comments` |
| `compress` | `@vite-hub/compress` |
| `connections` | `@vite-hub/connections @vite-hub/database drizzle-orm@1.0.0-rc.6` |
| Console with Agents | `@libsql/client drizzle-orm@1.0.0-rc.6` |
| `vite-hub/console/ui` | `@vite-hub/ui @json-render/core @json-render/vue @vueuse/core` |
| `server/content.ts` | `@vite-hub/content`, and `@vite-hub/cms` for the store of `collections`. Content uses the app's `comark`, `@comark/html`, and `comark-ui`, which pnpm and npm install with it |
| `daemon` | `@vite-hub/daemon` |
| `database`, and a Database Definition, Connections, or Comments, which turn Database on | `@vite-hub/database drizzle-orm@1.0.0-rc.6` |
| `vite-hub/choices` | `@vite-hub/choices` |
| `vite-hub/device` | `@vite-hub/device` |
| `email` | `@vite-hub/email` |
| `vite-hub/forge` | `@vite-hub/forge` |
| `server/flags.ts` | `@vite-hub/flags @vite-hub/database drizzle-orm@1.0.0-rc.6` |
| Forms | `@vite-hub/forms @vite-hub/database drizzle-orm@1.0.0-rc.6 valibot` |
| `server/quotas.ts` | `@vite-hub/quotas @vite-hub/database drizzle-orm@1.0.0-rc.6` |
| `vite-hub/gateways` | `@vite-hub/gateways` |
| `i18n` | `@vite-hub/i18n` |
| `kv`, and `cache: { driver: "kv" }` | `@vite-hub/kv` |
| `.template.md` imports | `@vite-hub/markdown-template` |
| `mcp` | `@vite-hub/mcp`, and with `auth` also `@better-auth/oauth-provider` |
| `server/payments.ts` | `@vite-hub/payments @vite-hub/database drizzle-orm@1.0.0-rc.6` |
| `vite-hub/presets/*` | `@vite-hub/presets @vite-hub/agent` |
| `webPush` | `@vite-hub/web-push` |
| `queue` | `@vite-hub/queue` |
| `rateLimit` | `@vite-hub/rate-limit` |
| `realtime` | `@vite-hub/realtime` |
| `sandbox` | `@vite-hub/sandbox` |
| `schedule` | `@vite-hub/schedule` |
| `server/search/` | `@vite-hub/search @vite-hub/database drizzle-orm@1.0.0-rc.6` |
| Sync | `@vite-hub/sync @vite-hub/database drizzle-orm@1.0.0-rc.6` |
| `vite-hub/ui` | `@vite-hub/ui` |
| `vite-hub/web-container` | `@vite-hub/web-container` |
| Webhooks | `@vite-hub/webhooks @vite-hub/database drizzle-orm@1.0.0-rc.6 @vite-hub/queue` |
| `workflow` | `@vite-hub/workflow` |
| `workspace` | `@vite-hub/workspace`, and `@vite-hub/shell` for shell commands |
| `vite-hub/docs/*` | `@vite-hub/docs` |

If you use Database, including for Connections, Comments, Forms, Sync, or Webhooks, run `pnpm add -D drizzle-kit@1.0.0-rc.6` to generate migrations. With npm, pass `--save-exact` for pinned Drizzle RC packages so `package.json` keeps the exact version instead of a `^` range. For example, run `npm install --save-exact drizzle-orm@1.0.0-rc.6` and `npm install -D --save-exact drizzle-kit@1.0.0-rc.6`.
<!-- install-table:end -->

For a standalone navigation rail, install `@vite-hub/ui` and import `PrimitiveRail` from `vite-hub/ui/primitive-rail`. Import `vite-hub/ui/styles/primitive-rail.css` if you don't already load `vite-hub/ui/styles/core.css`.

A build with an enabled feature whose package is missing fails with the `pnpm add` command to run. Incompatible ViteHub packages fail the build; most other out-of-range peers only warn. An unsupported `drizzle-orm` version also fails the build with `VITE_HUB_PEER_VERSION_UNSUPPORTED` when Database is enabled or the build loads the Drizzle query adapter for Agent Invocations. Agent builds that do not load the adapter can keep an unrelated Drizzle version.

Vercel Workflow requires `@vercel/functions` for all definitions; add `workflow` and `@workflow/builders` to run discovered Workflows durably. See the [Workflow hosts guide](https://vitehub.dev/docs/workflow/hosts) for installation. Other provider SDKs, such as `@vercel/sandbox` for Sandbox Tasks, stay with their feature guides.

You need Node.js 24.15 or newer, Vite 8 or newer, and an ESM package with `"type": "module"` or a `vite.config.mts` file. Hosted primitives and model providers can also require credentials, network access, and billed accounts. Their feature guides list those requirements before the first provider call.

## Configure ViteHub

Choose one built-in deployment host. Application routes and feature imports stay unchanged when the target changes. When you omit `host`, ViteHub detects it from `VITEHUB_HOST`, then `NITRO_PRESET` or `SERVER_PRESET`, then the host variables of Cloudflare Workers Builds (`WORKERS_CI`), Netlify (`NETLIFY`), Vercel (`NOW_BUILDER`, `VERCEL`, `VERCEL_ENV`), Deno Deploy (`DENO_DEPLOY`, `DENO_DEPLOYMENT_ID`), and AWS Lambda (`AWS_LAMBDA_FUNCTION_NAME`). Generic AWS variables such as `AWS_REGION` do not select `aws-lambda`. Without any of them, it builds for `node`. `detectHost()` from `vite-hub` returns the same detected host, or `undefined`, so a config can choose host-specific options.

```ts
// vite.config.ts
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({ host: "node" })],
});
```

The options can also live in an optional `vitehub.config.{ts,mts,js,mjs}` in the project root: `export default defineVitehubConfig({ kv: true })` with `defineVitehubConfig` from `vite-hub`. `vitehub()` and `vite-hub/nuxt` load it. Inline options win over `vitehub:` in `nuxt.config.ts`, which wins over the file. `vitehub inspect config` prints the final options and the source of each one, and `loadVitehubConfig(root)` returns `{ file, options }`. Read [Config file](https://vitehub.dev/docs/reference/config-file).

This registers ViteHub's build integration. Your application still needs a server entry or a framework such as Nuxt. For Nuxt, use the `vite-hub/nuxt` module shown in the [installation guide](https://vitehub.dev/docs/getting-started/installation).

On Nuxt 5, server code imports ViteHub helpers such as `kv`, `db`, and `useQueue` from their `vite-hub/*` paths. When the app turns on Nuxt's `experimental: { nitroAutoImports: true }`, the module also auto-imports the server helpers of each enabled feature. A name that the app or another module already gives keeps that source, and ViteHub logs one warning. Read [Nuxt server auto-imports](https://vitehub.dev/docs/frameworks/nuxt-server-auto-imports).

On a Node host with persistent storage, set `dataDir` once. Enabled Agent State, Agent Invocation journal, KV, Blob, and Workspace integrations derive local paths from it. For example, `vitehub({ host: "node", dataDir: "/var/lib/app", agent: true, kv: true, blob: true, workspace: true })` uses that directory without per-store environment variables. Relative paths resolve from the configuration process's working directory. The host must mount persistent storage there; `dataDir` does not create a volume. Other hosts require their own storage providers.

Set `publicUrl` to the public origin of the deployed application, for example `vitehub({ host: "node", publicUrl: "https://agents.example.com" })`. Console invocation links, GitHub activity links, telemetry session links, and the default Auth base URL use it. A function receives each discovered Agent name. It applies to builds. When the build sets no `publicUrl`, the server reads the `VITEHUB_PUBLIC_URL` variable when it runs, so one build, such as a Docker image, serves any URL. In `vite dev`, request-bound Console and Auth flows use the request origin. GitHub activity and telemetry links have no request-origin fallback. Use the GitHub Channel `activity.publicUrl` override or the evlog `sessionUrl` callback to supply links in development. Server code reads the origin with `resolvePublicUrl()` from `vite-hub/runtime`, also in Workflows. A string `publicUrl` is also the default `--url` of `vitehub channels sync` and `channels history`. On the `cloudflare` host, it adds the custom-domain route and `workers_dev: false` to `wrangler.json` unless the app configures Worker routing.

Explicit store paths, remote URLs, and disabled services remain authoritative. Set `agent.invocations.databaseUrl` to preserve an existing journal location; `VITEHUB_AGENT_INVOCATIONS_DATABASE_URL` remains a runtime override. Changing paths does not migrate existing data.

## Run a complete first result

Choose the result that matches the application you are building:

- [First Server Primitive](https://vitehub.dev/docs/getting-started/first-server-primitive) builds and starts a local Node server, writes and reads a KV value, and returns `{"settings":{"theme":"system"}}` from `curl`.
- [First Agent](https://vitehub.dev/docs/getting-started/first-agent) builds and starts a local Node server, runs an offline Agent Invocation, and returns `{"text":"Hello, Ada. This result came from an Agent Invocation."}`.

Both guides use `vite-hub`, include complete files and commands, and need no provider credentials. Do not treat the configuration fragment above as a successful runtime check by itself.

Custom H3 and Nuxt routes can import `getRuntimeContext` from
`vite-hub/runtime`. Call it once per invocation to read the event's
Standard Context (`event["~standard"]`): request, bindings, host `waitUntil`,
and a fresh memo cache. Without a real host lifetime API, await the
returned `flushWaitUntil()` before responding. See the
[Runtime Context guide](https://vitehub.dev/docs/reference/context).

The public hosts are `aws-lambda`, `cloudflare`, `netlify`, `vercel`, `deno`, and `node`. Each resolves once to a host, runtime, Nitro output, packaging policy, and service adapters. The build fails when `nitro.preset`, `NITRO_PRESET`, `SERVER_PRESET`, or `VITEHUB_HOST` selects a different host than `host`. In Nuxt, without `host`, the host comes from `nitro.preset` when it names one, such as `cloudflare-module` or `aws-lambda`. `vitehub deploy --host <host>` is the exception on hosts that `vitehub deploy` supports: it builds with `VITEHUB_HOST=<host>` and `VITEHUB_HOST_SOURCE=cli`, and that host wins over `host`.

ViteHub derives one deployment identity from the nearest `package.json` name, falling back to the Vite root directory name. Set `name` to pin the identity explicitly. Cloudflare Workers Builds supplies its connected Worker through `WRANGLER_CI_OVERRIDE_NAME`; the Cloudflare host uses it after explicit `name` and fails when the two resolve to different values because the connected Worker remains the deployment target. Cloudflare uses the resolved identity for the default Worker, Blob bucket, Queue prefix, Rate Limit namespace, Sandbox, and Container names. Explicit Wrangler Worker names remain authoritative outside Workers Builds, while explicit Blob bucket, driver, and store options still win. The Workers Builds fallback derives deterministic names but does not provision the corresponding R2 bucket or Queue.

A Definition file turns its feature on, with no key: `server/agents/`, `server/auth.ts`, `server/browsers/`, `server/channels/`, `server/connections/`, `server/queues/`, `server/realtime/`, `server/schedules/`, `server/workflows/`, and `server/workspaces/`. Set the key to `false` to keep the feature off, or to an object to set its options. When the package of the feature is missing, the build fails with `VITE_HUB_DEFINITION_PACKAGE_MISSING` and the `pnpm add` command.

Agents run inline when Workflow is off. An Agent Definition does not turn Workflow on. Set `workflow: true` or add a Workflow Definition to use the configured Workflow driver. OpenWorkflow and Cloudflare Workflows make discovered Agent turns durable; the default Vercel driver still runs Agent turns inline.

Blob, Database, Email, KV, Rate Limit, and Sandbox Task have no Definition files to find, so they are opt-in with their key:

```ts
import { vitehub } from "vite-hub"

vitehub({
  blob: true,
  host: "cloudflare",
  database: true,
  email: {
    driver: "resend",
  },
  kv: true,
  rateLimit: true,
  sandbox: { tasks: true },
});
```

In Nuxt, `rateLimit: true` scans the active Nitro server directories, including `nitro.scanDirs`. Add other folders with `rateLimit.scanDirs`. An explicit `rateLimit.projectRoot` replaces Nuxt discovery.

See [Runtime and host support](https://vitehub.dev/docs/hosts/support-matrix) for the providers, limitations, and proof available on each host.

A Database Definition in `server/databases/` enables Database automatically when `database` is unset; `database: false` disables it (imports of `vite-hub/database` or `@vite-hub/database` fail the build, and `vitehub database` reports it disabled). Configure options via `vitehub({ database: { ... } })`, or set `database: true` explicitly (for example for `src/database.ts`). Adding `hubDatabase()` manually to `plugins` fails with `VITE_HUB_DATABASE_PLUGIN_CONFLICT`.

If a build reports `INTERNAL_R0002`, the fix names the hosts that provide the capability and tells you how to turn it off or which import to remove. It also lists a driver option when one is available, such as `sandbox: { tasks: { driver: "vercel" } }` on Node or `blob: { driver: "s3", bucket: "my-bucket" }` on Deno.

On the Deno host, `schedule: true` writes static Schedules as `Deno.cron` registrations. The generated `.output/main.ts` loads them before the Nitro server. Use the default Agent runtime for deployed routes. The host rejects `agent.runtime: "deno"` because it generates a separate server outside the deployed entrypoint. See the [Deno host guide](https://vitehub.dev/docs/hosts/deno).

The Deno host emits `.output/deno.json`, stages under `.output/node_modules` the packages that the server bundle keeps external and the Linux glibc binaries that bundled packages load at runtime, such as libSQL's native module, and writes `.output/deploy.mjs`, a non-interactive create-or-update runner used by the `node ./deploy.mjs` command in `.output/nitro.json`; set `DENO_DEPLOY_ORG` before deployment. The runner uses the resolved deployment identity as its app name, with `DENO_DEPLOY_APP` as an optional override, and uploads node modules when it creates or updates an app. The Node host emits a plain Node server artifact suitable for a VPS or container image; Docker is not a host.

The `aws-lambda` host emits a Nitro `aws-lambda` bundle at `.output/server/index.mjs` for AWS Lambda on Node 24. It builds function output only and adds no new AWS drivers: Blob uses the existing `s3` driver with the default AWS SDK credential chain (the Lambda execution role), while Schedule, Queue, Rate Limit, Realtime, Sandbox, and Daemon fail the build when enabled. Compress returns uncompressed responses with weak ETags in `auto` and `off` modes, rejects `mode: "always"` with `COMPRESS_ENCODINGS_UNSUPPORTED`, and disables static precompression. `vitehub link` and `vitehub deploy` do not support AWS Lambda. See [AWS Lambda](https://vitehub.dev/docs/hosts#aws-lambda).

Literal package calls through `createRequire` are staged when they survive tree shaking and their resolution base is an absolute path, a file URL, `import.meta.url`, or a static `new URL(..., import.meta.url)`. For a base computed at runtime, import the package or mark it external so the build can stage it.

## Build, inspect, and deploy

The host tells ViteHub which integrations and Provider Output to generate. Depending on the host and enabled features, a build can write Runtime Registries under `.vitehub`, Cloudflare Worker output and `wrangler.json` under `dist`, Vercel Build Output under `.vercel/output`, Netlify functions under `.netlify/v1`, or Node, Deno, and AWS Lambda artifacts under `.output`.

Nuxt's Cloudflare preset enables Nitro deployment configuration by default and
writes `.output/server/wrangler.json`. Set `nitro.cloudflare.deployConfig: false`
only when you manage that configuration yourself. `vitehub deploy` uploads the Worker secrets with each new version.
See [Upload secrets with the version](https://vitehub.dev/docs/hosts/cloudflare#upload-secrets-with-the-version).
With `cloudflare: { vars: true }`, the build writes the non-secret Server Env values it finds to the Worker's `vars`.
See [Worker vars from Server Env](https://vitehub.dev/docs/hosts/cloudflare#worker-vars-from-server-env).

A successful build proves that ViteHub discovered the configured definitions and wrote the selected output. It does not prove that remote resources exist, credentials are valid, deployment succeeded, or a hosted provider completed a live operation. Follow the selected [host guide](https://vitehub.dev/docs/hosts) for provisioning, environment variables, deployment commands, and current proof.

Generated files are for inspection and deployment. Application code must not import `.vitehub/**`, provider output directories, or Vite virtual module IDs. Use the public paths in the [import reference](https://vitehub.dev/docs/reference/import-paths).

Nitro output includes `.vitehub/nitro/error-log.mjs`. It logs each unhandled request error as `[vitehub] Unhandled error in <method> <path>` as text: the code, why, fix, and docs of the thrown error, its status, stack frames, and cause chain, while the response stays sanitized. Without it, Cloudflare Workers log only `{"status":500,"unhandled":true,"message":"HTTPError"}`. `vitehub({ observability })` replaces it with evlog.

`vitehub({ redirects: { host: "example.com", https: true, trailingSlash: "remove" } })` sends every request to one canonical address in one redirect: `301` for `GET` and `HEAD`, `308` for other methods. `trailingSlash` changes page paths only. `vite dev`, the prerender build, and requests that the app sends to itself, such as `useFetch()` during server rendering, never redirect. Local names, IP addresses, and preview hosts such as `*.workers.dev` (add more with `previewHosts`) keep their host and scheme. On Cloudflare, ViteHub sets `assets.run_worker_first` so static files redirect too. Move single pages with Nitro `routeRules`. On Cloudflare, ViteHub also writes their redirects to the static `_redirects` file, after the lines of `public/_redirects`. See [Redirect to one canonical address](https://vitehub.dev/docs/hosts/redirects).

`vitehub({ health: true })` adds `/_vitehub/health` for load balancers and container health checks, on every host. It answers `{ ok: true, version, commit, vitehub }`, where `version` is the app's `package.json` version, `commit` is the commit of the build from the CI or host variables, else from Git, else `null`, and `vitehub` is the installed `vite-hub` version. It checks each Database (`SELECT 1`), each KV store (one read), and each Blob store (opens the root directory on `fs`, lists up to one object on `s3` with `s3:ListBucket`, and checks object metadata on other drivers) of the app, with 2 seconds for each, and answers `503` with `ok: false` when one fails, for example `{ ok: false, commit, vitehub, checks: { database: { default: true }, kv: { default: false } } }`. The error goes to the server log, never to the response. `health: { route: "/api/health" }` moves the route. `health: { checks: ["database"] }` checks only the Database: list any of `"database"`, `"kv"`, and `"blob"`, or `[]` for none. A listed primitive that the app does not turn on fails the build.

`vitehub({ publicUrl, seo: { sitemap: true } })` serves `/sitemap.xml` and `/robots.txt` on every host. The sitemap lists the Nuxt pages without a dynamic part, the static prerender routes, the published Content pages with a URL, and the pages that `server/sitemap.ts` returns with `defineSitemap()` from `vite-hub/seo`. `exclude` leaves path prefixes out, and `pages: false` keeps only Content and `server/sitemap.ts` entries. URLs start with `publicUrl`, else the request origin; a build that prerenders the files needs `publicUrl` (`SEO_PUBLIC_URL_MISSING`). In Node, Deno, and Cloudflare builds, `redirects.trailingSlash` also sets the slash form of same-site page URLs in the sitemap. `robots: { disallow }` adds `Disallow` lines. ViteHub keeps the app's own `public/robots.txt`, and a server route for `/sitemap.xml` fails the build with `SEO_SITEMAP_ROUTE_EXISTS`. See [Sitemap and robots.txt](https://vitehub.dev/docs/hosts/sitemap).

`vitehub({ deploy: { check: ["/", "/api/products"] } })` makes `vitehub deploy` request those paths, and the health route with `health`, on the deployed URL after each deploy. A path that does not answer with a `2xx` status fails the deploy with the rollback command of the host. `deploy: { indexNow: true }` with a string `publicUrl` serves an IndexNow key file and sends the sitemap URLs to IndexNow after each production deploy. See [Check the deployed app](https://vitehub.dev/docs/cli/project#check-the-deployed-app).

`vitehub({ trustProxy: true })` trusts a proxy that ends TLS: when the server sees `http:` and the first `X-Forwarded-Proto` value is `https`, the request URL becomes `https:` before any middleware or route runs. It never reads `X-Forwarded-Host`. `VITEHUB_TRUST_PROXY=1` on the server, such as `docker run -e VITEHUB_TRUST_PROXY=1`, does the same without a rebuild, and Server Env describes it. In production, a configured public URL, such as `VITEHUB_PUBLIC_URL`, is the origin of every request. `vitehub({ sameOriginWrites: true })` answers `403` to a write with cookies whose `Sec-Fetch-Site` is `same-site` or `cross-site`, or whose `Origin` is not the app's origin; `exclude` lists path prefixes that take writes from other sites. See [Run behind a reverse proxy](https://vitehub.dev/docs/hosts/node-self-hosted#run-behind-a-reverse-proxy).

Production builds add `Built-With: ViteHub` to responses and static files by default. It contains no version. Set `vitehub({ poweredBy: false })` to omit it without changing the security headers.

Built output sends `Strict-Transport-Security: max-age=31536000`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin` on each response that does not set them itself, and on static files through `_headers` on Cloudflare and Netlify and a static-file route on Vercel. `vitehub({ security: { headers: { "X-Frame-Options": "SAMEORIGIN" } } })` changes, adds, or removes (`false`) one header; `security: { headers: false }` turns off the security headers only. `security: { maxBodySize: "1mb" }` answers `413` with `data.code: "VITE_HUB_REQUEST_BODY_TOO_LARGE"` to a larger request body, on every route. It adds no Content Security Policy. See [Add security headers and a body limit](https://vitehub.dev/docs/hosts/production#add-security-headers-and-a-body-limit).

A tab that is open during a deploy asks for files of the old build when it loads a lazy page or component. `vitehub()` and `vite-hub/nuxt` reload the page once when such a file is missing, and not again within 10 seconds. Call `preventDefault()` on the `vite:preloadError` event to handle it yourself. See [Open tabs after a deploy](https://vitehub.dev/docs/hosts/production#open-tabs-after-a-deploy).

`vitehub()` and `vite-hub/nuxt` register ViteHub rules with [Vite Doctor](https://github.com/onmax/vite-doctor) when the app runs it. The rules report misuse of every Server Primitive, for example internal or server-only imports, unchecked `[error, value]` results, secret Server Env values used as strings, unknown Definition names. Read [Doctor rules](https://vitehub.dev/docs/reference/doctor-rules).

## Run tasks

A task is a [Nitro task](https://nitro.build/docs/tasks) in `server/tasks/`. Use it for seeds, backfills, data repair, and one-off admin jobs. `vitehub()` registers each file with Nitro, so the app does not set `nitro.serverDir` or `nitro.experimental.tasks`.

This seed task adds a row to the `notes` table of the default Database:

```ts
// server/databases/default.ts
import { defineDatabase } from "vite-hub/database";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export default defineDatabase({
  schema: {
    notes: sqliteTable("notes", {
      id: integer("id").primaryKey({ autoIncrement: true }),
      title: text("title").notNull(),
    }),
  },
});
```

```ts
// server/tasks/db/seed.ts
import { useDatabase } from "vite-hub/database";
import { defineTask } from "nitro/task";

export default defineTask({
  meta: { description: "Add one demo note" },
  async run({ payload }) {
    const { db, schema } = useDatabase("default");
    const [note] = await db.insert(schema.notes).values({ title: String(payload.title ?? "Hello") }).returning();
    return { result: note };
  },
});
```

Start `vite dev`, then run the task from another terminal. The task runs in the dev server's Nitro runtime, with the same bindings as a request.

```sh
pnpm vitehub task list
pnpm vitehub task run db:seed '{"title":"First note"}' --yes
```

`vitehub inspect definitions --kind task` lists the task files without a running server. Read the [CLI guide](https://vitehub.dev/docs/cli/primitives#run-app-tasks) for payload options and limits.

## Configure TypeScript

In Nuxt, `nuxt prepare` registers request types in the server project even with `database: false`. Use the Node project for scripts that run outside Nitro.

In Vite, extend `vite-hub/tsconfig` to load ViteHub's generated declarations without adding `.vitehub` to your application `include`. This config requires TypeScript 5.5 or newer.

```json
{
  "extends": ["vite-hub/tsconfig"],
  "include": ["server/**/*.ts", "vite.config.ts"]
}
```

Run `vitehub types prepare` after installation so editors have `.vitehub/types.d.ts` before the first dev build:

```json
{
  "scripts": {
    "postinstall": "vitehub types prepare"
  }
}
```

Vite config resolution and builds also refresh the entry. Defining `files` in the application config replaces the inherited entry, so include `.vitehub/types.d.ts` there when taking ownership of `files`.

## Write server routes

`vite-hub/server` re-exports the H3 API of Nitro 3 (`nitro/h3`). Import route helpers from it, not from `h3`. The app does not install `h3`, and its routes keep the same imports when ViteHub moves to a new Nitro major.

If you already import from `h3`, check the APIs you use against Nitro 3's H3 API and migrate any incompatible APIs before switching to `vite-hub/server`.

```ts
// server/api/notes/[id].get.ts
import { defineHandler, HTTPError } from "vite-hub/server";

export default defineHandler((event) => {
  throw new HTTPError({ status: 404, message: `Note ${event.context.params?.id} not found` });
});
```

The ViteHub Doctor Extension (`vite-hub/doctor`) warns on `h3` and `nitro/h3` imports in apps that depend on `vite-hub` (rule `vitehub/prefer-vite-hub-imports`).

## Use feature APIs

```ts
import { defineAgent } from "vite-hub/agent";
import { workspaceShell } from "vite-hub/agent/capabilities";
import { env } from "vite-hub/env";
import { renderMarkdownFile } from "vite-hub/markdown-template/file";
import { renderMarkdownTemplate } from "vite-hub/markdown-template";
import { defineWorkspace } from "vite-hub/workspace";
import { defineWorkflow } from "vite-hub/workflow";
```

The root export intentionally contains only the framework configuration API. Feature code belongs on a feature subpath. Each feature subpath is `export * from "@vite-hub/<feature>"` and nothing else, so `vite-hub/agent` and `@vite-hub/agent` behave the same. `test/pure-facades.test.ts` enforces it.

Render a local prompt with `renderMarkdownFile(new URL("./prompt.md", import.meta.url), { data })`. File rendering reads only the requested file at runtime; references such as `@./fragment.md` remain literal, so compose any additional Markdown explicitly before rendering. Use `renderMarkdownTemplate(text, { data })` for content already loaded from a Workspace, Source, or application storage.

Built-in Agent Drivers and Sandbox runtimes are selected by literal or tagged values, so they do not need provider-specific ViteHub imports. Install an optional external provider or SDK explicitly when its runtime requires one.

## Read the reference

- [Installation and owner-package selection](https://vitehub.dev/docs/getting-started/installation)
- [Configuration options](https://vitehub.dev/docs/reference/config-options)
- [Runtime and host support](https://vitehub.dev/docs/hosts/support-matrix)
- [Generated files](https://vitehub.dev/docs/development/generated-files)
- [Public import paths](https://vitehub.dev/docs/reference/import-paths)

## Record Agent invocations

An app with Nitro-hosted Agents records their invocations in the default journal, with the Console on or off. It is local SQLite at `.vitehub/data/agent-invocations.sqlite` (under the project root in development, and under the working directory of the server in a production build), or `agent-invocations.sqlite` next to a `file:` Agent State database on the node host, or the D1 binding of the default Database Definition in a Cloudflare production build, or the Postgres `default` Database in a node production build without `databaseUrl` or `dataDir`. The Console only reads it. The Netlify host and `agent.runtime: "deno"` require `agent.invocations: false` and journals configured on each Agent Definition; they reject an omitted or configured app-wide journal with `VITE_HUB_R0132`. Set the default journal options in `agent.invocations`:

```ts
import { vitehub } from "vite-hub"

vitehub({
  agent: {
    invocations: {
      databaseUrl: "file:/var/lib/app/agent-invocations.sqlite",
      retention: { maxAge: "14d", maxSize: "30%" },
      observations: { maxCount: 1024 },
    },
  },
})
```

`databaseUrl` takes a `file:` or libSQL URL, and `VITEHUB_AGENT_INVOCATIONS_DATABASE_URL` overrides it at runtime, with `VITEHUB_AGENT_INVOCATIONS_DATABASE_AUTH_TOKEN` for an authenticated endpoint. `retention` takes `maxAge`, `maxRecords`, and `maxSize`. The SQLite journal keeps every terminal record by default; the D1 and Postgres journals default to 30 days and 10,000 terminal records and do not support `maxSize`. On a Worker without D1 or a remote URL, the journal stays in memory. `console.databaseUrl`, `console.retention`, `console.observations`, and `VITEHUB_CONSOLE_DATABASE_URL` are removed and fail with a message that names the new option. ViteHub does not move records from the old `.vitehub/data/console.sqlite` file. See [the default journal](https://vitehub.dev/docs/agents/invocation-storage#use-the-default-journal).

`getAgentInvocations()` from `vite-hub/agent` returns the app-wide journal. `await getAgentInvocationsDatabase()` from `vite-hub/agent/invocations/drizzle` opens Drizzle over the default journal on first use, for queries and atomic writes such as `db.batch()` on D1. Check the returned `driver` before destructuring to narrow the D1 or libSQL database and schema types. D1 inserts require non-null `search` and `summary`; libSQL reads allow null while legacy rows await backfill. The D1 `db.transaction()` method rejects before the callback runs. It resolves to `undefined` for another journal store, for `agent.invocations: false`, for the in-memory journal of a Worker, and for the default journal in a Postgres Database.

Set `invocations` on an Agent Definition to record into another journal, such as the app's Database:

```ts
import { defineAgent } from "vite-hub/agent"

export default defineAgent({
  driver: { model: "openai/gpt-5.1-mini" },
  invocations: "database",
})
```

Set `agent: { invocations: "database" }` in the `vitehub()` options to give every Agent Definition the same journal. An Agent's own `invocations` value replaces it, and `invocations: false` turns it off. `"memory"` keeps records in the server process. The object form, such as `{ store: "database", database: "journal", content: "content" }`, accepts the other `defineAgentInvocations()` options.

The store uses a discovered ViteHub Database and creates its journal tables on first use. It supports local SQLite and hosted libSQL through Drizzle, plus native Cloudflare D1. D1 over HTTP is rejected by a read-only probe before schema creation or writes because its raw query results do not contain column names. The `database` option defaults to `default`.

On a Postgres Database, the store does not create tables. ViteHub adds `vitehub_agent_invocations` and `vitehub_agent_invocations_observations` to that Database, so `vitehub database generate` writes their migration and `vitehub database migrate` applies it. Without the tables, the first journal operation fails with `AGENT_INVOCATION_POSTGRES_TABLES_MISSING`. Claims expire by the database clock, so several Node instances can share one journal.

Retention defaults to 30 days and 10,000 terminal records. To change a limit, pass `createDatabaseAgentInvocationStore({ maxAge, maxRecords })` from `vite-hub/agent/invocations/database` to `defineAgentInvocations({ store })` from `vite-hub/agent/server`. Set either limit to `false` to disable it. The Console shows a configured journal but does not own its retention settings.

## Add a Console app

Create `console/shop/orders.vue` and `console/shop/stock.vue` to add a **Shop** group with two pages. A single file such as `console/customers.vue` appears under **Apps**. In Vue setup, import `useConsole` from `vite-hub/console/vue` and use `const { call } = useConsole()`. Then `await call("shop.orders")` runs `server/operations/shop/orders.ts` on your project with the reader's Console access. See [Console apps](https://vitehub.dev/docs/console/console-apps) for types, project trust and write access.

## Invoke Agents from the Console

The Console **Skills** page shows the bundled files of each discovered Agent Definition in a searchable tree. Read Markdown previews or file source, including supporting references and scripts. Source-mounted Skills are available in the session Workspace. See [Inspect Skills](https://vitehub.dev/docs/console/agents#skills-and-usage).

The Console **Usage** page provides session history with date, Agent, status, and search filters. Open a row to inspect that session in the existing Agents view. History keeps completed, failed, and cancelled Agent Invocations visible even when token or cost evidence is unavailable. Totals use the same filters as the history table. See [Session history and usage](https://vitehub.dev/docs/console/agents#skills-and-usage) for the identity, coverage, and pagination contract.

In development, open `/_vitehub/console/` on this machine. With `defineContent({ authorize: "console" })`, the editor uses the local developer's Content permissions. Agents do not inherit that access. Production requires a signed Console member.

Deployed apps do not serve the Console UI or its MCP server. The lazy `/_vitehub` routes open the Comments pill when it is enabled, or redirect to the configured Console otherwise. Apps with the pill also serve Site access at `/_vitehub/site`. In an app with Content, the pill also has a **Content** tool with a **Draft** action that switches the page between its draft and its published view. A page link with `?vitehub=content` opens it in Draft view after Console sign-in, if the person may read the draft; the document editor copies a shorter link, `/_vitehub/site?kind=preview&…`, with **Copy share link**. See [Draft and Published on the page](https://vitehub.dev/docs/content/preview#draft-and-published-on-the-page). At startup, the app registers a loader for Agent operations without loading the Console runtime. The runtime loads on the first Console request or when another feature first needs it.

The hosted Console and the CLI send signed requests to `POST /_vitehub/rpc/<operation>`. `console: true` takes only requests signed with an Ed25519 key whose public key is in a `VITEHUB_CONSOLE_KEY_<NAME>` runtime env var. A dev server without such a var also answers this machine without a signature, so the local `vitehub` CLI works. `console: { auth: false }` takes calls without a signature from this machine, for development; a production build with it fails with `VITE_HUB_B0022`, even with `authorize` set.

Without a `console` option, `vite dev` serves the operation RPC, so `vitehub <command>` works. `console: false` turns the Console endpoint off completely: no `/_vitehub` route in development or production.

Add `authorize: "./server/console-authorize.ts"` to decide who may use the Console. The file default-exports `defineConsoleAuthorize()` from `vite-hub/console/auth`. It receives the `Request` and the signer and its `key` name: `via: "console"` with the `user` and `team` that the Console signed, or `via: "cli"` with no `user`. When the ViteHub MCP of the Console calls for the user, `surface` is `"mcp"`: the RPC then refuses operations with `exclude.mcp`, runs the others as the `mcp` caller, and refuses a destructive call that the person did not confirm. A caller with `readOnly: true` runs only operations that read. The app ignores caller fields that it does not know, so a newer Console can still call it. An Agent that calls Console operations as tools receives `via: "agent"`, never a signed `via`. With `auth: false`, it receives only the `Request`. It returns `true`, `false`, a `Response`, or `{ sections: ["content"] }` to allow only some Console sections. Every Console operation declares its section, and the server returns `403` outside the allowed sections. The navigation hides the other sections.

Set `console.url` to the origin of a self-hosted Console, such as `https://console.example.com`. `/_vitehub`, `hostedConsoleUrl()`, the Site access sign-in, and the Console segment of the Comments pill then go there. It defaults to `https://console.vitehub.dev`. The build refuses a value that is not an `https://` origin without a path, or `http://localhost`. The MCP client section runs on the Console server, so the app needs nothing for it. See [Connect to MCP servers](https://vitehub.dev/docs/console/mcp-client).

`invoke` defaults to `true` on the development server and `false` in a production build. Invocation also enables the Schedules page **Run now** button and the `schedule.run` operation (`vitehub schedule run <name>`) for Static Schedule Definitions that do not set `manual: false`; see [Run Schedules on demand](https://vitehub.dev/docs/cli/primitives#run-a-schedule-on-demand).

`impersonation: true` adds the `auth.impersonate` and `auth.stop-impersonating` operations. The Console calls one as the person, then opens the app's `/_vitehub/site` with an `impersonate` token that it signs for 60 seconds. The browser's app session must belong to the email of the signed Console person and have Better Auth's `impersonate` permission. It is off by default. It needs app Auth with Better Auth's admin plugin and `events.store`. The session lasts one hour by default and cannot create credentials.

Content previews (`documents.preview`) use the same route with a `preview` token. A token works for 60 seconds, for the app URL and the kind that it names, in the browser that started the visit. The app keeps no state and needs no store for it. See [Impersonation and Content preview](https://vitehub.dev/docs/console/site-access#impersonation-and-content-preview).

Auth changes from the Console, such as `auth.ban`, run as the app user with the email of the signed Console person, with a live app session of that user. CLI calls name no person, so they cannot run Auth changes.

All Console paths use the application base: an explicit ViteHub application base (set from Nuxt `app.baseURL`), otherwise a root-relative Vite `base`. With `base: "/portal/"`, the route is `/portal/_vitehub/rpc/<operation>`. Absolute and protocol-relative Vite bases such as `https://cdn.example/portal/` and `//cdn.example/portal/` are asset CDN URLs; without an explicit application base, the route stays at the root. Relative bases (`""` or `"./"`) also use root routes. When Nitro `baseURL` matches the application base, Nitro adds it once.

Console operations use signed requests on `POST /_vitehub/rpc/<operation>`. For [live Content editing](https://vitehub.dev/docs/content/editing-together), the Console also signs each WebSocket connection and explicit save to a document room. Each caller has an Ed25519 key pair. The app reads the public keys from `VITEHUB_CONSOLE_KEY_<NAME>` variables of the host environment on each request, on Cloudflare from the Worker `env`. A key is 43 base64url characters, the raw 32-byte public key. The ViteHub Console makes one key pair for each linked app and shows its line. `vitehub secret console-key [name]` makes one for the CLI, which signs with `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>`. A request carries two headers: `x-vitehub-signature: key=<NAME>, t=<seconds>, origin=<app origin>, body=<SHA-256>, v1=<signature>` and `x-vitehub-caller`, the base64url JSON of who calls. The Ed25519 signature covers `vitehub-signature-v1`, the method, the path and query, the app origin, the time, the key name, the SHA-256 of the exact body bytes, and the caller header, one per line. The app origin is `vitehub({ publicUrl })` when it is set, else the URL of the request as the host routed it; `Host` and `X-Forwarded-*` headers never count. The app refuses a time more than 5 minutes off. Refusals are `401` with `CONSOLE_SIGNATURE_MISSING`, `CONSOLE_SIGNATURE_STALE`, `CONSOLE_SIGNATURE_ORIGIN`, `CONSOLE_KEY_UNKNOWN`, `CONSOLE_SIGNATURE_INVALID`, or `CONSOLE_SIGNATURE_BODY`. No key, or a malformed one, is `500` with `CONSOLE_KEY_NOT_CONFIGURED` or `CONSOLE_KEY_MALFORMED`. Bearer tokens and cookies never count. Rotate a key by adding a key with a new name, then removing the old variable. See [Sign Console requests](https://vitehub.dev/docs/console/signed-requests).

A call without a signature, with `auth: false` or on a dev server without a `console` option, must come from the app origin, or send `x-vitehub-console: 1` without an `Origin` header, so a foreign page cannot call it without a CORS preflight. Browsers cannot call the Console route from another origin. Each Console operation is one stateless `POST /_vitehub/rpc/<operation>` request with the operation input as its JSON body, and one whocalls Result as its response, `{ "ok": true, "output": … }` or `{ "ok": false, "failure": { "code", "why", "fix" } }`, so hosts such as Cloudflare Workers can send consecutive calls to different instances. The `project.get` operation (`vitehub project get`) returns `{ protocol: 1, name, vitehub, build, comments, sections, operations }`: the `vite-hub` version, the time and Git commit of the production build, the open Comments count when available, and the installed sections and operations that `authorize` allows for the caller. The Console page also gets `navigation`, the answer of `sections.list`, so it opens a project with one call. It works without Agents. See [Read the project](https://vitehub.dev/docs/console/sections#read-the-project).

[console.vitehub.dev](https://console.vitehub.dev) is the Console app, [`@vite-hub/console`](../console). People sign in with GitHub or a passkey, link apps for their team, and the Console server signs each call with the key of the link. It calls apps from its server, so it cannot open a `vite dev` server on your machine; use the `vitehub` commands there. `hostedConsoleUrl(projectUrl, path)` from `vite-hub/runtime` builds a link to one page of a project, such as `https://console.vitehub.dev/open?project=<app URL>&path=/kv`. The Console opens the page in your active team if you can access the app there. Otherwise it switches to the one team that gives you access to that URL. If no team matches or several others match, it opens Home.

Console invocation requests accept a `prompt`, optional `invokerProfileId`, and optional prior `messages`. Use the `ConsoleAgentInvocationInput` type from `vite-hub/console`. History requires valid user or assistant Messages with unique IDs and only text, file, image, or audio parts. The Console rejects tool and approval parts, appends the new user prompt, and starts a new invocation. See the [Console guide](https://vitehub.dev/docs/console/agents#start-agent-invocations) for the access and history contracts.

The Console reads the app-wide Agent journal. It does not configure or store one. See [Record Agent invocations](#record-agent-invocations).

`inputCommands({ debug: true })` from `vite-hub/agent/capabilities` adds a `/debug` input command. It replies with the Console URL of the previous Invocation of the same Agent. When the current Invocation has a Channel thread, it uses the previous Invocation in that thread. The Agent Driver does not run. `/debug` needs `vitehub({ console })`; without it, the command replies that the Console is not enabled. A `debug` entry in `commands` replaces the built-in command.

## Console images

The Console accepts up to ten PNG, JPEG, WebP, or GIF images per message, within a combined 10 MiB limit. Configure durable Blob storage to keep the bytes, and content-enabled Invocation storage to keep message references. Agents can return published Blob image URLs in Markdown. See [Console usage](https://vitehub.dev/docs/console/agents#attach-images).

Console image uploads require invocation to be enabled. The Console fixes the Agent, route, and invoker profile when submission starts, so switching Agents during an upload cannot redirect the input. Uploads without a usable Blob serving URL are removed before the request fails.

## Logs

`vite-hub/logs` exports the read-only `LogSource` contract and a bounded local buffer (`createLogBuffer()`) for development inspection without adding an exporter. Import Evlog's logger API from `evlog`. Read the [Logs guide](https://vitehub.dev/docs/logs) and [Logs contract](src/logs/README.md) for retention, redaction and source ownership.

Logs has its own `logs` key. Turn it on with `vitehub({ console: { auth: false }, logs: true })` during local development. It attaches a bounded buffer to Evlog's existing drain and reuses an installed Evlog Nitro module. Pass `logs: { maxEntries: 256 }` to size the buffer, and `observability: { evlog: { redact: true } }` to configure Evlog when ViteHub owns its setup. If another integration already installed Evlog, configure the options there.

`observability: { browserErrors: true }` sends uncaught browser errors to `POST /_vitehub/browser-errors`, and the server logs each one as an error on the Evlog event of that request. A Vite app gets a script in `index.html`, and a Nuxt app a client plugin that also reports `vue:error`, `app:error`, and `app:chunkError`. Both report chunks that fail to load. Send an error that the app catches, or a warning, with `reportBrowserError(error, { action, level, fields })` from `vite-hub/logs/client`. The route takes same-origin requests only, 16 KiB at most, and 20 reports a minute from one address. It is off by default. See [Log browser errors](https://vitehub.dev/docs/logs/configure#log-browser-errors).

For production, use `logs: { source: './server/logs.ts' }`. That server module must default-export a `LogSource` from `vite-hub/logs/source` that reads the existing backend. Without `observability`, this form starts no logger, buffer, SDK, or exporter. `logs: true` fails a production build because a temporary process buffer cannot provide shared production history. The source owns retention and cursor semantics and must apply each advertised filter.

Explorer and Stream keep selected event data in the right inspector. Search includes structured fields. Follow refreshes the newest page every two seconds and is a polling view, not guaranteed delivery of every event. The browser retains at most 1,000 loaded events. The Console shows local retention limits and dropped or evicted counts. The same read operation is available as `vitehub logs list --level error --limit 50 --json` and through Console RPC `logs.list`, under the same section access policy.

With the Cloudflare host, ViteHub defaults the generated Wrangler configuration to `observability: { enabled: true }`, with or without `logs`. An `observability` key in the project `wrangler.json` or in `nitro.cloudflare.wrangler` is preserved, including `enabled: false`. This enables Cloudflare's native collection. It does not create an exporter, configure a destination, or connect that history to the Console. Those remain owned by the existing backend and its source adapter.

## Agent Skills

In the browser, pass file contents to `defineSkill()` or `defineSkills()` from `vite-hub/skills` to validate and preview skills without Node.js built-ins.

`vite-hub/skills` serves the Agent Skills of an app to coding agents from one list. `defineSkills()` reads an `import.meta.glob()` of `skills/**` and starts a skill at each `SKILL.md`. `serveSkills(request, skills)` answers Agent Skills Discovery v0.2.0 at `/.well-known/agent-skills/` (index with digests, `.tar.gz` for a multi-file skill) and v0.1.0 at `/.well-known/skills/`, which `npx skills add <origin>` reads. It returns `undefined` for other paths, so it fits in a middleware. `skillsMcp(skills)` gives the MCP Skills extension results (`skills/list`, `skills/get`, `skill://` resources) for any MCP server library. Its results are private and not cached; `skillsMcp(skills, { cache: { ttlMs, cacheScope: "public" } })` lets clients keep them. Pass a function instead of a list to change the skills at runtime. `skillSettings(skills, { store: kv })` adds a switch to each skill: default-export it from `server/skills.ts`, serve `settings.enabled`, and turn skills on and off without a deploy in the Console **Served skills** section or with `vitehub served-skills set <name> false`. Read the [Agent Skills guide](https://vitehub.dev/docs/console/skills).

```ts
// server/middleware/skills.ts
import { defineHandler } from "vite-hub/server"
import { defineSkills, serveSkills } from "vite-hub/skills"

const skills = defineSkills(import.meta.glob("../../skills/**", { query: "?raw", import: "default", eager: true }))

export default defineHandler(event => serveSkills(event.req, skills))
```

## ViteHub MCP

Apps do not serve a Console MCP. Agents connect to the ViteHub MCP of the Console: `https://console.vitehub.dev/mcp` for docs tools without sign-in, and `https://console.vitehub.dev/mcp/account` with a Console account for docs and project tools, which run the operations of the team's apps with signed calls. An operation sets `mcp: { catalog: true }` to be in it, or `exclude.mcp` with the reason to stay out of it. See [ViteHub MCP](https://vitehub.dev/docs/console/mcp). For an MCP server of your own app, see `vitehub({ mcp: true })` and [MCP server](https://vitehub.dev/docs/mcp).
