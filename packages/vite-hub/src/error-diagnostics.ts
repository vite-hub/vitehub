import { withFix } from "@vite-hub/internal/diagnostics"
import { defineDiagnostics } from "nostics"
import { consoleBootErrorDefinitions, consoleClientErrorDefinitions } from "./console-client-diagnostics.ts"

/** The values that a top-level `vitehub()` option accepts, for `VITE_HUB_INVALID_OPTION`. */
export type ViteHubOptionValueForm = "boolean" | "feature" | "object" | "off-or-object" | "string" | "string-or-function"

const queueDriverDelivery: Record<string, string> = {
  cloudflare: "Cloudflare Queues deliver jobs only to the consumers of a Cloudflare Worker.",
  netlify: "Netlify Async Workloads deliver jobs only to the functions of a Netlify deployment.",
  vercel: "Vercel Queues deliver jobs only to the functions of a Vercel deployment.",
}

export const viteHubErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/development/diagnostics",
  codes: {
    ...consoleBootErrorDefinitions,
    ...consoleClientErrorDefinitions,
    CACHE_DRIVER_WRONG_HOST: {
      why: ({ driver, host, required }: { driver: string, host: string, required: string }) => `\`cache.driver: "${driver}"\` needs the ${required} host, but the host is ${host}.`,
      fix: "Use the `cache.driver` of your host, or set `cache: { driver: \"kv\" }` with `kv` enabled, which works on every host.",
    },
    CACHE_INVALID_INPUT: withFix("Pass a cache key or a non-empty prefix, and a list limit from 1 to 100. Prefix deletion cannot clear the whole cache."),
    CACHE_KV_DISABLED: {
      why: "`cache.driver: \"kv\"` keeps the Nitro cache in KV, but `kv` is not enabled.",
      fix: "Set `kv: true` in `vitehub()`, or choose another `cache.driver`.",
    },
    CACHE_NAMESPACE_ID_CONFLICT: {
      why: ({ binding, existing, requested }: { binding: string, existing: string, requested: string }) => `The Cloudflare cache binding "${binding}" already uses the KV namespace "${existing}", but \`cache.namespaceId\` asks for "${requested}".`,
      fix: "Make `cache.namespaceId` the same as the `id` of this binding in the `kv_namespaces` of the Wrangler config, or remove one of them.",
    },
    CACHE_NAMESPACE_ID_MISSING: {
      why: ({ binding }: { binding: string }) => `The Cloudflare cache binding "${binding}" has no KV namespace ID.`,
      fix: "Set `cache.namespaceId` in `vitehub()` to the ID of a Cloudflare KV namespace, or add this binding with its `id` to `kv_namespaces` in the Wrangler config.",
    },
    CACHE_STORAGE_FAILED: withFix("Check that the cache driver supports the requested storage operation. Vercel Runtime Cache cannot list keys."),
    DATABASE_TABLE_MISSING: {
      why: ({ database, table }: { database: string, nativeD1: boolean, table: string }) => `The Database Definition "${database}" declares the table "${table}", but the database has no such table. No migration has created it yet.`,
      fix: ({ nativeD1 }: { nativeD1: boolean }) => nativeD1
        ? "Run `vitehub database generate` if the migration does not exist. Use the Worker's Wrangler config to run `wrangler d1 migrations apply <binding> --local` for a local D1 database or `wrangler d1 migrations apply <binding> --remote` for a remote D1 database. Then open the table again."
        : "Run `vitehub database generate` to write a migration for the Definition, and `vitehub database migrate` to apply it. Then open the table again.",
    },
    LOGS_CURSOR_EXPIRED: {
      why: "The log cursor has expired. Refresh to read the retained events.",
      fix: "Read the logs again from the first page without a cursor. The log source no longer keeps the events that the cursor pointed to.",
    },
    SEO_PUBLIC_URL_MISSING: {
      why: ({ route }: { route: string }) => `The build prerenders \`${route}\`, which holds full URLs, but \`publicUrl\` is not set to one origin. A prerendered file has no request to take the origin from.`,
      fix: "Set `publicUrl` in `vitehub()` to the origin of the deployed app, such as `publicUrl: \"https://example.com\"`, or remove the route from `nitro.prerender.routes` so each request gives the origin.",
    },
    SEO_SITEMAP_ENTRY_INVALID: {
      why: ({ entry }: { entry: string }) => `\`server/sitemap.ts\` returned an entry that is not a page: ${entry}.`,
      fix: "Return objects such as `{ loc: \"/blog/hello\", lastmod: \"2026-11-16\" }` from `defineSitemap()`. `loc` is a path that starts with `/` or an `http(s)` URL, and `lastmod` is a date or a date string.",
    },
    SEO_SITEMAP_ROUTE_EXISTS: {
      why: "`seo.sitemap` serves `/sitemap.xml`, but the app has its own server route for `/sitemap.xml`.",
      fix: "Delete the server route and return its pages from `defineSitemap()` in `server/sitemap.ts`, or remove `seo.sitemap` to keep your route.",
    },
    SEO_SITEMAP_TOO_LARGE: {
      why: ({ count, limit }: { count: number, limit: number }) => `The sitemap has ${count} URLs, but one sitemap file holds at most ${limit}.`,
      fix: "Leave pages out with `seo.sitemap.exclude`, or return fewer entries from `server/sitemap.ts`.",
    },
    TASK_FAILED: {
      why: ({ detail, name }: { detail: string, name: string }) => `Task "${name}" failed: ${detail}`,
      fix: "Read the server log for the stack of the error, and fix the `run()` method of the file in `server/tasks/` that the message names.",
    },
    TASK_NOT_FOUND: {
      why: ({ name }: { name: string }) => `Task "${name}" does not exist.`,
      fix: "Run `vitehub task list` to see the registered tasks, and pass one of those names.",
    },
    TASK_NOT_IMPLEMENTED: {
      why: ({ detail }: { detail: string }) => detail,
      fix: "Export a default `defineTask()` with a `run()` method from the task file.",
    },
    TASK_RUNTIME_UNAVAILABLE: {
      why: "Nitro tasks are not enabled in this runtime.",
      fix: "Add a file to `server/tasks/` and build again. In Nuxt, use Nuxt's own task support.",
    },
    VITE_HUB_AGENT_JOURNAL_IN_WORKER_MEMORY: {
      why: "The default Agent Invocation journal has no D1 binding or libSQL URL. It keeps records in Worker memory and loses its records when the isolate stops.",
      fix: "Configure a D1 binding on the `default` or only Database Definition, or set `agent.invocations.databaseUrl` to a remote libSQL URL.",
    },
    VITE_HUB_AGENT_TURN_QUEUE_OFF: {
      why: ({ agent }: { agent: string }) => `Queue is off, so the Vercel build has no Agent turn queue. A turn of the Agent "${agent}" runs in the function that accepted it, and it stops when that function stops.`,
      fix: "Set `queue: true` in `vitehub()`, and keep the Agent Invocations in a store that all instances share. An Agent with `runtime: false` always runs in the function that accepted it.",
    },
    VITE_HUB_ANALYTICS_STORE_OFF: {
      why: (p: { driver: string }) => `[vitehub] Analytics keeps its events in \`${p.driver}\`, but \`${p.driver}\` is false.`,
      fix: (p: { driver: string }) => `Remove \`${p.driver}: false\` from \`vitehub()\`, or choose another \`analytics.driver\`.`,
    },
    VITE_HUB_BROWSER_PROVIDER_FROM_ENV: {
      why: ({ host }: { host: string }) => `The ${host} host needs a remote Chromium. Without it, \`isBrowserAvailable()\` returns false and opening a Browser Session fails with BROWSER_CDP_URL_REQUIRED.`,
      fix: "Set `BROWSER_CDP_URL` to a remote Chromium endpoint where the server runs, or build with `host: \"cloudflare\"` to use Cloudflare Browser Run.",
    },
    VITE_HUB_CACHE_STALE_IF_ERROR_INVALID: {
      why: ({ value }: { value: string }) => `\`staleIfError\` is the number of seconds after \`maxAge\` during which a failed call returns the stored value, but it is ${value}.`,
      fix: "Pass a number of seconds that is 0 or more, such as `staleIfError: 86400` for one day. Remove `staleIfError` to return the error at once.",
    },
    VITE_HUB_CACHE_STALE_IF_ERROR_WITH_SERIALIZE: {
      why: "`staleIfError` returns the stored value, but with `serialize` the stored value is the serialized form, and ocache would serialize it again.",
      fix: "Remove `serialize`, or remove `staleIfError` and catch the error where you call the cached function.",
    },
    VITE_HUB_CACHE_TAG_INVALID: withFix("Pass non-empty strings to `tags` and `invalidateTag()`, for example `[\"posts\", \"post:1\"]`."),
    VITE_HUB_CLOUDFLARE_DURABLE_OBJECT_NOT_SQLITE: {
      why: ({ file, name, tag }: { file: string, name: string, tag: string }) => `The migration "${tag}" in ${file} lists \`${name}\` under \`new_classes\`. ViteHub keeps the data of this Durable Object in SQLite, so the object fails on its first request with key-value storage.`,
      fix: "Move the class from `new_classes` to `new_sqlite_classes` in that migration, or remove the migration to let ViteHub add its own. Cloudflare cannot change the storage of a class that it already created, so for a deployed Worker, delete the class in a new migration and create it again with `new_sqlite_classes`.",
    },
    VITE_HUB_CLOUDFLARE_EXPORT_CONFLICT: {
      why: ({ file, names }: { file: string, names: string }) => `${file} exports ${names}, but the Worker entry already has an export of that name. The default export of the entry is the app.`,
      fix: "Export each Durable Object, Workflow, or `WorkerEntrypoint` class from `server/cloudflare.ts` with a named export that no other export of the Worker uses, such as `export class Counter extends DurableObject {}`. Remove a default export.",
    },
    VITE_HUB_CLOUDFLARE_MIGRATIONS_LOCK_INVALID: {
      why: ({ file }: { file: string }) => `${file} is not a valid ViteHub lock file. The root, Cloudflare section, and environment sections must be objects. Each migration list must contain unique, non-empty tags.`,
      fix: "Restore the file from Git. If that is not possible, use the migration order of your last deployed Wrangler config to restore each list.",
    },
    VITE_HUB_CLOUDFLARE_MIGRATIONS_LOCK_OUTDATED: {
      why: ({ file }: { file: string }) => `${file} is missing one or more migration tags. CI cannot add tags to a lock file that must persist between deploys.`,
      fix: "If the Worker is already deployed and has no lock file, seed it from the last deployed Wrangler config. Run the Cloudflare build locally, then commit the updated lock file before deploying.",
    },
    VITE_HUB_CLOUDFLARE_RESOURCE_MISSING: {
      why: ({ file, resources }: { file: string, resources: string }) => `${file} lacks ${resources}. ViteHub generates these resources for this build, and the Worker fails when code first reads a missing one.`,
      fix: "Check the project Wrangler config and any Nitro hook or module that edits `cloudflare.wrangler` for a step that drops or renames the entry, and remove that step. Run `vitehub inspect resources` to list the resources and their names.",
    },
    VITE_HUB_CONFIG_FILE_INVALID: {
      why: ({ file, why }: { file: string, why: string }) => `ViteHub cannot use ${file} because ${why}`,
      fix: "Make the file export its options as the default export, such as `export default defineVitehubConfig({ kv: true })` with `defineVitehubConfig` from `vite-hub`. Fix the error that the file throws, or delete the file and pass the options to `vitehub()` or `vitehub:` in nuxt.config.ts.",
    },
    VITE_HUB_CONTENT_STORE_AMBIGUOUS: {
      why: ({ file }: { file: string }) => `[vitehub] ${file}: The build cannot read the Content store choice.`,
      fix: "After the last spread or computed key, set `workspace: 'name'` for your own Workspace, or install `@vite-hub/cms` and set `store` to an object with literal options. Use `store: {}` for the default store without options.",
    },
    VITE_HUB_DATABASE_PLUGIN_CONFLICT: {
      why: "The Vite config has `vitehub()` and a separate `hubDatabase()` plugin. Database has one owner: the Database that `vitehub()` turns on is the one that the Console, the `databases.*` operations, `vitehub database`, and the integrations that use Database see.",
      fix: "Remove `hubDatabase()` from the Vite plugins. Pass its options as `vitehub({ database: { ... } })`. If you have no options to move, set `database: true` to turn Database on explicitly, for example for a Definition in `src/database.ts`. A Definition in `server/databases/` turns Database on when `database` is unset.",
    },
    VITE_HUB_DEFINITION_PACKAGE_MISSING: {
      why: ({ definitions, packages }: { definitions: string, install: string, off: string, packages: string }) => `${definitions}, but the app does not have ${packages}.`,
      fix: ({ install, off }: { definitions: string, install: string, off: string, packages: string }) => `Run \`pnpm add ${install}\` in your app. To keep the feature off, set ${off} in the ViteHub options.`,
    },
    VITE_HUB_DEFINITION_ROOT_MISMATCH: {
      why: ({ keys, projectRoot, workingDirectory }: { keys: string, projectRoot: string, workingDirectory: string }) => projectRoot === workingDirectory
        ? `\`vitehub()\` turns features on from the Definition files in the server folder of ${workingDirectory}, but the server folders of the app and its Nuxt layers have other Definition files for ${keys}. A config file that Nuxt does not load, such as \`vitest.config.ts\`, reads the layers after it turns the features on.`
        : `\`vitehub()\` turns features on from the Definition files of ${workingDirectory}, the project of the working directory, but the Vite root is in ${projectRoot}, which has other Definition files for ${keys}.`,
      fix: ({ keys, projectRoot, workingDirectory }: { keys: string, projectRoot: string, workingDirectory: string }) => projectRoot === workingDirectory
        ? `Set ${keys} to \`true\` or \`false\` in the ViteHub options of that config file.`
        : `Run Vite from the project folder, or set ${keys} to \`true\` or \`false\` in the ViteHub options.`,
    },
    VITE_HUB_DEPLOY_CHECK_INVALID: {
      why: ({ value }: { value: string }) => `A \`deploy.check\` path must be a path on the deployed site that starts with one \`/\`, such as \`/api/health\`, but it is ${value}.`,
      fix: "Write each `deploy.check` entry as a path that starts with `/`, without an origin and without spaces, such as `deploy: { check: [\"/\", \"/api/products\"] }`.",
    },
    VITE_HUB_DEPLOY_INDEX_NOW_PUBLIC_URL_MISSING: {
      why: "`deploy.indexNow` sends the URLs of the public site to IndexNow, and the build does not know that site: `publicUrl` is not a string.",
      fix: "Set `vitehub({ publicUrl: \"https://shop.example.com\" })` to the origin of the public site, or remove `deploy.indexNow`.",
    },
    VITE_HUB_DOCKERFILE_NATIVE_PACKAGES_NOT_LINUX: {
      why: ({ os, packages }: { os: string, packages: string }) => `The build ran on ${os}, so these native packages in \`.output\` hold ${os} code: ${packages}. The Linux image of \`.output/Dockerfile\` cannot load them.`,
      fix: "Install dependencies and build the app in the Linux Node image for the target CPU. Use that same base for the generated Dockerfile with `docker build --build-arg VITEHUB_NODE_IMAGE=<image>`. Or set `docker: false` in `vitehub()` and use a Dockerfile with compatible build and runtime stages.",
    },
    VITE_HUB_EVENT_LOOP_WARNING_INVALID: {
      why: ({ value }: { value: string }) => `\`node.eventLoopWarning.afterMs\` is ${value}, and must be a whole number of milliseconds of 100 or more.`,
      fix: "Set `afterMs` to a whole number of milliseconds of 100 or more, such as 10000, or set `node.eventLoopWarning` to `false`.",
    },
    VITE_HUB_FRAMEWORK_BUILD_CONCURRENT: {
      why: "Another build of a framework that owns its server, such as SvelteKit or Astro, is running in this process and has not reached its second phase. The framework prerenders in plain Node, and ViteHub passes the store options of the app to that prerender in `process.env`. Two builds would share them, and the second would prerender with the options of the first.",
      fix: "Build one app at a time in a process: wait for the first build to end, or run each build in its own process. If the first build failed in the middle of its prerender, start a new process.",
    },
    VITE_HUB_FRAMEWORK_BUILD_NO_CONFIG: {
      why: "The server build of a framework that owns its server, such as SvelteKit or Astro, started before the framework resolved its Vite config. ViteHub reads the project root and the user plugins from that config, so it has nothing to build from.",
      fix: "Call the ViteHub adapter from the framework's own build, as the framework's adapter hook does, and not from your own script before the framework build has run. If the framework build does call it, update the framework to a version that resolves its Vite config first.",
    },
    VITE_HUB_FRAMEWORK_DEV_NO_ENVIRONMENT: {
      why: ({ name, id }: { name: string, id: string }) => `Nitro asked the Vite environment "${name}" to import ${id}, but the dev server has no environment of that name and no earlier runner import to hand the request to.`,
      fix: ({ name }: { name: string }) => `Check that the Vite config of the framework keeps an environment named "${name}" in dev, and that no other plugin replaces the Vite environments of the dev server. Restart the dev server after the change.`,
    },
    VITE_HUB_FRAMEWORK_DEV_ONE_SERVER: {
      why: ({ root, other }: { root: string, other: string }) => `A dev server of another app (${other}) already runs ViteHub for a framework that owns its server in this process, and ${root} asks for a second one. Nitro keeps the module instances of its dev environments by name in one global of the process, so the second server would answer with the code of the first.`,
      fix: "Run each app in its own process, or close the first dev server before you start the second one. A restart of the same app, such as a config edit, works.",
    },
    VITE_HUB_FRAMEWORK_DEV_RUNNER: {
      why: ({ runner, source }: { runner: string, source: string }) => `${source} asks for the Nitro dev runner "${runner}". A framework that owns its server, such as SvelteKit or Astro, runs its server code in the Vite process, so ViteHub runs Nitro there too, with the "self" runner.`,
      fix: "Remove `nitro.devServer.runner` from the Vite config and unset `NITRO_DEV_RUNNER`. In dev, the local drivers of ViteHub stand in for the Cloudflare bindings. To run the app in workerd, build it and run `wrangler dev` on the output.",
    },
    VITE_HUB_HEALTH_CHECK_DISABLED: {
      why: ({ check }: { check: string }) => `\`health.checks\` lists "${check}", but the app does not turn on \`${check}\` in \`vitehub()\`, so the health route has nothing to check.`,
      fix: ({ check }: { check: string }) => `Remove "${check}" from \`health.checks\`, or turn on \`${check}\` in \`vitehub()\`.`,
    },
    VITE_HUB_HEALTH_CHECK_INVALID: {
      why: ({ check }: { check: string }) => `\`health.checks\` lists ${JSON.stringify(check)}, which is not a health check name.`,
      fix: 'Use only "database", "kv", and "blob" in `health.checks`.',
    },
    VITE_HUB_HOST_PRESET_CONFLICT: {
      why: ({ host, preset }: { host: string, preset: string }) => `\`vitehub({ host: "${host}" })\` builds ${host} output, but \`nitro.config.ts\` sets \`preset: "${preset}"\`, which names another host.`,
      fix: ({ host, preset }: { host: string, preset: string }) => `Remove \`host: "${host}"\` from \`vitehub()\` to build for the host of the preset "${preset}", or remove \`preset\` from \`nitro.config.ts\`, or make both name the same host.`,
    },
    VITE_HUB_HOST_PROVIDER_CONFLICT: {
      why: ({ detected, host, variable }: { detected: string, host: string, variable: string }) => `\`vitehub({ host: "${host}" })\` builds ${host} output, but \`${variable}\` is set, so this build runs on the ${detected} host, which cannot run ${host} output.`,
      fix: ({ host }: { host: string }) => `Remove \`host\` from \`vitehub()\` to build for the host that the environment names. To build ${host} output on purpose, set \`VITEHUB_HOST=${host}\`.`,
    },
    VITE_HUB_MCP_AUTH_MISSING: {
      why: "The MCP server needs Auth, so that only signed-in MCP clients call its tools.",
      fix: "Set `auth` in `vitehub()` and add `mcpOAuth()` from `vite-hub/auth/mcp` to server/auth.ts, or set `mcp: { auth: false }` to let anyone call every tool.",
    },
    VITE_HUB_OTLP_INGEST_INVALID: {
      why: ({ reason }: { reason: string }) => `[vitehub] observability.otlp.ingest is not valid: ${reason}`,
      fix: "Set `observability.otlp.ingest` to `true`, or to an object with `path`, `token`, `authorize`, `content`, `maxBytes`, and `maxSpans`.",
    },
    VITE_HUB_OTLP_INGEST_NEEDS_CONSOLE: {
      why: "[vitehub] observability.otlp.ingest stores traces in the Console invocation journal.",
      fix: "Set `agent` and `console` in `vitehub()`, or remove `observability.otlp.ingest`.",
    },
    VITE_HUB_PACKAGE_VERSION_UNSUPPORTED: {
      why: ({ installed }: { installed: string }) => `${installed} ViteHub packages of another release do not work with this vite-hub. The app can build and then fail at runtime, or run the code of the other release.`,
      fix: ({ install }: { install: string }) => `Install the ViteHub packages of the same release as vite-hub: \`pnpm add ${install}\`. When pnpm \`overrides\`, \`resolutions\`, or the lockfile pin a @vite-hub package, change them to the same release too, then install again.`,
    },
    VITE_HUB_PEER_VERSION_UNSUPPORTED: {
      why: ({ installed }: { installed: string }) => `${installed} ViteHub imports modules that other versions do not have, so the build fails with a resolve error, such as \`drizzle-orm/libsql/codecs\` not exported.`,
      fix: ({ install }: { install: string }) => `Install a supported version in your app: \`pnpm add ${install}\`. pnpm keeps a version that the lockfile or another dependency already has, even outside the peer range of vite-hub, and only warns. When pnpm \`overrides\` or \`resolutions\` pin the package, change them too, then install again.`,
    },
    VITE_HUB_PUBLIC_URL_INVALID: {
      why: ({ value }: { value: string }) => `\`publicUrl\` must be an http or https origin without a path, but it is ${value}.`,
      fix: "Set `vitehub({ publicUrl })` to an origin such as `https://shop.example.com`, with no path, query, or user name.",
    },
    VITE_HUB_R0120: withFix("Remove `dataDir` from `vitehub()`, or set `host: \"node\"`. Other hosts keep data in remote stores."),
    VITE_HUB_R0121: withFix("Set `dataDir` in `vitehub()` to a directory path, such as `dataDir: \"/var/lib/shop\"`, or remove it."),
    VITE_HUB_R0124: withFix("Remove `database: false` from `vitehub()`, or set `connections: false`."),
    VITE_HUB_R0125: withFix("Set `observability.service` in `vitehub()` to the name of your app, such as `service: \"shop\"`."),
    VITE_HUB_R0126: withFix("Remove `env: false` from `vitehub()`, or remove `observability.posthog`."),
    VITE_HUB_R0127: withFix("Set `agent` and `console` in `vitehub()`, or remove `observability.papercuts`."),
    VITE_HUB_R0128: withFix("Rename the `observability` entry of `env.server`. ViteHub uses that name for `vitehub({ observability })`."),
    VITE_HUB_R0129: withFix("Build for a host that runs Agents in Nitro, such as Node, Cloudflare, or Vercel, or remove `observability` from `vitehub()`."),
    VITE_HUB_R0131: withFix("Set `database: true` in `vitehub()`, or choose another store in `agent.invocations`."),
    VITE_HUB_R0132: withFix("Set `agent.invocations: false` in `vitehub()` and set `invocations` on each Agent Definition, or build for a host that runs Agents in Nitro."),
    VITE_HUB_R0135: withFix("Put `vitehub()` before `nitro()` in the `plugins` list of vite.config.ts."),
    VITE_HUB_R0136: withFix("Run the `pnpm add` command that the message shows in your app, then restart the dev server or start the build again."),
    VITE_HUB_R0137: withFix("Disable Schedule on AWS Lambda. On Node, remove `schedule.providerOutput` from `vitehub()` to run Schedules in the server process, or set `schedule: { providerOutput: false }` to start them yourself."),
    VITE_HUB_R0141: withFix("Remove `queue.driver` from `vitehub()`, or set `host: \"node\"`."),
    VITE_HUB_R0142: withFix("Set vitehub({ systemd }) to one-line values: a unit name of letters, digits, and _.:-, an absolute workingDirectory, and environment names such as PORT. Or set systemd: false and write the unit yourself."),
    VITE_HUB_R0143: {
      why: "This server has no durability report. ViteHub records it when a Node server starts.",
      fix: "Run the app with the Node host, then run vitehub durability list against that server.",
    },
    VITE_HUB_R0144: withFix("Give the app a default KV store with a shared atomic increment, such as `kv: { driver: \"upstash\" }`, `kv: { driver: \"redis\" }`, or `kv: { driver: \"database\" }`. Or remove `rateLimit.driver` to use the driver of the host. On Vercel, Rate Limit needs KV, so remove `kv: false`."),
    VITE_HUB_R0116: withFix("Send only `user` and `assistant` Messages in the `messages` history of `agents.invoke`."),
    VITE_HUB_R0117: withFix("Keep only text, file, image, and audio parts in the `messages` history of `agents.invoke`, and remove tool and approval parts."),
    VITE_HUB_R0118: withFix("Give each Message in the `messages` history of `agents.invoke` a different `id`."),
    VITE_HUB_R0115: withFix("Pass the `cursor` of the last `vitehub agent usage` page with the same `--agent`, `--window`, `--status`, and `--search`, or omit `cursor` to read the first page."),
    VITE_HUB_R0113: withFix("Pass an Agent name of at most 512 characters with `vitehub agent get <name>`. Use `vitehub agent list` to find the name."),
    VITE_HUB_R0114: withFix("Pass to `vitehub agent get` the name of an Agent that `vitehub agent list` shows."),
    VITE_HUB_R0001: withFix("Add a KV store that uses this driver, such as `kv: { driver: \"redis\" }` or `kv: { driver: \"upstash\" }` in `vitehub()`, or remove the import of the driver from the app."),
    VITE_HUB_R0040: withFix("Move the app route or Nitro handler on `/_vitehub/rpc` to another path, or set `vitehub({ console: false })` to turn the Console route off."),
    VITE_HUB_R0046: withFix("Change the `agents.invoke`, `invocations.cancel`, `invocations.delete`, or `invocations.undo` call as the message says, with an Agent from `vitehub agent list` and an Invocation id from `vitehub agent invocations list`. A 409 names what the app lacks for the action, such as Realtime for undo or an invocation store that can delete."),
    VITE_HUB_R0047: withFix("Give every Agent Definition the same `invocations` journal, or remove `invocations` from the Agent Definitions, so they share the app-wide `agent.invocations` journal."),
    VITE_HUB_R0049: withFix("Enable Blob with `vitehub({ blob })` and keep the Console on, so that ViteHub installs Blob inspection before `getConsoleBlob()` runs."),
    VITE_HUB_R0050: withFix("Pass `vitehub database rows` a database and a table that `vitehub database tables` lists, a `--sort` column of that table, and a `--limit`, `--offset`, and `--search` inside the limits that the message names."),
    VITE_HUB_R0051: withFix("Enable a Database with `vitehub({ database })` and keep the Console on, so that ViteHub installs Database inspection before `getConsoleDatabase()` runs."),
    VITE_HUB_C0001: withFix("Pass a section that `vitehub project get` lists, or a Workspace, revision, and text file under 512 KiB that `vitehub workspaces files` lists. For a 502 or 503, read the app logs for the Workspace store, Env provider, or section reader that failed, then try again."),
    VITE_HUB_C0002: withFix("Enable a feature that adds a Console section, such as `vitehub({ database })`, and keep the Console on, so that ViteHub installs Definition inspection before `getConsoleDefinitions()` runs."),
    VITE_HUB_C0003: withFix("Remove `cache` from `vitehub()`, or set `cache: { driver: \"kv\" }` with `kv` enabled to keep the cache in KV on this host."),
    VITE_HUB_C0004: {
      why: ({ driver }: { driver: string }) => `\`cache.driver\` is ${driver}. It must be "cloudflare", "deno-kv", "fs-lite", "kv", or "vercel".`,
      fix: "Set `cache.driver` to \"cloudflare\", \"deno-kv\", \"fs-lite\", \"kv\", or \"vercel\".",
    },
    VITE_HUB_R0052: withFix("Pass the `cursor` of the last `vitehub search query` result with the same search, or omit `cursor` to read the first page. A 409 means that the results changed after that cursor, so start again without it."),
    VITE_HUB_R0053: withFix("Pass an Agent name of at most 512 characters, as `vitehub agent list` shows it, to `--agent` of `vitehub agent invocations capabilities`."),
    VITE_HUB_R0054: withFix("Pass an Invocation id that `vitehub agent invocations list` shows. The journal removes old Invocations after its retention limit. On Vercel and Deno the default journal is a local file in one function instance, so other instances do not find its Invocations: set VITEHUB_AGENT_INVOCATIONS_DATABASE_URL to a remote libSQL URL in the host environment."),
    VITE_HUB_R0058: withFix("Pass the `cursor` from the previous `invocations.list` Console RPC result without changes, or omit `cursor` to read the first page."),
    VITE_HUB_R0059: withFix("Pass at most 100 Invocation ids in the `id` list of `invocations.list`, and split a longer list into several calls."),
    VITE_HUB_R0060: withFix("Pass an Agent name of at most 512 characters, as `vitehub agent list` shows it, to `--agent` of `vitehub agent invocations list`."),
    VITE_HUB_R0061: withFix("Pass `capability` and `triggeredBy` values of at most 512 characters to `invocations.list` (`vitehub agent invocations list`)."),
    VITE_HUB_R0062: withFix("Pass a whole number of 1 or more as `limit` to `invocations.list` (`vitehub agent invocations list --limit`)."),
    VITE_HUB_R0063: withFix("If you turned off the `agents` Console section, enable it. If the app has no Agent Definition, add one in `server/agents/support.ts` and set `agent` in `vitehub()` or in the `vitehub` key of `nuxt.config.ts`. To read a journal file without a server, run `vitehub agent invocations list --database .vitehub/data/agent-invocations.sqlite`."),
    VITE_HUB_R0070: withFix("Pass an Agent name of at most 512 characters, as `vitehub agent list` shows it, to `--agent` of `vitehub agent usage`."),
    VITE_HUB_R0071: withFix("Pass `--window` as 24h, 7d, 14d, 30d, or 90d to `vitehub agent usage`, or omit it to read 30 days."),
    VITE_HUB_R0072: withFix("Pass `vitehub agent usage` a `--status` of completed, failed, or cancelled, a `--window` of 24h, 7d, 14d, 30d, or 90d, and a `--search` of at most 512 characters."),
    VITE_HUB_R0073: withFix("Set `vitehub({ publicUrl })` to the public origin of the app, or call `invocationUrl()` while a request runs. With several origins, send the request to one of them."),
    VITE_HUB_R0074: withFix("Pass `invocationUrl()` an Invocation with a string `agentName` and `id`, such as the current Invocation of the handler."),
    VITE_HUB_B0001: withFix("Reinstall the project dependencies, so that the `vite-hub` package has its Console runtime files, then build again."),
    VITE_HUB_B0004: withFix("Set `console` in `vitehub()` to `true`, `false`, or an object such as `{ authorize: \"./server/console-authorize.ts\", impersonation: true, sections: { content: false } }`."),
    VITE_HUB_B0005: withFix("Add server/auth.ts with the admin plugin of Better Auth, and remove `auth: false` from `vitehub()` if it is there. Or remove `console.impersonation`."),
    VITE_HUB_R0075: withFix("Set `blob: true` in `vitehub()`, and on a host without its own Blob storage also choose a store, such as `blob: { driver: \"s3\" }`. Or remove the Blob import and the Blob Capabilities from the app."),
    VITE_HUB_R0076: withFix("Set `vitehub({ name })` to a name that has at least one letter or digit, such as `name: \"shop\"`."),
    VITE_HUB_R0077: withFix("Set `WRANGLER_CI_OVERRIDE_NAME` to a name that has at least one letter or digit, or unset it."),
    VITE_HUB_R0078: withFix("Make `vitehub({ name })` and `WRANGLER_CI_OVERRIDE_NAME` the same name, or remove one of them."),
    VITE_HUB_R0079: withFix("Set the key that the message names in `vitehub()`, such as `kv: true` or `blob: true`, or remove the import that the message names."),
    VITE_HUB_R0080: withFix("Make `vitehub({ host })` and the `VITEHUB_HOST` variable name the same host, or remove one of them."),
    VITE_HUB_R0081: withFix("Remove `nitro.preset` from the config. ViteHub sets the Nitro preset from `vitehub({ host })`."),
    VITE_HUB_R0082: withFix("Unset the `NITRO_PRESET` or `SERVER_PRESET` variable that the message names, or set `vitehub({ host })` to the host that it selects."),
    VITE_HUB_R0083: withFix("Remove the `nitro.preset` that the config or another plugin sets. ViteHub sets the Nitro preset from `vitehub({ host })`."),
    VITE_HUB_R0084: withFix("Choose a Blob store that works on this host, such as `blob: { driver: \"s3\" }` in `vitehub()`, or set `blob: false`."),
    VITE_HUB_R0085: withFix("Pass an options object to `vitehub()`, such as `vitehub({ host: \"node\" })`, or call `vitehub()` with no argument."),
    VITE_HUB_R0087: withFix("Remove `agent.runtime: \"deno\"` from `vitehub()` to run Agents in the Nitro server of the Deno host, or deploy the Deno Agent runtime to another host."),
    VITE_HUB_R0089: withFix("Set `driver` for the production build, such as `email: { driver: \"resend\" }` in `vitehub()`. Use `driver: \"log\"` to send no email, or build for `host: \"cloudflare\"`."),
    VITE_HUB_B0009: withFix("Check where the preset is set: `nitro.preset` in `nuxt.config.ts`, the Nuxt CLI `--preset` or `--target` flag, or the `NITRO_PRESET` or `SERVER_PRESET` environment variable. Change or remove that preset setting, or set `vitehub.host` in `nuxt.config.ts` to the host that matches the preset."),
    VITE_HUB_B0011: withFix("Remove `env.projectRoot` from the ViteHub options, or set it to the project root of the Env Vite plugin."),
    VITE_HUB_B0012: withFix("Run `pnpm add evlog` in your app, or remove `observability` from `vitehub()`."),
    VITE_HUB_B0013: withFix("Add a Database Definition in `server/databases/` or set `database: true` in `vitehub()`, remove `database: false` if the app sets it, or remove the Database import that the message names."),
    VITE_HUB_B0015: withFix("Set `agent.invocations.retention` in `vitehub()` to limits such as `{ maxAge: \"14d\", maxRecords: 10000 }`, or `false` for no limit."),
    VITE_HUB_B0016: withFix("Use `retention.maxAge` or `retention.maxRecords`, or set `agent.invocations.databaseUrl` to a local SQLite file, such as `file:.data/invocations.sqlite`."),
    VITE_HUB_B0018: withFix("Remove `database: false` from `vitehub()`, or set `comments: false`."),
    VITE_HUB_B0019: withFix("Remove the file that the message names, or remove `comments: false` from `vitehub()`."),
    VITE_HUB_B0021: withFix("Remove `agent.invocations.databaseUrl` to use the D1 binding of the default Database, or set it to a remote libSQL URL."),
    VITE_HUB_B0022: withFix("Remove `console.auth` from `vitehub()`, and set the `VITEHUB_CONSOLE_KEY_<NAME>` variable that `vitehub secret console-key` prints."),
    VITE_HUB_B0023: withFix("Follow the steps in the error message to run your Nuxt server with Nitro 3."),
    VITE_HUB_CONSOLE_ACCESS_HANDLER_INVALID: {
      why: "[vitehub] withConsoleAccess() requires a handler function.",
      fix: "Pass the route handler function as the first argument of `withConsoleAccess(handler, { section })`.",
    },
    VITE_HUB_CONSOLE_ACCESS_SCOPE_INVALID: {
      why: "[vitehub] withConsoleAccess() requires { section } or { anySection: true }.",
      fix: "Pass `{ section: \"<section id>\" }` or `{ anySection: true }` as the second argument of `withConsoleAccess(handler, scope)`.",
    },
    VITE_HUB_CONSOLE_APP_INVALID: {
      why: ({ file, reason }: { file: string, reason: string }) => `Invalid Console app at ${file}. ${reason}`,
      fix: "Give each app a unique lowercase name, such as console/orders.vue or console/orders/index.vue. Put shared components in a deeper folder, such as console/orders/parts/, or outside console/.",
    },
    VITE_HUB_CONSOLE_APP_VUE_PLUGIN_MISSING: {
      why: ({ file }: { file: string }) => `The Console page ${file} is a Vue component, and the app has no \`@vitejs/plugin-vue\`.`,
      fix: "Install `@vitejs/plugin-vue` and `vue` in the app. Nuxt includes both.",
    },
    VITE_HUB_CONSOLE_ATTACHMENT_CLEANUP_QUARANTINED: {
      why: "Attachment cleanup ownership is quarantined",
      fix: "Repair the record under `_vitehub/console/quarantine/` in the Blob store as the Console guide says, then delete the quarantine object. Stored images stay unavailable until no quarantine record is left.",
    },
    VITE_HUB_CONSOLE_AUTHORIZE_FILE_MISSING: {
      why: ({ file }: { file: string }) => `[vitehub] console.authorize file does not exist: ${file}`,
      fix: "Create the file that the message names, or set `vitehub({ console: { authorize } })` to the path of an existing server file, relative to the project root.",
    },
    VITE_HUB_CONSOLE_AUTHORIZE_NOT_FUNCTION: {
      why: ({ site }: { site: "define" | "file" }) => site === "define" ? "[vitehub] defineConsoleAuthorize() requires a function." : "[vitehub] console.authorize must default-export a function.",
      fix: "Default-export `defineConsoleAuthorize(async (context) => ...)` from the `console.authorize` file, and pass it a function.",
    },
    VITE_HUB_CONSOLE_AUTHORIZE_PATH_INVALID: {
      why: "[vitehub] console.authorize must be a path to a server file.",
      fix: "Set `vitehub({ console: { authorize: \"./server/console-authorize.ts\" } })` to a non-empty path string.",
    },
    VITE_HUB_CONSOLE_COMPONENTS_INVALID: {
      why: ({ entry }: { entry: string }) => `The Console viewer ${entry} must produce one browser module and at most one stylesheet, together under 1 MiB.`,
      fix: "Export a Vue component as the default of a browser entry. Import Vue from `vue` and keep assets inline.",
    },
    VITE_HUB_INVALID_OPTION: {
      why: ({ form, key, value, where }: { form: ViteHubOptionValueForm, key: string, value: string, where: string }) => `\`${key}\` in ${where} is ${value}, but it must be ${
        form === "feature" ? "`true`, `false`, or an object of options"
        : form === "off-or-object" ? "`false` or an object of options"
        : form === "boolean" ? "`true` or `false`"
        : form === "object" ? "an object of options"
        : form === "string" ? "a string"
        : "a URL string or a function that returns one"
      }.`,
      fix: ({ form, key }: { form: ViteHubOptionValueForm, key: string, value: string, where: string }) => form === "feature"
        ? `Pass an options object to configure \`${key}\`, or set \`${key}: false\` to turn it off. Use \`${key}: true\` only if the feature's requirements are met and a default is available for your host and mode. See https://vitehub.dev/docs/reference/config-options#vite-integration-options for the option's requirements.`
        : form === "off-or-object"
          ? `Pass an object to set the options of \`${key}\`, or set \`${key}: false\` to turn it off. The options of each key are listed in https://vitehub.dev/docs/reference/config-options#vite-integration-options.`
          : form === "boolean"
            ? `Set \`${key}: true\` or \`${key}: false\`.`
            : form === "object"
              ? `Pass an object to set the options of \`${key}\`, or remove \`${key}\`. The options of each key are listed in https://vitehub.dev/docs/reference/config-options#vite-integration-options.`
              : form === "string"
                ? `Set \`${key}\` to a string, such as \`${key}: "shop"\`, or remove it.`
                : `Set \`${key}\` to the public URL of the app, such as \`${key}: "https://shop.example.com"\`, to a function that returns it, or remove it.`,
    },
    VITE_HUB_LOGS_FILTER_UNSUPPORTED: {
      why: ({ filter }: { filter: "level" | "service" | "text" }) => `The source does not support ${filter} filters.`,
      fix: "Remove the filter that the message names from the Logs query. The log source accepts only the filters in its `info.filters`.",
    },
    VITE_HUB_LOGS_MAX_ENTRIES_INVALID: {
      why: "logs.maxEntries must be an integer from 1 to 10000.",
      fix: "Set `maxEntries` in `vitehub({ logs })` or in `createLogBuffer()` to an integer from 1 to 10000.",
    },
    VITE_HUB_LOGS_MAX_ENTRY_BYTES_INVALID: {
      why: "logs.maxEntryBytes must be an integer from 256 to 262144.",
      fix: "Set `maxEntryBytes` in `vitehub({ logs })` or in `createLogBuffer()` to an integer from 256 to 262144.",
    },
    VITE_HUB_LOGS_SOURCE_FAILED: {
      why: ({ source }: { source: string }) => `The log source "${source}" failed while it read a page.`,
      fix: "Read the server logs of this request for the error. Check the credentials of the log source and the code of its `query()`. Return the entries as `{ entries }`.",
    },
    VITE_HUB_LOGS_SOURCE_MISSING: {
      why: "[vitehub] Production Logs needs an existing source. Set logs: { source: \"./server/logs.ts\" }. The local buffer is per process and has no durable history.",
      fix: "Set `vitehub({ logs: { source: \"./server/logs.ts\" } })` to a server file that default-exports a `LogSource`, or remove `logs` from the production build.",
    },
    VITE_HUB_LOGS_SOURCE_PAGE_TOO_LARGE: {
      why: ({ limit }: { limit: "entries" | "bytes" }) => limit === "entries" ? "The source exceeded the requested page size." : "The source exceeded the response size limit.",
      fix: "Return at most `query.limit` entries from `query()` of the `LogSource`, and keep one page under 4 MB of JSON.",
    },
    VITE_HUB_QUEUE_DRIVER_HOST_UNSUPPORTED: {
      why: ({ driver, host }: { driver: string, host: string }) => `\`queue.driver: "${driver}"\` needs the "${driver}" host, but the host is "${host}". ${Object.hasOwn(queueDriverDelivery, driver) ? queueDriverDelivery[driver] : ""}`.trimEnd(),
      fix: "Build for the host that the driver names, use `host: \"node\"` with the `postgres` or `local` driver, or set `queue: false`.",
    },
    VITE_HUB_REDIRECTS_FILE_RULE_SKIPPED: {
      why: ({ rules }: { rules: string }) => `Cloudflare serves static files, such as prerendered pages, before the Worker runs, so ViteHub writes \`redirect\` route rules to the \`_redirects\` file. These rules cannot go in that file: ${rules}. The Worker still redirects their paths, but not the static files on them.`,
      fix: "Write the route as a path with `:name` segments or one `/**` at the end, without an HTTP method, and use a 301, 302, 303, 307, or 308 status. Or do not prerender the paths of these rules.",
    },
    VITE_HUB_REDIRECTS_FILE_TOO_LARGE: {
      why: ({ dynamic, static: fixed }: { dynamic: number, static: number }) => `With the \`redirect\` route rules, the \`_redirects\` file has more than Cloudflare's limit of ${fixed} static or ${dynamic} dynamic redirects, so ViteHub did not add the rules. The Worker still redirects their paths, but not the static files on them.`,
      fix: "Join redirects of one section into one rule with `/**`, such as `'/blog/**': { redirect: { to: '/posts/**', status: 301 } }`, or remove old redirects from `public/_redirects`.",
    },
    VITE_HUB_REDIRECTS_HOST_INVALID: {
      why: ({ value }: { value: string }) => `\`redirects.host\` must be a host name such as \`example.com\`, but it is ${value}.`,
      fix: "Set `redirects.host` to the host name only, without `https://`, a port, or a path, for example `redirects: { host: \"example.com\", https: true }`.",
    },
    VITE_HUB_REDIRECTS_PREVIEW_HOST_INVALID: {
      why: ({ value }: { value: string }) => `Each \`redirects.previewHosts\` entry must be a host name such as \`staging.example.com\` or \`*.example.com\`, but one is ${value}.`,
      fix: "Write each preview host as a host name without `https://`, a port, or a path. Start it with `*.` to match every subdomain.",
    },
    VITE_HUB_REDIRECTS_TRAILING_SLASH_INVALID: {
      why: ({ value }: { value: string }) => `\`redirects.trailingSlash\` must be \`"add"\` or \`"remove"\`, but it is ${value}.`,
      fix: "Set `redirects.trailingSlash` to `\"remove\"` to redirect `/pricing/` to `/pricing`, or to `\"add\"` for the other way. Leave it out to keep paths as they are.",
    },
    VITE_HUB_RUNNER_EMPTY: {
      why: ({ runner }: { runner: string }) => `[vitehub] VITEHUB_RUNNER=${runner}, but no Agent and no Schedule of this project has \`runner: ${JSON.stringify(runner)}\`.`,
      fix: "Set `VITEHUB_RUNNER` to the `runner` of an Agent or a Schedule, or remove the variable to build the app.",
    },
    VITE_HUB_RUNNER_FEATURE_OFF: {
      why: ({ feature, importer, runner }: { feature: string, importer: string, runner: string }) => `[vitehub] ${importer} uses ${feature} of the app, but the build for the runner ${JSON.stringify(runner)} has no ${feature}.`,
      fix: "Read and write the data of the app through its API or its MCP server, or move the code to an Agent or a Schedule without `runner`.",
    },
    VITE_HUB_RUNNER_NUXT: {
      why: ({ runner }: { runner: string }) => `[vitehub] VITEHUB_RUNNER=${runner} builds only Agents and Schedules, and a Nuxt build always includes the app.`,
      fix: "Add a `vite.config.ts` that has only `vitehub()`, with the ViteHub options of the app, and run `vite build` for the runner.",
    },
    VITE_HUB_RUNNER_PRESET: {
      why: ({ preset }: { preset: string }) => `[vitehub] A runner is a standalone Node.js server, but \`nitro()\` or \`nitro.config\` sets the preset ${JSON.stringify(preset)}.`,
      fix: "Remove the Nitro preset, and set the host of the app with `vitehub({ host })`.",
    },
    VITE_HUB_SANDBOX_CLI_DRAIN_TIMEOUT_INVALID: {
      why: "[vitehub] --drain-timeout must be a non-negative number of milliseconds.",
      fix: "Pass `--drain-timeout` or set `VITEHUB_SANDBOX_DRAIN_TIMEOUT_MS` to a whole number of milliseconds from 0 to 2147483647.",
    },
    VITE_HUB_SANDBOX_CLI_DRIVER_INVALID: {
      why: "[vitehub] --driver must be codex or claude-code.",
      fix: "Pass `--driver codex` or `--driver claude-code` to `vitehub sandbox check`, or omit it to use codex.",
    },
    VITE_HUB_SANDBOX_CLI_OPTION_MISSING: {
      why: ({ option }: { option: string }) => `[vitehub] ${option} is required.`,
      fix: "Pass the option that the message names to the `vitehub sandbox` command, or set the environment variable that the message names. Run the command with `--help` to see every option.",
    },
    VITE_HUB_SANDBOX_CLI_PORT_INVALID: {
      why: "[vitehub] --port must be between 1 and 65535.",
      fix: "Pass `--port`, or set `CRABBOX_STATIC_PORT` or `SSH_PORT`, to a whole number from 1 to 65535.",
    },
    VITE_HUB_SANDBOX_CLI_TIMEOUT_INVALID: {
      why: "[vitehub] --timeout must be a positive number of milliseconds.",
      fix: "Pass `--timeout` to `vitehub sandbox check` as a whole number of milliseconds greater than 0, such as `--timeout 25000`.",
    },
    VITE_HUB_SANDBOX_DRIVER_HOST_UNSUPPORTED: withFix("Remove `driver` to use the Sandbox of the host, use `sandbox: { tasks: { driver: \"vercel\" } }` with Vercel credentials, or use the host that the driver names: `cloudflare` for Cloudflare Sandbox, `node` for the container Sandbox."),
    VITE_HUB_SECURITY_HEADER_INVALID: {
      why: ({ name }: { name: string }) => `\`security.headers\` sets ${name}, which is not a valid header name, or its value has a line break or a character that a header cannot hold.`,
      fix: "Use a header name such as `X-Robots-Tag`, and a value on one line. Use `false` to remove a default header.",
    },
    VITE_HUB_SECURITY_MAX_BODY_SIZE_INVALID: {
      why: ({ value }: { value: string }) => `\`security.maxBodySize\` is ${value}, which is not a size.`,
      fix: "Set `security.maxBodySize` to a whole number of bytes greater than 0, or to a size such as `\"500kb\"`, `\"1mb\"`, or `\"2gb\"`.",
    },
    VITE_HUB_SETUP_BODY_TOO_LARGE: {
      why: ({ limit }: { limit: number }) => `The request body is too large. The dev Setup endpoints accept at most ${limit} bytes.`,
      fix: "Send one Setup plan or apply request at a time, with only the fields that `vitehub add` and `vitehub remove` take.",
    },
    VITE_HUB_TEST_MODULE_NOT_LOADED: {
      why: ({ id }: { id: string }) => `The Vite server of vite-hub/test resolved "${id}", but no plugin loads it.`,
      fix: "Check that the plugin that adds this module is in `vite.config.ts` or `nuxt.config.ts`, and run the same test with Vitest. When only `vite-hub/test/register` fails, report it with the module id.",
    },
    VITE_HUB_TEST_SERVER_FAILED: {
      why: ({ error }: { error: string }) => `The Vite server of vite-hub/test failed:\n${error}`,
      fix: "Fix the error above in `vite.config.ts`, `nuxt.config.ts`, or the files that it names. `vite dev` or `nuxt dev` shows the same error.",
    },
    VITE_HUB_TEST_SERVER_TIMEOUT: {
      why: "The Vite server of vite-hub/test did not start in 60 seconds.",
      fix: ({ directory }: { directory: string }) => `Delete ${directory} and run the tests again. To see the server error, run one test file with \`node --import vite-hub/test/register --test-isolation=none <file>\`.`,
    },
    VITE_HUB_TRACE_IMPORT_DISABLED: {
      why: "The Agent Invocation journal is disabled. The Console cannot store imported traces.",
      fix: "Remove `agent.invocations: false` or configure an Agent Invocation journal before importing traces.",
    },
    VITE_HUB_TRACE_IMPORT_REJECTED: {
      why: ({ reason }: { reason: string }) => `[vitehub] The trace import was rejected: ${reason}`,
      fix: "Pass a file with one OTLP/JSON `resourceSpans` payload per line, such as the output of an OpenTelemetry file exporter. Each payload can hold at most 512 spans.",
    },
    VITE_HUB_TRACE_NOT_FOUND: {
      why: ({ id }: { id: string }) => `[vitehub] The journal has no trace ${JSON.stringify(id)}.`,
      fix: "Pass a trace id that `vitehub agent traces list` shows. The journal removes old runs after its retention limit.",
    },
    VITE_HUB_UNKNOWN_OPTION: {
      why: ({ key, where }: { key: string, suggestion: string, where: string }) => `\`${key}\` in ${where} is not a ViteHub option. ViteHub would ignore it.`,
      fix: ({ key, suggestion }: { key: string, suggestion: string, where: string }) => suggestion ? `Rename \`${key}\` to \`${suggestion}\`.` : `Remove \`${key}\`, or use an option from https://vitehub.dev/docs/reference/config-options.`,
    },
    VITE_HUB_WEB_PUSH_DATABASE_OFF: {
      why: "Web Push keeps its subscriptions and keys in the default Database, but `database` is `false` in `vitehub()`.",
      fix: "Remove `database: false`, or remove `webPush`.",
    },
  },
})
