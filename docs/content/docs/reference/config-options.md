---
title: Config options
description: The main ViteHub config options, their defaults, and where provider choices go.
navigation.order: 55
navigation.group: Build
icon: i-lucide-sliders-horizontal
---

Integration Options are the options you pass to `vitehub()` or a package's Vite plugin. Pick the provider here when the choice changes generated output, bindings, imports, or deployment.

## Built-in host

`vitehub()` builds for exactly one built-in `host`: `cloudflare`, `netlify`, `vercel`, `deno`, or `node`. Set `host` to select it explicitly, or omit it to detect the host from the environment and fall back to `node`. The host sets the runtime, Nitro output, packaging, and built-in Blob, Queue, Rate Limit, and Sandbox adapters. A `VITEHUB_HOST` that names another host fails the config. A `nitro.preset`, `NITRO_PRESET`, or `SERVER_PRESET` that names another host fails the build. A host build variable, such as `VERCEL`, `NETLIFY`, `WORKERS_CI`, or `DENO_DEPLOYMENT_ID`, that names another host fails the production build, and dev prints a warning once. Set `VITEHUB_HOST` to build for another host on purpose.

`name` is the deployment name. On Cloudflare it resolves from explicit `name`, `WRANGLER_CI_OVERRIDE_NAME`, the nearest `package.json` name, then the Vite root folder name. An explicit `name` that differs from `WRANGLER_CI_OVERRIDE_NAME` fails. It names default Worker, Blob, Queue, Rate Limit, Sandbox, and Container resources without creating them. Explicit Wrangler or driver names win, and the deployment manifest records the name and its source. See [Cloudflare](/docs/hosts/cloudflare).

| Import | Public type | Placement | Defaults |
| --- | --- | --- | --- |
| `vite-hub` | `ViteHubOptions` | `vitehub({ host })` in Vite `plugins` | Includes Env. Turn on other features with `true` or an options object. |

