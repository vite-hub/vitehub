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

For a standalone navigation rail, install `@vite-hub/ui` and import `PrimitiveRail` from `vite-hub/ui/primitive-rail`. Import `vite-hub/ui/styles/primitive-rail.css` if you do not already load `vite-hub/ui/styles/core.css`.

You need Node.js 24.15 or newer, Vite 8 or newer, and an ESM package with `"type": "module"` or a `vite.config.mts` file. Read [Feature packages](https://vitehub.dev/docs/reference/packages) for missing-package failures, peer version checks (`VITE_HUB_PEER_VERSION_UNSUPPORTED`), and provider SDKs.

## Configure ViteHub

```ts
// vite.config.ts
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({ host: "node" })],
});
```

For Nuxt, use the `vite-hub/nuxt` module shown in [Installation](https://vitehub.dev/docs/getting-started/installation). Read [First Server Primitive](https://vitehub.dev/docs/getting-started/first-server-primitive) or [First Agent](https://vitehub.dev/docs/getting-started/first-agent) for a complete first result without provider credentials.

## User reference

- [Installation](https://vitehub.dev/docs/getting-started/installation) and [Feature packages](https://vitehub.dev/docs/reference/packages)
- [Vite setup and TypeScript (`vite-hub/tsconfig`)](https://vitehub.dev/docs/frameworks/vite#types) and [Nuxt server auto-imports](https://vitehub.dev/docs/frameworks/nuxt-server-auto-imports)
- [Configuration options](https://vitehub.dev/docs/reference/config-options), [Config file (`vitehub.config.ts`)](https://vitehub.dev/docs/reference/config-file), and [Doctor rules](https://vitehub.dev/docs/reference/doctor-rules)
- [Hosts and detection (`detectHost()`)](https://vitehub.dev/docs/hosts#choose-a-host), [Runtime and host support](https://vitehub.dev/docs/hosts/support-matrix), [Cloudflare](https://vitehub.dev/docs/hosts/cloudflare), [Deno](https://vitehub.dev/docs/hosts/deno), [AWS Lambda](https://vitehub.dev/docs/hosts#aws-lambda), and [Node and self-hosted](https://vitehub.dev/docs/hosts/node-self-hosted)
- [Persistent Node storage (`dataDir`)](https://vitehub.dev/docs/development/integrations-and-output#persistent-node-storage) and [Public URL (`publicUrl`, `resolvePublicUrl()`)](https://vitehub.dev/docs/development/integrations-and-output#public-url)
- [Production headers, body limits, and reload handling](https://vitehub.dev/docs/hosts/production), [Redirects](https://vitehub.dev/docs/hosts/redirects), [Sitemap and robots.txt](https://vitehub.dev/docs/hosts/sitemap), [Health route](https://vitehub.dev/docs/hosts/node-self-hosted#check-health), [Reverse proxy and same-origin writes](https://vitehub.dev/docs/hosts/node-self-hosted#run-behind-a-reverse-proxy), and [Deploy checks and IndexNow](https://vitehub.dev/docs/cli/project#check-the-deployed-app)
- [Public import paths (`vite-hub/*`, `vite-hub/server`)](https://vitehub.dev/docs/reference/import-paths), [Runtime Context (`getRuntimeContext()`)](https://vitehub.dev/docs/reference/context), and [Generated files](https://vitehub.dev/docs/development/generated-files)
- [Run app tasks (`server/tasks/`)](https://vitehub.dev/docs/cli/primitives#run-app-tasks)
- [Agent invocation storage and default journal](https://vitehub.dev/docs/agents/invocation-storage#use-the-default-journal) and [Input commands (`/debug`)](https://vitehub.dev/docs/agents/capabilities/input-commands#link-the-previous-invocation-with-debug)
- [Console](https://vitehub.dev/docs/console), [Console apps](https://vitehub.dev/docs/console/console-apps), [Agents, Skills, Usage, and images](https://vitehub.dev/docs/console/agents), [Development server](https://vitehub.dev/docs/console/development), [Access control](https://vitehub.dev/docs/console/access), [Signed requests](https://vitehub.dev/docs/console/signed-requests), [Site access and previews](https://vitehub.dev/docs/console/site-access), [Sections and `project.get`](https://vitehub.dev/docs/console/sections#read-the-project), [MCP client](https://vitehub.dev/docs/console/mcp-client), and [ViteHub MCP](https://vitehub.dev/docs/console/mcp)
- [Logs](https://vitehub.dev/docs/logs), [Logs configuration and browser errors](https://vitehub.dev/docs/logs/configure), and [Logs contract](src/logs/README.md)
- [Serve Agent Skills (`vite-hub/skills`)](https://vitehub.dev/docs/console/skills) and [MCP server (`vitehub({ mcp: true })`)](https://vitehub.dev/docs/mcp)

## Contributor contracts and host invariants

- **Pure feature facades:** The root export contains only framework configuration APIs. Each `vite-hub/<feature>` subpath is `export * from "@vite-hub/<feature>"` and nothing else, enforced by `test/pure-facades.test.ts`.
- **Server routes and migration:** If an app already imports from `h3`, check its APIs against Nitro 3's H3 API before moving to `vite-hub/server`. `vite-hub/doctor` warns on `h3` and `nitro/h3` imports via `vitehub/prefer-vite-hub-imports`.
- **TypeScript and Nuxt:** `vite-hub/tsconfig` requires TypeScript 5.5 or newer. In Nuxt, `nuxt prepare` registers request types in the server project even with `database: false`; use the Node project for scripts that run outside Nitro.
- **Nuxt Rate Limit scan:** In Nuxt, `rateLimit: true` scans the active Nitro server directories, including `nitro.scanDirs`. Add other folders with `rateLimit.scanDirs`; an explicit `rateLimit.projectRoot` replaces Nuxt discovery.
- **Host capability and peer checks:** When a host cannot provide an imported capability, the build fails with `INTERNAL_R0002`. The fix names the hosts that provide it and the option to turn off or the import to remove, plus a driver option when one exists, such as `blob: { driver: "s3", bucket: "my-bucket" }` on Deno. Incompatible ViteHub packages fail the build; most other out-of-range peers only warn.
- **Database plugin conflict:** Adding `hubDatabase()` manually to `plugins` fails with `VITE_HUB_DATABASE_PLUGIN_CONFLICT`.
- **Deno staging and `createRequire`:** The Deno host emits `.output/deno.json`, stages external packages and Linux glibc runtime binaries (such as libSQL's native module) under `.output/node_modules`, and writes `.output/deploy.mjs` (invoked by `node ./deploy.mjs` in `.output/nitro.json`; uses `DENO_DEPLOY_ORG`, the deployment identity, and optional `DENO_DEPLOY_APP`). Literal package calls through `createRequire` are staged when they survive tree shaking and their resolution base is an absolute path, a file URL, `import.meta.url`, or a static `new URL(..., import.meta.url)`. For a runtime-computed base, import the package or mark it external. Docker is not a host.
- **Unhandled error logging:** Nitro output includes `.vitehub/nitro/error-log.mjs`, which logs each unhandled request error as `[vitehub] Unhandled error in <method> <path>` as text: the code, why, fix, and docs of the thrown error, its status, stack frames, and cause chain, while keeping the response sanitized (without it, Cloudflare Workers log only `{"status":500,"unhandled":true,"message":"HTTPError"}`). `vitehub({ observability })` replaces it with evlog.
- **Agent invocation journal invariants:** `console.databaseUrl`, `console.retention`, `console.observations`, and `VITEHUB_CONSOLE_DATABASE_URL` are removed and fail with a message naming the new option; ViteHub does not move records from `.vitehub/data/console.sqlite`. With `getAgentInvocationsDatabase()`, D1 inserts require non-null `search` and `summary`, libSQL reads allow null while legacy rows await backfill, and D1 `db.transaction()` rejects before the callback runs. D1 over HTTP is rejected by a read-only probe before schema creation or writes because its raw query results do not contain column names.
- **Console lazy loading and base paths:** At startup, the app registers a loader for Agent operations without loading the Console runtime; the runtime loads on the first Console request or when another feature first needs it. Console operations ignore unknown caller fields so a newer Console can still call an older app. `console.url` must be an `https://` origin without a path, or `http://localhost`. All Console paths use the explicit ViteHub application base (from Nuxt `app.baseURL`), otherwise a root-relative Vite `base`; absolute and protocol-relative Vite bases (`https://cdn.example/portal/`, `//cdn.example/portal/`) and relative bases (`""`, `"./"`) stay at the root without an explicit application base, and when Nitro `baseURL` matches it, Nitro adds it once.
- **Console RPC and `hostedConsoleUrl()`:** Each Console operation is one stateless `POST /_vitehub/rpc/<operation>` request with JSON input and one whocalls Result (`{ "ok": true, "output": … }` or `{ "ok": false, "failure": { "code", "why", "fix" } }`), so hosts such as Cloudflare Workers can route consecutive calls to different instances. `hostedConsoleUrl(projectUrl, path)` builds a link such as `https://console.vitehub.dev/open?project=<app URL>&path=/kv`, opening the active team if it has access, switching to the single matching team otherwise, or opening Home when zero or multiple teams match.
- **Console invocations, Usage, and Schedules:** Invocation requests reject tool and approval parts in `messages`. Usage history keeps completed, failed, and cancelled Invocations even without token or cost evidence. `console.invoke` also enables **Run now** on the Schedules page for Schedules that do not set `manual: false`.
- **Logs Stream and Cloudflare observability:** `logs: true` reuses an Evlog Nitro module that another integration installed; configure Evlog's options there. Console Follow polls every two seconds without guaranteed delivery of every event and displays local retention limits and dropped or evicted counts. Cloudflare's default `observability: { enabled: true }` enables native collection only; it does not create an exporter, configure a destination, or connect history to the Console.
