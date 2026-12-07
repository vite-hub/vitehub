---
title: Move from a Nuxt module
description: Migrate a Nuxt or Nitro 3 app from nuxt-safe-runtime-config, @t3-oss/env-nuxt, nuxt-resend, nuxt-cron, Docus, Nuxt Content, and @nuxtjs/better-auth to ViteHub.
navigation.title: Move from a Nuxt module
navigation.order: 4
icon: i-lucide-package
---

These codemods move a Nuxt app from a community module to the ViteHub feature that does the same work, through `vite-hub/nuxt`. `npx @vite-hub/codemods` detects the modules that the app uses. To run one codemod, pass its name:

```bash [Terminal]
npx @vite-hub/codemods nuxt-safe-runtime-config [dir] [--dry-run] [--nuxt-nightly]
```

These codemods add `vite-hub/nuxt`, which needs Nitro 3: Nuxt 4.7 with the `nitro` package, or Nuxt 5. On Nuxt 4.7, the codemod adds `nitro` to `package.json`, or replaces a `nitro` range that Nuxt 4.7 cannot build with. When `package.json` allows a Nuxt version before 4.7, the command stops, writes nothing, and exits with `1`. Upgrade with `pnpm add nuxt@^4.7.0 nitro`, or add `--nuxt-nightly` to set `"nuxt": "npm:nuxt-nightly@5x"` in `package.json` and migrate in the same run:

```bash [Terminal]
npx @vite-hub/codemods nuxt-safe-runtime-config --nuxt-nightly
```

Each codemod also adds `vite-hub` and the packages of each ViteHub feature that it turns on to `package.json`, such as `@vite-hub/email` for `resend`, and `@vite-hub/schedule` and `@vite-hub/kv` for `nuxt-cron` on Node. Without them, the build stops with `VITE_HUB_R0136`. Run the install command that the report lists.

New feature packages use the app's existing `vite-hub` version, range, or matching ViteHub preview. If the codemod cannot match that dependency, it stops before writing the migration and asks you to update the `vite-hub` entry.

## nuxt-safe-runtime-config

The `.env.example` migration requires `vite-hub` in the range `>=0.5.1 <1`. The codemod reads a `catalog:` version from `pnpm-workspace.yaml` and an `npm:vite-hub@` alias. If the declared range allows an unsupported release, it stops without writing files. Update the range in `package.json`, then run the codemod again. If the codemod cannot read the declaration, such as `workspace:*`, `link:`, `file:`, a pkg.pr.new URL, or `latest`, it keeps it and lists a follow-up.

The codemod moves the `nuxt-safe-runtime-config` module to ViteHub [Env](/docs/env). It reads one of the two schema sources of the module:

- `safeRuntimeConfig.envSchema` points at a `.env.example` with `@env-spec` annotations. The codemod replaces it with `envSchema(new URL("./.env.example", import.meta.url), { prefix: "NUXT_" })` from `vite-hub/env/vite`. With the `NUXT_` prefix, `NUXT_PUBLIC_*` keys become Public Env, and other `NUXT_*` keys become Server Env, with the same names and variables. See [Import an environment schema](/docs/env/configure#import-an-environment-schema).
- `safeRuntimeConfig.$schema` is a Valibot, Zod 3, Zod 4, or ArkType schema, inline or in a module. The codemod converts it to JSON Schema and writes `env()`, `env.number()`, `env.boolean()`, and `env.enum()` declarations under `vitehub.env`. Each declaration reads its `NUXT_*` variable with `env.source()`. Literal `runtimeConfig` values become defaults. The codemod checks each default against its field schema, applying the source module’s input coercion for runtime validation. A rejected value, such as `""` for `v.minLength(16)`, is dropped when validation is fatal, so Env requires its variable. Nonfatal `onError` modes do not drop a default solely because validation rejects it. The checks follow the installed module version. Before 0.4.0, the module checked only at build unless `validateAtRuntime: true`. From 0.4.0, it also checks when the server starts unless `validateAtRuntime: false`, so `validateAtBuild: false` alone still rejects. When the codemod cannot read the version, it uses the 0.4.0 rules. Keys under `runtimeConfig.public` become Public Env. Credential-like server names become `secret: true`.

When `$schema` generates Public Env declarations, the codemod requires `vite-hub` in the range `>=0.6.2 <1`. If your version range allows an older release, the codemod stops before editing files. Update the range and run it again.

Env options cannot hold every schema rule, such as `v.minLength(16)`, `z.url()`, or `v.transform()`, or the shape of a JSON array. For these fields, the codemod writes `server/env.schema.ts`. The module exports the schema of each field, and each declaration runs it:

- A server field reads its export with [`env.schemaFrom()`](/docs/env/configure#validate-server-env-with-your-own-schema). The codemod uses `env({ schema })` when the schema takes a string, and `env.json(schema)` when it takes a number, boolean, or array.
- A public field imports its export into `nuxt.config`. Env runs it during the build. The codemod lists public ArkType rules as follow-ups.

The module imports a `$schema` module, or holds an inline `$schema` and its imports. Keep the `$schema` file and its schema library. Env stops the app when a schema fails. So with `onError: 'warn'` or `'ignore'`, the codemod writes no module and the report lists the rules.

Whole-object fields such as records stay in `runtimeConfig`: one Env declaration cannot preserve nested Nuxt overrides such as `NUXT_LABELS_COLOR`. The report names the affected fields without printing credential defaults, expressions, or schema rejection details.

```diff [nuxt.config.ts]
-  runtimeConfig: { apiSecret: '', allowedOrigins: 'a,b', port: '3000' },
-  safeRuntimeConfig: { $schema: './schema' },
+  vitehub: {
+    env: {
+      server: {
+        apiSecret: env({ schema: env.schemaFrom('./server/env.schema.ts', 'apiSecret'), secret: true, source: env.source('NUXT_API_SECRET') }),
+        allowedOrigins: env({ default: 'a,b', schema: env.schemaFrom('./server/env.schema.ts', 'allowedOrigins'), source: env.source('NUXT_ALLOWED_ORIGINS') }),
+        port: env({ default: '3000', schema: env.schemaFrom('./server/env.schema.ts', 'port'), source: env.source('NUXT_PORT') }),
+      },
+    },
+  },
```

In both cases, the codemod replaces `'nuxt-safe-runtime-config'` with `'vite-hub/nuxt'` in `modules`, removes `safeRuntimeConfig` and the migrated `runtimeConfig` keys, sets `vitehub.host`, and swaps the package in `package.json`. It rewrites `useSafeRuntimeConfig()` to `useServerEnv()` from `vite-hub/env` in server files, and to `usePublicEnv()` from `#vitehub/env/public` in app files.

When `safeRuntimeConfig` declares no schema and the app has no layers, the module validates nothing. The codemod then removes the module, unless code still calls `useSafeRuntimeConfig()`.

The codemod stops without writing files when:

- `modules` is an expression, such as `buildModules()`, or a root spread can supply it. Make the list explicit.
- `nitro.preset` is dynamic and no ViteHub host is explicit. Use a string literal, or set `vitehub.host`.
- the config has no schema and extends layers, uses a root spread, or has automatic `layers/` directories.

The report lists what Env cannot express and what the codemod could not rewrite: rules that no schema module keeps, unions of input types, unsupported defaults, non-empty secret defaults, secret reads that need `.unseal()`, `useRuntimeConfig()` reads of migrated keys, template reads, and the ESLint rules of the module. Public Env values are fixed when you build, while Nuxt applied `NUXT_PUBLIC_*` overrides when the server started.

### Nitro 3 apps

A Nitro app without `nuxt.config` that lists `nuxt-safe-runtime-config/nitro` in `modules`, or sets `safeRuntimeConfig`, gets the same `$schema` migration with these differences:

- The codemod writes `vite.config.ts` with `vitehub({ env })` before `nitro()` from `nitro/vite`, as in [Get started](/docs/env/get-started). In an existing `vite.config`, it inserts ViteHub before an inline `nitro()` call. `nitro()` still reads `nitro.config`, so the other Nitro options stay there.
- Nitro has no Public Env. All fields, including keys under `public`, become Server Env. Each declaration reads its `NITRO_*` variable with `env.source()`. Env does not read the `_` prefix or a `NITRO_ENV_PREFIX` prefix.
- A mapped string `preset` becomes `host`. Without a preset in the config, ViteHub detects the host at build time.
- `useRuntimeConfig()` from `nitro/runtime-config` becomes `useServerEnv()` from `vite-hub/env` when the code reads only migrated keys. The report flags indirect accessor references, whole reads of groups that still have keys in `runtimeConfig`, and destructuring that mixes a secret with other keys.
- `package.json` gets `vite-hub` and `vite`, and plain `nitro dev` and `nitro build` scripts become `vite dev` and `vite build`. `nitro dev` does not run Vite plugins. Convert scripts with Nitro flags or wrappers by hand before retrying.

```diff [vite.config.ts]
+import { nitro } from 'nitro/vite'
+import { defineConfig } from 'vite'
+import { vitehub } from 'vite-hub'
+import { env } from 'vite-hub/env'
+
+export default defineConfig({
+  plugins: [vitehub({
+    env: {
+      server: {
+        greeting: env({ default: 'hello', schema: env.schemaFrom('./server/env.schema.ts', 'greeting'), source: env.source('NITRO_GREETING') }),
+      },
+    },
+  }), nitro()],
+})
```

The codemod stops without editing files if it cannot identify the Vite plugins or Nitro module list, if Vite overrides `runtimeConfig`, `safeRuntimeConfig`, or `modules`, if the app uses `envSchema`, or if `vite.config` already calls `vitehub()`.

A standalone Nitro app declares an unsupported version if it uses the legacy Nitro package, directly or through an npm alias. The codemod stops with `CODEMODS_NITRO_UNSUPPORTED`. Keep `nuxt-safe-runtime-config/nitro` until the app moves to Nitro 3. If the diagnostic reports two Nitro packages, keep only the package the app uses before retrying.

## t3-env

The codemod moves `createEnv()` from `@t3-oss/env-nuxt` to ViteHub [Env](/docs/env). It loads the Valibot, Zod 3, Zod 4, or ArkType schemas without validating the current environment, and declares one value for each variable under `vitehub.env`. Each declaration reads the original variable with `env.source()`. `DATABASE_URL` becomes `useServerEnv().databaseUrl`, and `NUXT_PUBLIC_SITE_URL` becomes `usePublicEnv().siteUrl`. Credential-like server names become `secret: true`.

It rewrites `env.KEY` reads in the files that import the env module, through relative paths or the `~`, `~~`, `@`, `@@`, `#shared`, and `#server` aliases:

- Server reads become `useServerEnv().key`, with `.unseal()` on required secrets and `?.unseal()` on optional secrets, so the code keeps the raw string or `undefined`.
- Public reads become `usePublicEnv().key`.

If the codemod generates Public Env declarations, it requires `vite-hub` in the range `>=0.6.2 <1`. If your range allows an older release, update it and run the codemod again.

When no file imports the env module after the rewrite, the codemod deletes it and removes `@t3-oss/env-nuxt`. A file that runs outside Nuxt, such as `drizzle.config.ts`, keeps both, and the report names it.

The migration copies the value shape of the schema, not its parser. The report asks you to check every migrated variable with missing and invalid values. Coercion, `catch()` fallbacks, refinements, and transforms need a manual review. For example, `z.coerce.boolean()` turns `"false"` into `true`, while `env.boolean()` returns `false`.

## resend

The codemod moves `emails.send()` calls to ViteHub [Email](/docs/email). It rewrites the calls on `useResend()` clients of `nuxt-resend`, and on `new Resend()` clients in server code, to `email.send()` from `vite-hub/email`:

- `reply_to` becomes `replyTo`.
- `const { data, error } = await ...send()` becomes `const [error, data] = await email.send()`.
- `nuxt-resend` becomes `vite-hub/nuxt`, and `vitehub.email` uses the Resend driver.
- The API key becomes Secret Env, read from `NUXT_RESEND_API_KEY`, or from the variables that `runtimeConfig.resend.apiKey` and `new Resend()` read.

`nuxt-resend` stays while a `useResend()` call is left that the codemod does not rewrite, such as a class field. The `resend` package stays while code uses `batch`, contacts, audiences, or CommonJS imports.

All migrated sends share one Email credential. Make sure that the sources refer to the same account. The report lists literal or dynamic API keys to move to Env, clients with different credential sources, `react` payloads, fields outside the portable Email message, and results that code reads in another shape. In `vite dev`, Email keeps messages in the development outbox unless `vitehub.email.remote` is `true`.

## nuxt-cron

The codemod moves each `defineCronHandler()` job from `server/<jobsDir>` to `server/schedules/<name>.ts` as a `defineSchedule()` Definition of ViteHub [Schedule](/docs/schedule). It drops a `.cron` suffix from the name. Presets such as `daily` become five-field cron strings.

- On Node, it sets `vitehub.schedule.runtime.driver` to `process`, so the Process Runtime runs the jobs in the server process as `nuxt-cron` did. `timeZone` stays.
- On other hosts, it sets `vitehub.schedule: true`. The host runs each Schedule from its own cron in UTC, so the codemod drops `timeZone` and reports it.

Jobs with six-field crons, computed times or time zones, or a shape that the codemod cannot read stay with `nuxt-cron`, which stays installed. Jobs that map to the same Schedule name all stay unchanged. The report says why, and lists `runOnInit`, which Schedule does not have.

The codemod stops without edits when:

- the config or module options are not object literals with explicit, unique property names,
- the app already has Schedule options,
- the host or the jobs directory is computed, or the host is `deno`,
- the host is Node and KV is turned off. Configure a default KV store before you retry.

## nuxt-better-auth

The codemod moves a Nuxt app from `@nuxtjs/better-auth` to ViteHub [Auth](/docs/auth). It reads the app and its local layers:

- `server/auth.config.ts` becomes `server/auth.ts` with `defineAuth()` from `vite-hub/auth`. The Better Auth options stay. When the app has a Database, the codemod adds `database: authDatabase()`.
- `app/auth.config.ts` becomes `app/auth.client.ts` with `defineAuthClient()` from `vite-hub/auth/vue`.
- Supported page rules with `auth` become `definePageMeta({ auth })`. Signed-in API rules become `access.routes` entries. The Auth endpoints and exact public exceptions stay outside those guards. See [Protect pages](/docs/auth/protect-pages).
- `auth.redirects.login` and `auth.redirects.guest` become `access.signIn` and `access.afterSignIn` in `server/auth.ts`.
- In server code, `serverAuth(event)` becomes `useAuth(event)` and `requireUserSession(event)` becomes `requireAuth(event)`. Optional session reads forward the cookies from Better Auth.

```diff [server/auth.config.ts → server/auth.ts]
-import { defineServerAuth } from '@nuxtjs/better-auth/config'
+import { defineAuth } from 'vite-hub/auth'
+import { authDatabase } from 'vite-hub/auth/database'

-export default defineServerAuth({
+export default defineAuth({
+  database: authDatabase(),
   emailAndPassword: { enabled: true },
 })
```

The codemod stops without editing Auth when it cannot preserve the access policy or move the source configs. This includes user-field checks in route rules and page meta, overlapping page rules, and guest-only API rules. It checks nested local layers, and a layer that `extends` names by package: it resolves the package as Nuxt does and stops only when that layer holds Auth settings or code that the migration changes. It stops for a Nuxt environment override such as `$production` or `$env` only when the override sets `auth`, `modules`, `vitehub`, `extends`, an `auth` route rule, or custom directories or hooks. It also stops for `extends` overrides and for `extends` entries it cannot find on disk. It also stops for disabled ViteHub Auth, multiple source definitions, or a nonempty client config outside the app’s `app/` directory. The error names every rule or config to migrate by hand, in one run.

The report lists what you change by hand after a successful migration: the module's client composables, such as `useSignIn()` and `fetchSession()`, `requireUserSession()` with options, and `NUXT_BETTER_AUTH_SECRET`. ViteHub Auth uses the same session cookie, so users stay signed in when the secret stays the same.

## docus

The codemod moves a site that extends the `docus` layer to [`@vite-hub/docs`](/docs/docs-site). The pages stay in `content/`, at the same URLs.

- `@vite-hub/docs/nuxt` replaces `extends: ['docus']`. The site name, URL, description, GitHub repository, and social links move to the `docs` options.
- File names lose the `1.` order prefix, and the order moves to `navigation.order`, or to `order` in `.navigation.yml`.
- Frontmatter keeps only the fields that `@vite-hub/docs` reads, because another field stops its build. `seo.ogImage` becomes `seo.image`, and a page without `title` takes its first `# Heading`.

```diff [content/1.getting-started/2.installation.md → content/getting-started/installation.md]
-# Installation
+---
+title: Installation
+navigation.order: 2
+---

 Install the package with your package manager.
```

The report lists what you change by hand: Nuxt UI page components in Markdown, such as `::u-page-hero`, your own Markdown components in `components/content/`, and fields such as `links`.

The codemod stops without writing if a destination is occupied or it cannot preserve the published pages, routes, links, or settings. Convert local Markdown file links to page URLs and migrate custom collections by hand.

## nuxt-content

The codemod moves the collections of `content.config.ts` to `server/content.ts`. Each collection becomes a `glob()` [Source](/docs/source) with the same files and paths:

```diff [content.config.ts → server/content.ts]
-import { defineCollection, defineContentConfig } from '@nuxt/content'
+import { defineContent } from 'vite-hub/content'
+import { glob } from 'vite-hub/source'

-export default defineContentConfig({
-  collections: {
-    blog: defineCollection({ type: 'page', source: 'blog/**/*.md' }),
-  },
-})
+export default defineContent({
+  access: 'public',
+  sources: {
+    blog: glob({ cwd: 'content', include: 'blog/**/*.md', ignore: ['**/.DS_Store', '**/*.tmp', '**/*.tmp.*', '**/*~', '**/.#*', '**/~*'] }),
+  },
+})
```

`@nuxt/content` becomes `vite-hub/nuxt` in `modules`. The codemod does not rewrite `queryCollection()` or `<ContentRenderer>`, because ViteHub [Content](/docs/content) reads with `content.get(path)` and `content.list()`. The report lists each one with its line.

If any Source or schema cannot be translated safely, the codemod leaves the original collections in place and reports which one needs a manual migration.

## nuxt-server-imports

On Nuxt 5, the `vite-hub/nuxt` module auto-imports its server helpers only when the app turns on Nuxt's server auto-imports. `nuxt-server-imports` adds an explicit import to each server file that uses a ViteHub helper without one:

```bash [Terminal]
npx @vite-hub/codemods nuxt-server-imports [dir] [--dry-run]
```

The diff below starts with an explicit H3 import from `nitro/h3`. The codemod does not change your existing H3 imports or install Nitro. To use the import shown here, follow the [Nuxt setup](/docs/getting-started/installation) for your version.

```diff [server/api/welcome.post.ts]
 import { createError, defineEventHandler, readBody } from 'nitro/h3'
+import { kv } from 'vite-hub/kv'
+import { useQueue } from 'vite-hub/queue'

 export default defineEventHandler(async (event) => {
   const body = await readBody<{ email?: unknown }>(event)
   const email = typeof body?.email === 'string' ? body.email.trim() : ''
   if (!email) throw createError({ status: 400, message: 'Email is required.' })
   const [queueError] = await useQueue('welcome').send({ email })
   if (queueError) throw queueError
   try {
     const [kvError] = await kv.set(`welcome:${email}`, 'queued')
     if (kvError) throw kvError
   } catch (error) {
     console.error('Could not save the welcome queue status.', error)
   }
   return { queued: true }
 })
```

The codemod reads the server directory of the app and of each local layer. It uses the helper list of [Nuxt server auto-imports](/docs/frameworks-hosts/nuxt-server-auto-imports). It joins a name with an existing import of the same entry, and it leaves a name that the file declares or imports.

It preserves names that Nuxt still auto-imports from your app, such as `db` re-exported by `server/utils/index.ts` or an entry in `nitro.imports`. The report lists them. If the app or one of its layers enables the ViteHub auto-imports and no option disables injection, the codemod leaves the files unchanged. If it cannot determine the settings or the source of a binding statically, it reports what to check instead of guessing.

The full `npx @vite-hub/codemods` migration runs it last, so it imports the names that the other codemods write. The report also names the files that use Nitro and H3 helpers, such as `defineEventHandler`, without an import. Import them as the Nuxt 5 build error lists.

## vite-hub-server

`vite-hub/server` exports Nitro 3's H3 API, so an app does not need a separate `h3` dependency. The codemod moves static imports and re-exports from `nitro/h3` to `vite-hub/server`. It also moves bare `h3` imports and re-exports when the app declares an H3 2-only dependency range. Otherwise, it lists the affected files for manual migration: check their APIs against Nitro 3's H3 before switching. The codemod preserves specifiers and quotes, and it does not change dynamic `import()` calls:

```bash [Terminal]
npx @vite-hub/codemods vite-hub-server [dir] [--dry-run]
```

```diff [server/api/health.get.ts]
-import { defineEventHandler } from "nitro/h3"
+import { defineEventHandler } from "vite-hub/server"
```

The codemod only rewrites files in the selected package, not in nested packages. Install a version of `vite-hub` that exports `vite-hub/server` before running it. If that path does not resolve, the codemod leaves your imports unchanged. It does not edit `package.json`. Remove `h3` only when no other code needs it.