- If the host cannot support a feature you ask for, the build fails. It never picks a weaker provider in silence.
- The `node` host keeps its filesystem Blob store on one host and its memory Rate Limiter in one process, on purpose.
- The `deno` host rejects Schedule and `agent.runtime: "deno"`, because its deployed Nitro entrypoint does not include those generated servers. Deno output stages runtime packages, validates a deployment manifest, and adds a non-interactive create-or-update runner.
- The `@vite-hub/*/vite` packages export the plugins that `vitehub()` composes, for library authors. An app that adds one to `plugins` gets Doctor rule [VHUB0040](/docs/reference/doctor-rules#vhub0040), and `npx @vite-hub/codemods owner-plugins` moves it into `vitehub()`.

A Definition file in its [directory convention](/docs/reference/file-conventions) turns its feature on without a config key (a Channel that receives webhooks also turns on Agent). `vitehub()` turns on Blob, Database, KV, Observability, Rate Limit, and Sandbox Task with `true`, and accepts `email: true` only on Cloudflare (other hosts require explicit provider options).

`vitehub()` is the main config place. The optional [`vitehub.config.ts`](/docs/reference/config-file) is the other one. Call it with no argument for the defaults. Each feature has one key, `<feature>?: boolean | <Feature>Options`, and `vite-hub` exports each option type with that name, such as `KVOptions` and `ObservabilityOptions`. Vite does not read top-level feature keys such as `kv` or `env`. A key that is not a ViteHub option, such as `rate-limit`, fails the build with `VITE_HUB_UNKNOWN_OPTION`, and the fix names the closest option. The shared option check reports `VITE_HUB_INVALID_OPTION` for wrong types such as `blob: 1` or `docker: "yes"` and names the accepted forms. Options such as `console` and `dataDir` have their own validators and can report different errors.

## Vite Integration options

In `vitehub()`, set a key to `false` to turn the feature off. Omit it to keep the feature off, unless a Definition file of the feature exists, such as `server/auth.ts` or a file in `server/queues/`. Set `true` for the defaults, or an object to set options.

| Package | Public type | Placement | Confirmed options and defaults |
| --- | --- | --- | --- |
| Agent | `AgentOptions` | `agent` config key in `vitehub()` | `false` disables Agent in `vitehub()`. Omission turns it on when `server/agents/` exists, and keeps it off otherwise; `true` enables inferred defaults, and an options object enables and configures it. `runtime`: `auto`, `cloudflare-agents`, `deno`, `unknown`, `vercel`, `vite`; default `auto`. `execution`: `inline`, `sandbox`, `workflow`; default `inline`. `imports` defaults to `true`. `invocations` (`vitehub()` only) sets the app-wide [Invocation journal](/docs/agents/invocation-storage#use-one-journal-for-every-agent): `"database"`, `"memory"`, `false`, `{ store, ...options }`, or the [default journal](/docs/agents/invocation-storage#use-the-default-journal) options `{ databaseUrl, observations, retention }`; omission installs the default journal, with the Console on or off. `providers.state.driver` defaults to `auto`. Automatic state uses Cloudflare state on Cloudflare and local SQLite at `file:.vitehub/data/agent-state.sqlite` during Vite development; production output requires a durable `VITEHUB_AGENT_STATE_URL` or explicit provider options. Hosted Agent Definitions mount `/_vitehub/agents/[agent]/chat`; each Agent's route-enabled Channel controls whether it answers. Webhook routes remain Channel-owned and available for adapter delivery. Set `routes.discordGateway` to generate the Discord Gateway listener route; `true` selects the package default route. `routes.inspection` is disabled by default; `true` mounts `/_vitehub/agents/[agent]/inspection`, while a string selects a custom route. Inspection includes operational metadata and does not add authorization. The host must authorize the route before ViteHub resolves the Agent. `shutdown.drainMs` sets the default for `VITEHUB_SHUTDOWN_DRAIN_MS`, the shared budget of every [stop signal drain](/docs/agents/process-hosts#drain-agent-work-on-stop-signals) on a persistent server; `shutdown: false` removes the inline Chat drain. |
| Analytics | `AnalyticsOptions` | `analytics` config key in `vitehub()` | Omission or `false` disables Analytics. `true` keeps events in the default Database and turns Database on. `driver`: `database`, `kv`, `cloudflare`, `plausible`, `posthog`, `umami`, or the path of your own driver module; default `database`. `retention` defaults to `365d` for `database` and `90d` for `kv`. `pageviews` defaults to `true`. `remote` defaults to `false`, so `vite dev` keeps events for hosted drivers in memory. See [Configure](/docs/analytics/configure). |
| Auth | `boolean` | `auth` config key in `vitehub()` | `server/auth.ts` turns Auth on without the key, and `false` disables the integration. Every other Auth option is in `defineAuth()`: `basePath` default `/api/auth`, `route: false`, `access` with the sign-in pages `signIn` and `afterSignIn`, `database`, `secondaryStorage`, and `components.prefix`, which renames [`<AuthPermission>`](/docs/auth/abilities) in Nuxt. Pass a callback to `defineAuth()` for options that you resolve at runtime. |
| Blob | `BlobOptions` | `blob` config key in `vitehub()` | Omission or `false` disables Blob in `vitehub()`; `true` enables the selected host's store, and an options object enables and configures it. Driver literals include `fs`, `cloudflare`, `netlify-blobs`, `vercel`, `minio`, `s3`, `gcs`, `azure`, and other exported Blob drivers. Defaults: `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_BUCKET` select `s3` on every host; Cloudflare hosting selects `cloudflare` binding `BLOB`; Netlify hosting selects `netlify-blobs`; `BLOB_STORE_ID`, `BLOB_READ_WRITE_TOKEN`, or Vercel hosting selects `vercel` with `access: "public"`; otherwise the integration selects `fs` at `.vitehub/data/blob`. In `vite dev`, an inferred Vercel Blob store uses `fs`, and an inferred R2 store uses `fs` when the dev runner has no R2 binding, unless the store sets `remote: true`. Builds ignore `remote`. MinIO defaults to bucket `vitehub-blob`, endpoint `http://localhost:9000`, region `us-east-1`, and `forcePathStyle: true`. `images` sets image variants: `transformer` is `auto` (default), `sharp`, `cloudflare-images`, or `passthrough`; `sizes`, `quality`, and `binding` (default `IMAGES`) tune it; `false` serves originals. |
| Browser | `BrowserOptions` | `browser` config key in `vitehub()` | `false` disables Browser in `vitehub()`. Omission turns it on when `server/browsers/` exists; `true` enables Cloudflare Browser Run actions with binding `BROWSER`, `{ binding }` changes the binding name, and `remote: true` connects local Wrangler development to the hosted service. Browser Definitions currently require the Cloudflare host. `vitehub()` generates the binding and required compatibility fields while preserving unrelated Wrangler fields. |
| Bundle | `boolean` | `bundle` config key in `vitehub()` | Omission or `false` writes nothing. `true` writes a report of each production build to `.vitehub/bundle/`: client and server size, the code that loads at startup, and the package or folder of each module. Read it with `vitehub bundle` and `vitehub bundle why <package or file>`. Development is not measured. See [Bundle reports](/docs/bundle). |
| Cache | `CacheOptions` | `cache` config key in `vitehub()` | Omission or `false` leaves Nitro's `cache` mount unchanged. `true` mounts the host's store: Workers KV (driver `cloudflare`) with binding `CACHE` (with `namespaceId`, or an existing `CACHE` namespace ID) on Cloudflare, Vercel Runtime Cache (driver `vercel`) on Vercel, Deno `deno-kv` with base `cache`, Node `fs-lite` at `.vitehub/data/cache` (or `<dataDir>/cache`). Netlify has no default and fails the build. An options object selects one of these drivers; each driver requires its host. Cloudflare accepts `binding` and `namespaceId`, `fs-lite` and `deno-kv` accept `base`. Development uses `fs-lite` at the local cache directory. `{ driver: "kv" }` works on every host: it stores the cache in the default KV Store under the `nitro-cache:` prefix (`base` changes it), in development too, and requires `kv`. A `cache` mount in `nitro.kv` (`nitro.storage` in Nuxt) takes precedence. |
| Channels | `ChannelsOptions` | `channels` config key in `vitehub()` | `false` disables Channel discovery in `vitehub()`. Omission turns it on when `server/channels/` exists; `true` discovers `server/channels/<path>.ts` and `<path>.channel.ts`. `projectRoot` changes where ViteHub looks for those files. Connectors and provider credentials belong in the Channel Definition. |
| Compress | `CompressOptions` | `compress` config key in `vitehub()` | Omission or `false` disables Compress. `true` enables host-aware defaults, and an options object tunes `mode` (`"auto"`, `"always"`, `"off"`; default `"auto"`), `etag` (default `true`), `encodings` (default `["zstd", "br", "gzip"]`), `threshold` (default `1024`), `exclude` (path prefixes starting with `/`), and `static` (default `false`, opt-in Node static precompression). In `auto`, Node compresses in the server while Cloudflare, Vercel, Netlify, and Deno compress at the edge and keep weak ETag / `304` handling. See [Compress configuration](/docs/compress/configure). |
| Connections | `ConnectionsOptions` | `connections` config key in `vitehub()` | `false` disables Connections in `vitehub()`. Omission turns it on when `server/connections/` exists; `true` discovers `server/connections/<path>.ts`. Requires `database`. `database` defaults to `default`. `encryptionKey` defaults to the optional secret `VITEHUB_CONNECTIONS_KEY` and cannot use `env.provider()` or a default. |
| Console | `boolean \| ConsoleOptions` | `console` config key in `vitehub()` | Omission or `false` registers no [Console](/docs/console) endpoint or plugin in a production build. With no option, the [development server](/docs/console/development) serves the local Console at `/_vitehub/console/` and the Operations endpoint on this machine only. `false` disables both. `true` or an options object requires [signed calls](/docs/console/signed-requests) to `POST /_vitehub/rpc/<operation>` in production and on a dev server with a `VITEHUB_CONSOLE_KEY_<NAME>` variable. `auth: false` takes calls without a signature, for development only (a production build fails). `authorize` is a server file that every Console call runs. It can return `{ sections }` to allow only some sections. `invoke` defaults to `true` in development and `false` in production builds. The Agent Console reads the shared invocation journal of discovered Agent Definitions. Without one, it reads the [default Agent journal](/docs/agents/invocation-storage#use-the-default-journal), which ViteHub installs with the Console on or off. |
| Daemon | `boolean` | `daemon` config key in `vitehub()` | `false` disables Daemon. Omission turns it on when `server/daemons/` or a `*.daemon.ts` file exists. `true` turns it on without a file. The `node` host runs Daemons in the server, and the `cloudflare` host runs each Daemon in a Durable Object. The `vercel` host runs them in Vercel Daemon containers on production deployments, with a Database and the files of `vitehub prepare`. Netlify and Deno builds fail with `DAEMON_HOST_UNSUPPORTED`. `vite dev` runs Daemons on every host. With a Default Database, servers share one Lease for each Daemon. See [Daemon hosts](/docs/daemon/hosts). |
| Database | `DatabaseOptions` | `database` config key in `vitehub()` | `false` keeps Database off in `vitehub()`. When the option is unset, a Definition in `server/databases/` turns it on. In Vite, this directory is relative to the Vite root. `true` enables inferred defaults, and an options object enables and configures Database. `projectRoot` sets the Database discovery, generated-artifact, and provisioning root; relative paths resolve from the Vite root in Vite and the Nuxt `rootDir` in Nuxt. Integration options are `cli.generate` and `cli.migrate`, each of which you can set to `false`. `connection` supplies a hosted libSQL default for Vercel and other hosted output. Cloudflare D1 runtime fields are `driver: "cloudflare"`, `binding`, `databaseId`, `previewDatabaseId`, `databaseName`, `migrationsTable`, and `local.filename`. Database Definitions own tables and may override integration connection values. |
| Deploy | `DeployOptions` | `deploy` config key in `vitehub()` | Used by `vitehub deploy` only. `check` is a path or a list of paths, such as `["/", "/api/products"]`, that must answer with a `2xx` status on the deployed URL after each deploy; with `health`, the health route is checked first. A failed check exits with `SETUP_DEPLOY_CHECK_FAILED` and the rollback command of the host. `indexNow: true` sends the URLs of `<publicUrl>/sitemap.xml` to IndexNow after a production deploy that passed its checks, and serves the key at `/<key>.txt`; it needs a string `publicUrl` (`VITE_HUB_DEPLOY_INDEX_NOW_PUBLIC_URL_MISSING`). A check that is not a path fails the build with `VITE_HUB_DEPLOY_CHECK_INVALID`. See [Check the deployed app](/docs/cli/project#check-the-deployed-app). |
| Docker | `boolean` | `docker` config key in `vitehub()` | On by default for the `node` host; other hosts ignore it. A production build writes `.output/Dockerfile`. The image runs as `node` in `/app`, mounts volumes for `/app/.vitehub` and a separate `dataDir`, stops on `SIGTERM`, and probes the `health` route over HTTP when enabled. With native packages, build the app in the same Linux Node image that runs it. `false` writes no Dockerfile. See [Run the server with Docker](/docs/hosts/node-self-hosted#run-the-server-with-docker). |
| Email | `EmailOptions` | `email` config key in `vitehub()` | `driver` is `resend`, `posthog`, `smtp` (Node hosts, needs `nodemailer`), `cloudflare`, `log`, or the path of a [driver module](/docs/email/configure#configure-another-provider) that starts with `./` or `../` and default-exports a function that returns an `EmailDriver`; `options` accepts serializable literals and runtime Env declarations. Omission or `false` disables Email in `vitehub()`. The root package also accepts `email: true`: Cloudflare Email on Cloudflare, and on other hosts the `log` driver in `vite dev` and a production build that fails with `VITE_HUB_R0089` until you set `driver`. Markdown and Vue templates under `server/emails/**/*.{md,vue}` are discovered recursively and exposed through typed `#vitehub/emails/<name>` renderer imports. Vue templates need `vue` and `@vitejs/plugin-vue`. |
| Env | `EnvOptions` | `env` config key in `vitehub()` | On by default in `vitehub()`; `false` turns it off. `public`, `define`, and `server` declare Public Env, build define values, and Server Env. `diagnostics`: `off`, `summary`, `trace`; default `summary`. `prefix` changes inferred environment variable names. `projectRoot` changes generated file placement. `providers` maps read-only runtime provider names to application modules. |
| Health | `boolean \| HealthOptions` | `health` config key in `vitehub()` | Omission or `false` adds no route. `true` adds `/_vitehub/health` on every host; `route` moves it, for example `{ route: '/api/health' }`. It answers `{ ok, version, commit, vitehub }` with `cache-control: no-store`. `version` is the `version` of the app's `package.json`, left out when it has none. `commit` is the commit of the build, from `VITEHUB_BUILD_COMMIT`, `VERCEL_GIT_COMMIT_SHA`, `WORKERS_CI_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`, `COMMIT_REF`, `GITHUB_SHA`, `CI_COMMIT_SHA`, or `RENDER_GIT_COMMIT`, else from Git, else `null`. `vitehub` is the installed `vite-hub` version. With `database`, `kv`, or `blob`, `checks` has `true` or `false` for each Database (`SELECT 1`), each KV store (one read), and each Blob store (opens the root directory on `fs`, lists up to one object on `s3` with `s3:ListBucket`, and checks object metadata on other drivers), and the route answers `503` when one fails or takes more than 2 seconds. The response never holds error text; the error goes to the server log. `checks` picks the primitives to check, for example `{ checks: ['database'] }`; `[]` checks none. A primitive in `checks` that the app does not turn on fails the build with `VITE_HUB_HEALTH_CHECK_DISABLED`. |
| Attribution | `boolean` | `poweredBy` config key in `vitehub()` | Production builds add `Built-With: ViteHub` to responses and static files by default. Set `false` to omit the name. See [Choose whether to name ViteHub](/docs/hosts/production#choose-whether-to-name-vitehub). |
| UI | `boolean` | `ui` config key in `vitehub()` | Nuxt only. Default: `true`. In a Nuxt app that installed `@vite-hub/ui` and `@vite-hub/kit`, `vite-hub/nuxt` adds the ViteHub UI plugin and the kit and core styles to every page. `false` adds none of them: import `@vite-hub/kit/styles/tokens.css`, the kit family, and `@vite-hub/ui/styles/core.css` where the parts render. See [Nuxt UI apps](/docs/ui/installation#nuxt-ui-apps). |
| Same-origin writes | `boolean \| SameOriginWritesOptions` | `sameOriginWrites` config key in `vitehub()` | Omission or `false` checks nothing. `true` answers `403` with `{ error: { code: "VITEHUB_CROSS_ORIGIN_WRITE" } }` to a request that is not `GET`, `HEAD`, or `OPTIONS`, has a `Cookie` header, and has `Sec-Fetch-Site: same-site` or `cross-site`, or an `Origin` other than the app's origin, before any middleware or route runs. The app's origin honours `X-Forwarded-Proto` and `X-Forwarded-Host`. Requests without cookies pass. `exclude` lists path prefixes that take writes from other sites, for example `{ exclude: ['/api/forms/contact'] }`. See [Run behind a reverse proxy](/docs/hosts/node-self-hosted#run-behind-a-reverse-proxy). |
| Security | `SecurityOptions` | `security` config key in `vitehub()` | Omission sends `Strict-Transport-Security: max-age=31536000`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin` in built output, on each response that does not set the header itself. An object changes a value, adds a header such as `X-Frame-Options` or `Permissions-Policy`, or removes one with `false`; `headers: false` turns off the security headers only. Static files get the same headers through `_headers` on Cloudflare and Netlify and a static-file route on Vercel. `maxBodySize` takes bytes or a size such as `'1mb'` and answers `413` with `data.code: "VITE_HUB_REQUEST_BODY_TOO_LARGE"` to a larger body, on every route. No Content Security Policy. See [Add security headers and a body limit](/docs/hosts/production#add-security-headers-and-a-body-limit). |
| Trust proxy | `boolean` | `trustProxy` config key in `vitehub()` | Default: `false`. `true` upgrades the request URL from `http:` to `https:` when the first `X-Forwarded-Proto` value is `https`. On the Node host only, it also sets the client address to the last `X-Forwarded-For` value. Both changes happen before middleware or routes run. It never reads `X-Forwarded-Host`. Turn it on only behind a proxy you run that sets the trusted headers. `VITEHUB_TRUST_PROXY=1` on the server turns it on without a rebuild. |
| KV | `KVOptions` | `kv` config key in `vitehub()` | Accepts `false`, one store config, or `{ stores }` with `stores.default`. Driver literals are `fs-lite`, `cloudflare`, `deno-kv`, `upstash`, `redis`, and `database`. Defaults: Deno hosting selects `deno-kv`; Upstash env selects `upstash`; Vercel hosting selects `upstash`; Cloudflare hosting selects `cloudflare` binding `KV`; otherwise `database` on Node with a Postgres Default Database, else `fs-lite` at `.vitehub/data/kv`. `redis` is never inferred: set `driver: "redis"`. A build that has `REDIS_URL` and no `driver` reports the hint `KV_REDIS_URL_UNUSED` with that fix. |
| Logs | `boolean \| LogsOptions` | `logs` config key in `vitehub()` | Omission or `false` adds no log source. `true` keeps a bounded Evlog buffer in `vite dev` that the Console and `vitehub logs` read, and registers Evlog; a production build fails on it. `{ source }` reads an existing backend through a `LogSource` module, in development and production, and starts no logger without `observability`. See [Logs](/docs/logs). |
| Observability | `boolean \| ObservabilityOptions` | `observability` config key in `vitehub()` | Omission or `false` registers nothing. `true` registers the Evlog Nitro module for request logs. `evlog` passes Evlog options, such as `sampling` and `redact`. `browserErrors: true` sends uncaught browser errors, and the errors and warnings that the page sends with `reportBrowserError()` from `vite-hub/logs/client`, to `POST /_vitehub/browser-errors`, which logs each one on the request's Evlog event. `otlp: { ingest }` mounts `POST /_vitehub/otlp/v1/traces` for OTLP/JSON traces from other tools and needs `agent` and `console`; it takes `true` or `{ path, token, authorize, content, maxBytes, maxSpans }`. `service` installs `useObservability()` for Agent telemetry, and enables `posthog` export and `papercuts`. See [Observability](/docs/agents/observability) and [Logs](/docs/logs). |
| Redirects | `RedirectsOptions` | `redirects` config key in `vitehub()` | Omission adds nothing. `host` redirects every other host to it, `https: true` redirects `http:` to `https:`, and `trailingSlash: "add" \| "remove"` changes page paths (`GET` and `HEAD`, not under `/api/` or `/_`, no file extension). One redirect fixes all three, with `301` for `GET` and `HEAD` and `308` for other methods. `vite dev`, local names, IP addresses, and preview hosts (`*.workers.dev`, `*.pages.dev`, `*.vercel.app`, `*.netlify.app`, `*.deno.dev`, `*.deno.net`, and `previewHosts`) keep their host and scheme. The client origin honours `X-Forwarded-Proto` and `X-Forwarded-Host`. On Cloudflare it sets `assets.run_worker_first` and, with `trailingSlash`, `assets.html_handling`. See [Redirect to one canonical address](/docs/hosts/redirects). |
| Web Push | `boolean` | `webPush` config key in `vitehub()` | Omission or `false` disables Web Push. `true` keeps subscriptions and keys in the default Database and turns Database on. With Auth on, it also adds the routes and the service worker of the [browser client](/docs/web-push/client). |
| Queue | `boolean \| QueueOptions` | `queue` config key in `vitehub()` | `false` disables Queue. Omission turns it on when `server/queues/` exists. `true` uses the host's driver: `cloudflare` selects `cloudflare` and prefixes queue names with the deployment name, `vercel` selects `vercel`, `netlify` selects `netlify`, and `node` selects `postgres` when the app has a Postgres Default Database, else `local`. `postgres` and `local` run jobs in the server process. `postgres` shares jobs across instances. `local` works on one instance only. The `deno` host has no Queue driver, so `queue` fails configuration there. An options object sets driver options such as Cloudflare `binding`, Vercel `region`, local `base`, and shared `cache`; `driver` replaces the host's driver. Queue concurrency and retry behaviour belong to Queue Definition or enqueue options. |
| Rate Limit | `RateLimitOptions` | `rateLimit` config key in `vitehub()` | `driver`: `auto` (default), `durable-object`, `cloudflare-binding`, `kv`, or `memory`. `auto` picks `memory` in `vite dev`, `durable-object` on Cloudflare, `kv` on Vercel, and `kv` on Node when the default KV store uses Postgres, Redis, or Upstash, else `memory`. Netlify and Deno have no default driver, so `auto` fails. `cloudflare-binding` uses the best-effort Workers Rate Limiting binding on `10s` and `1m` windows and the Durable Object otherwise. Explicit `driver: 'kv'` works on every host with a shared KV store, replacing the Durable Object on Cloudflare. On Cloudflare, `vitehub()` uses the deployment name and ignores `namespace`. `projectRoot` and `scanDirs` customize source scanning. Handler-local `requireRateLimit()` calls own static limits, windows, enforcement, and failure behavior. See [Rate Limit hosts](/docs/rate-limit/hosts). |
| Realtime | `RealtimeOptions` | `realtime` config key in `vitehub()` | `false` disables Realtime. Omission turns it on when `server/realtime/` exists. `driver`: `auto` (default), `cloudflare`, `memory`, `postgres`, or `redis`. Auto uses a Durable Object when Realtime resolves a Cloudflare Nitro preset or hosting environment. With only `vitehub({ host: 'cloudflare' })` during Vite development, set `driver: 'cloudflare'` explicitly. Other development hosts use process memory. On Node and Vercel, `auto` picks Redis first, then Postgres. Without a bus, Node uses `memory` and Vercel reports an error. Vercel rejects `memory` in production. Netlify and Deno do not support Realtime. See [Realtime configuration](/docs/realtime/configure) for connection options. |
| Sandbox Task | `boolean \| SandboxTaskOptions` | `sandbox.tasks` config key in `vitehub()` | `true` uses Cloudflare Sandbox on `cloudflare`, Vercel Sandbox on `vercel`, and Docker containers on `node`. The `netlify` and `deno` hosts have no default driver, so `sandbox: { tasks: true }` fails configuration. An object sets the driver options, such as `{ driver: 'cloudflare', migrationTag: 'v2' }`. `{ driver: 'vercel' }` also works on the `node` and `netlify` hosts. Cloudflare defaults are binding `SANDBOX`, class name `Sandbox`, and migration tag `v1`. Per-run sandbox identity belongs to Sandbox Run invocation options. |
| Schedule | `ScheduleOptions` | `schedule` config key in `vitehub()` | `false` disables Schedule. Omission turns it on when `server/schedules/` exists. `providerOutput`: `auto`, `standalone`, `nitro`, or `false`; default `auto`. Generated output targets only the build's host. `projectRoot` changes where generated schedule output is written. There is no public `schedule.provider` option. |
| SEO | `SeoOptions` | `seo` config key in `vitehub()` | Omission adds nothing. `{ sitemap: true }` serves `/sitemap.xml` with the Nuxt pages without a dynamic part, the static prerender routes, the published Content pages with a URL, and the entries of `server/sitemap.ts`, and `/robots.txt` that names it unless the app has `public/robots.txt` or a `robots.txt` server route. `{ sitemap: { exclude } }` leaves path prefixes out, and `pages: false` lists no Nuxt pages or prerender routes. URLs start with `publicUrl`, else the request origin; prerendering the files needs `publicUrl` (`SEO_PUBLIC_URL_MISSING`). `robots: { disallow }` adds `Disallow` lines and serves `/robots.txt` alone too; `robots: false` serves none. Content then adds neither route. See [Sitemap and robots.txt](/docs/hosts/sitemap). |
| systemd | `boolean \| SystemdOptions` | `systemd` config key in `vitehub()` | On by default for the `node` host; other hosts ignore it. A production build writes `.output/<name>.service`. `name` defaults to the deployment name. `workingDirectory` defaults to the project root of the build. `environmentFile` defaults to `.env` in that directory, read only when it exists; `false` reads no file. `user`, `group`, and `environment` add `User=`, `Group=`, and `Environment=`. `TimeoutStopSec` is the `agent.shutdown.drainMs` budget, or `environment.VITEHUB_SHUTDOWN_DRAIN_MS`, plus 30 seconds. `false` writes no unit. See [Run the server with systemd](/docs/hosts/node-self-hosted#run-the-server-with-systemd). |
| Webhooks | `{ retention?: WebhooksRetention }` | `webhooks` config key in `vitehub()` | Webhooks turns on when `server/webhooks/` contains a Webhook Definition or a plugin uses member endpoints; this key only tunes it. `retention` sets how long finished deliveries stay: `sent` (also cancelled and inbox deliveries) defaults to `'7 days'`, `dead` to `'30 days'`, and `false` keeps that kind. Each Queue wake and each member send deletes up to 100 old deliveries. Pending and sending deliveries always stay. A value that is not valid fails the build with `WEBHOOKS_RETENTION_INVALID`. See [Retention](/docs/webhooks/configure#retention). |
| Workflow | `WorkflowOptions` | `workflow` config key in `vitehub()` | `false` disables Workflow in `vitehub()`. Omission turns it on when `server/workflows/` exists; `true` enables inferred defaults, and an options object enables and configures it. `driver`: `cloudflare`, `openworkflow`, or `vercel`. Cloudflare hosting selects `cloudflare`; Node or Docker hosting, also `vite dev` with the `node` host, selects `openworkflow`; Vercel selects `vercel`. Deno builds require a driver or OpenWorkflow storage; development and Agent-only Workflows can run inline. Netlify does not infer a driver. Shared fields are `binding` and `name`. OpenWorkflow fields are `postgres`, `sqlite`, and `worker`. Each Nitro server starts the OpenWorkflow worker; `worker: false` turns it off, and `worker.concurrency` sets how many runs it executes at the same time. Without `postgres.url` or `sqlite.path`, OpenWorkflow uses `OPENWORKFLOW_POSTGRES_URL`, then the app's Postgres Default Database, else a SQLite file. `vite dev` uses the SQLite file unless `remote: true`. Only discovered Workflow files run on OpenWorkflow; other Workflows run inline. Select storage with `postgres.url` or `sqlite.path`; `workflow.database` is unsupported. |
| Workspace | `WorkspaceOptions` | `workspace` config key in `vitehub()` | `false` disables Workspace in `vitehub()`. Omission turns it on when `server/workspaces/` exists; `true` enables inferred defaults, and an options object enables and configures it. `root` defaults to `.vitehub/workspaces`. `projectRoot` changes source root resolution. `assets` controls build-time asset generation. `store` driver literals are `local`, `memory`, `cloudflare`, `vercel`, and `github`. Explicit `cloudflare` selection generates its Cloudflare binding. Defaults: local development uses `local`; Cloudflare hosting uses `memory`; `BLOB_STORE_ID` or `BLOB_READ_WRITE_TOKEN` selects `vercel`; Vercel hosting without Blob env uses `memory`; otherwise `local`. |

::agent-only
Use the ViteHub `cache` integration when Nitro cache storage should use a host-appropriate driver. Cache is for replaceable values. It is not the source of truth for durable application data.

Read the [configuration reference](/docs/reference/config-options#vite-integration-options) and the [host guide](/docs/hosts). The integration selects Cloudflare KV, Vercel runtime cache, Deno KV, or local filesystem storage from the host and options.

Keep cache keys, expiry, and invalidation in application code. To clear related entries together, use `tags` and `invalidateTag()` from `vite-hub/cache`. To return the stored value when a cached third-party call fails, use `staleIfError` on `defineCachedFunction()` from `vite-hub/cache`. See [Cache server results](/docs/guides/cache-server-results). Inspect and clear entries with `vitehub cache list`, `get`, and `delete`. A `nitro.kv` (`nitro.storage` in Nuxt) cache mount takes precedence over the ViteHub cache option. Netlify requires an explicit supported arrangement.

Prove a miss, a hit, expiry or invalidation, and the selected host output. Never use cache as the only copy of data that must survive eviction.
::

## Option placement

| Option kind | Belongs in | Example |
| --- | --- | --- |
| Integration Options | `vitehub()` or package integration call | Provider choice, generated output mode, project root. |
| Definition Options | The Definition file (`define*()`) | Queue concurrency, Database tables, Workspace Sources and rules. |
| Invocation Options | Runtime Helper call | Sandbox Identity, Agent input options, schedule creation input. |
| Runtime Env | Server Env | Provider tokens, app secrets, request-time runtime values. |

This page summarizes provider driver fields; read the exported package types for full provider setup. Keep provider choices in Integration Options unless a package documents an invocation-time option.

## Agent eval options

Set Agent Eval Runner defaults in the Agent options.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    agent: {
      eval: {
        cache: true,
        maxConcurrency: 2,
        scoreThreshold: 85,
        testTimeout: 60_000,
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
      agent: {
        eval: {
          cache: true,
          maxConcurrency: 2,
          scoreThreshold: 85,
          testTimeout: 60_000,
        },
      },
    }),
  ],
})
```
:::
::

## Env options

Env keeps Public Env, compile-time define values, and Server Env apart. Put secrets in `env.server`, never in `env.public` or `env.define`.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    env: {
      diagnostics: 'summary',
      providers: { credentials: './server/env/credentials.ts' },
      public: {
        appName: env({ default: 'Acme' }),
      },
      server: {
        apiToken: env({ secret: true, source: env.source('API_TOKEN') }),
        githubToken: env({ secret: true, source: env.provider('credentials', 'github/token') }),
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
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      diagnostics: 'summary',
      providers: { credentials: './server/env/credentials.ts' },
      public: {
        appName: env({ default: 'Acme' }),
      },
      server: {
        apiToken: env({ secret: true, source: env.source('API_TOKEN') }),
        githubToken: env({ secret: true, source: env.provider('credentials', 'github/token') }),
      },
    },
  })],
})
```
:::
::

See [Hosts](/docs/hosts), [Runtime and host support](/docs/hosts/support-matrix), [Provisioning](/docs/development/provisioning), and [Provider output](/docs/reference/provider-output).
