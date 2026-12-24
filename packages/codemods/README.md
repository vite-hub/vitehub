# @vite-hub/codemods

[![npm version](https://img.shields.io/npm/v/@vite-hub/codemods)](https://npmx.dev/package/@vite-hub/codemods)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/codemods` moves an application to ViteHub. Each codemod edits the source files that it can change safely and ends with a report: the files it changed and a numbered list of manual follow-ups, with `file:line` where it applies.

The package requires Node.js 22.12 or newer. The migrated app needs Node.js 24.15 or newer for `vite-hub`, and the report says so when the shell runs an older Node.js. Read the [Codemods docs](https://vitehub.dev/docs/codemods) for a tutorial and what each codemod changes.

## Migrate an app

```sh
npx @vite-hub/codemods [dir] [--dry-run] [--nuxt-nightly]
```

The command finds every module in the app that a codemod supports and runs those codemods one after another, so each one sees the edits of the ones before it. `dir` is the application directory. It defaults to the current directory. `--dry-run` prints the combined edits as diffs and the report, and writes nothing.

The report lists, for each codemod, why it ran and what it did, then the files it changed, a numbered list of manual follow-ups with `file:line`, notes, and the commands to run next. A codemod that cannot migrate the app changes nothing and says why; the others still run.

The codemods that add `vite-hub/nuxt`, such as `nuxt-safe-runtime-config` and `nuxthub`, need Nitro 3, which runs on Nuxt 4.7 with the `nitro` package, or on Nuxt 5. The command reads the `nuxt` range in `package.json`, directly or through a pnpm `catalog:` in `pnpm-workspace.yaml`:

- Only Nuxt 5, such as `npm:nuxt-nightly@5x`: no change.
- Nuxt 4.7 and no earlier version, such as `^4.7.0` or `>=4.7.0 <6`: it adds `"nitro": "^3.0.261103-rc"` to `dependencies` when `package.json` does not list `nitro`, or replaces a `nitro` range outside `^3.0.261103-rc`, `^3.0.261211-rc`, and `^3.0.261221-rc`, such as `2.2.28`. The report notes the change.
- A range that allows a version before 4.7, such as `^4.2.0`: it stops before it writes anything, also with `--dry-run`, and exits with `1`. Upgrade with `pnpm add nuxt@^4.7.0 nitro`, or add `--nuxt-nightly` to set `"nuxt": "npm:nuxt-nightly@5x"` in `package.json` and migrate in the same run.

Each codemod also adds `vite-hub` and the packages of each ViteHub feature that it turns on to `package.json`, such as `@vite-hub/email` for `resend`, and `@vite-hub/schedule` and `@vite-hub/kv` for `nuxt-cron` on Node. Without them, the build stops with `VITE_HUB_R0136`. Run the install command that the report lists. The codemods do not change the Nuxt version without `--nuxt-nightly`, and do not install packages. Nuxt 5 stops auto-importing Nitro helpers such as `defineEventHandler` in server code. Set `experimental: { nitroAutoImports: true }` to keep them, or import them as the Nuxt 5 build error lists.

New feature packages use the app's existing `vite-hub` version, range, or matching ViteHub preview. If the codemod cannot match that dependency, it stops before writing the migration and asks you to update the `vite-hub` entry.

The migration uses a unique scratch directory and preserves existing `.vitehub-migrate` directories. If a codemod would edit a symbolic link or a file inside a linked directory, it stops without applying that codemod's edits. Running one codemod does the same. Replace the link with a local file or directory before retrying.

The command exits with `0` when every codemod completes, also when they report follow-ups, and when no codemod applies. A plain Vite or Node app needs no `nuxt.config`. It exits with `1` when a codemod could not migrate, when a codemod that adds `vite-hub/nuxt` finds a Nuxt version before 4.7 without `--nuxt-nightly`, when the folder has neither `package.json` nor `nuxt.config`, or when `nuxt.config` does not parse.

## Run one codemod

```sh
npx @vite-hub/codemods nuxt-safe-runtime-config [dir] [--dry-run] [--nuxt-nightly]
```

The command runs only the named codemod. Run it with `--help` to list the codemods. It exits with `1` when the codemod cannot migrate, for example when it cannot find or parse `nuxt.config`. It checks the Nuxt version the same way as the full migration, and `--nuxt-nightly` works the same way.

| Codemod | Moves |
| --- | --- |
| `nuxthub` | A Nuxt app from NuxtHub 0.10 (`@nuxthub/core`) to ViteHub KV, Blob, Database, and cache through `vite-hub/nuxt` |
| `nuxt-safe-runtime-config` | A Nuxt app from the `nuxt-safe-runtime-config` module to ViteHub Env through `vite-hub/nuxt` |
| `t3-env` | A Nuxt app from `@t3-oss/env-nuxt` `createEnv()` to ViteHub Env through `vite-hub/nuxt` |
| `resend` | `nuxt-resend` and Resend SDK `emails.send()` calls to ViteHub Email through `vite-hub/nuxt` |
| `nuxt-cron` | `nuxt-cron` jobs to ViteHub Schedule Definitions through `vite-hub/nuxt` |
| `nuxt-better-auth` | A Nuxt app from `@nuxtjs/better-auth` to ViteHub Auth through `vite-hub/nuxt`: `server/auth.ts`, `app/auth.client.ts`, and `definePageMeta({ auth })` |
| `docus` | A Docus site to `@vite-hub/docs`: the module, the site options, and the page frontmatter |
| `nuxt-content` | Nuxt Content collections in `content.config.ts` to ViteHub Content Sources through `vite-hub/nuxt` |
| `owner-plugins` | Owner Vite plugins, such as `hubKV()` from `@vite-hub/kv/vite`, in `vite.config.ts` to the matching `vitehub()` option, such as `vitehub({ kv })` |
| `primitives` | Renamed options and methods, and numeric durations in ViteHub calls. The report lists changes that need manual edits. |
| `nuxt-server-imports` | ViteHub server helpers, such as `kv` and `useAuth`, that Nuxt server files use as auto-imports, to explicit imports from `vite-hub/*`. |
| `vite-hub-server` | Imports from `h3` or `nitro/h3`, to `vite-hub/server`, in apps that depend on `vite-hub` |

## `nuxthub`

The codemod runs when `package.json` or `modules` lists `@nuxthub/core`, or when `nuxt.config` sets `hub`. It follows [Migrate from NuxtHub](https://vitehub.dev/docs/compare/nuxthub#migrate-from-nuxthub) and makes only the edits that keep the same behavior:

- `nuxt.config`: `'@nuxthub/core'` becomes `'vite-hub/nuxt'`, and `hub` becomes `vitehub` in place. `db: 'sqlite'` becomes `database: true`, and `kv`, `blob`, and `cache` stay `true`. The host comes from `nitro.preset`, then `cloudflare` when the app has a Wrangler config, then `node`. Driver options and other `hub` keys become follow-ups. A literal `hub` under a Nuxt environment key (`$production`, `$development`, `$test`, or a name of `$env`) becomes `vitehub` under the same key and keeps explicit `false` values. Follow-ups name environment-specific database options and dialects that differ from the shared Database Definition. They also flag environments where `kv: true` may have selected Redis. The codemod leaves a block alone and reports it if it cannot inspect it or cannot rule out overwriting existing `vitehub` settings. MySQL stops the codemod, because ViteHub does not support it.
- `package.json`: removes `@nuxthub/core` and adds `vite-hub`. With a database, it adds `@vite-hub/database` and brings `drizzle-orm` and `drizzle-kit` to at least `^1.0.0-rc.5`, the lowest version that `@vite-hub/database` accepts.
- Schema: moves `server/db/schema.ts`, `server/db/schema.<dialect>.ts`, or the `server/db/schema/` folder to `server/databases/default/`, and writes `server/databases/default/index.ts` with `defineDatabase({ schema })`. Like NuxtHub, it reads only the top-level files of the folder, and skips files for another dialect, such as `users.sqlite.ts` in a Postgres app. Static, dynamic, CommonJS, and type imports follow the moved files. An aggregate exports every schema file, including an existing index; the report asks you to check conflicting exports. Legacy `relations()` declarations and each `db.query` use become follow-ups: rewrite them with Drizzle 1.0's `defineRelations()`, pass them to the Database Definition, and update relational filters before running the app. A query with a `where` function gets its own follow-up, because Drizzle 1.0 reads `where` as an object.
- Database options: for Postgres, the Definition reads `POSTGRES_URL`, then `POSTGRESQL_URL`, then `DATABASE_URL`, as NuxtHub did. `connection.hyperdriveId` becomes `cloudflare.hyperdriveId`. `driver: 'd1-http'` becomes `cloudflare: { databaseId, http: true }`, and the report lists the `NUXT_HUB_CLOUDFLARE_*` variables to rename. The codemod moves a literal `migrationsSchema` to the Definition. For an environment variable or another expression, the report tells you to set the schema name as a string literal before running migrations. Drizzle 1.0 sets casing per table, so with `casing` the codemod declares each table, view, and schema with `snakeCase` or `camelCase` from `drizzle-orm/*-core`, such as `snakeCase.table()`, and passes the casing to `pgTableCreator()` and `sqliteTableCreator()`. Tables it cannot rewrite, such as files it did not move or re-exports, become follow-ups. `vitehub database up` keeps the column and constraint names of the old migrations, so the next `generate` writes no migration. Schema files in local layers (`layers/*` and relative `extends`) become follow-ups too.
- Postgres migrations: the codemod scans `server/db/migrations/` for the `postgresql/*.sql`, `*.postgresql.sql`, and dialect-less files that NuxtHub selects. It moves them to `server/databases/default/migrations/` with the names that `_hub_migrations` lists, without `.postgresql`. The Drizzle Kit 0.x journal and snapshots in `meta/` come along. A leading `-- nuxthub:no-transaction` comment becomes `-- vitehub:no-transaction` on the first line. Without a generated Definition, or when the target folder has files, the codemod lists the SQL and metadata it left in place. Check `hub.db.migrationsDirs`, layers, and migration-directory hooks for additional history and reconcile it in the target without overwriting existing migrations.
- Imports: `hub:db` and `@nuxthub/db` become `vite-hub/database`, which exports `db` and `schema`. `hub:kv` and `hub:blob` become `vite-hub/kv` and `vite-hub/blob`. `hub:db:schema` becomes a relative import of the moved schema.
- Auto-imports: NuxtHub auto-imported `kv`, `blob`, `db`, and `schema` in server code, and Nuxt 5 does not. Each server file that uses one of them without an import gets an import from `vite-hub/*`. A name that the app gives from `server/utils/` stays as it is.
- KV and Blob calls: tuple-returning methods such as `const x = await kv.get(k)` and `await blob.delete(p)` get a tuple and `if (error) throw error`, also for returns in async functions. NuxtHub's `kv.del()` and `blob.del()` become `delete()`, the only name in ViteHub. `kv.keys()` stays and becomes a follow-up that names `kv.list({ prefix })`. `blob.serve()` returns a Response unchanged; in an H3 handler the event argument becomes `event.req`. An unknown event or an unsupported use of a tuple becomes a follow-up with `file:line`.
- Wrangler config: the D1 `migrations_table: "_hub_migrations"` goes, because ViteHub must not reuse it. On Cloudflare, KV, cache, and Blob options keep the resource that matches the original binding or its `KV`, `CACHE`, or `BLOB` default. R2 options keep the bucket's jurisdiction too. Unrelated bindings stay in place. The report lists the matched entries to remove after checking the generated options, and the D1 options to set by hand.
- Modules that expect NuxtHub: ViteHub does not emulate NuxtHub's module APIs, so the codemod reports them as follow-ups and changes nothing. It finds the `hub:db:schema:extend`, `hub:db:migrations:dirs`, and `hub:db:queries:paths` hooks in `nuxt.config`, in the `modules/` folder, and in local layers (`layers/*` and relative `extends` paths), and points to `vitehub.databases` contributions or a custom migration. It also reports `studio.media.external` of nuxt-studio, and each installed dependency whose `package.json` lists `@nuxthub/core` in `peerDependencies` or `dependencies`, such as `@evlog/nuxthub`.
- Layers that `extends` names by package, such as `extends: ['@acme/layer']`: the codemod resolves the installed package entry as Nuxt does. It can also find layers in an uninstalled pnpm, npm, or Yarn workspace. It does not run the layer config or edit the layer. The report lists the layer's `server/db/` schema and the locations of its NuxtHub imports. It asks you to check inherited database options when needed. A package entry that cannot be resolved becomes a follow-up too.
- A layer's own folder: when `package.json` lists `@nuxthub/core` only in `peerDependencies` and `nuxt.config` has no `hub` key at the root or in a supported environment block, the codemod treats the folder as a Nuxt layer and changes nothing. Run it in the app that extends the layer, which owns the host and the Database dialect. Check the app's report for the layer's schema. The report lists NuxtHub imports in layers named by package; check imports in layers named by relative path by hand.

The codemod does not move local data or baseline the database. For SQLite and D1, follow the report to copy local SQLite data, run `vitehub database generate --name baseline`, review its `migration.sql`, and keep `snapshot.json`. For local PGlite, use `pgDump` with NuxtHub's PGlite version, keep `_hub_migrations` in the dump, and restore into a fresh `.vitehub/data/database/pglite` database. For Postgres, do not write a baseline: after reconciling the existing migration files, run `vitehub database up`, then verify with `vitehub database migrate --dry-run` that only new migrations are pending before applying any. ViteHub reads `_hub_migrations` and skips the migrations it lists. The report also explains how to copy `.data/kv` and use `vitehub blob put` for each blob. Node uses `.vitehub/data/kv`; Cloudflare on the Node development runner uses `.vitehub/data/kv-cloudflare/<binding>`. Binding-backed development reads its namespace instead. Calls to the removed `hubBlob()`, `hubKV()`, `hubDatabase()`, and `hubAI()` helpers also become follow-ups.

## `nuxt-safe-runtime-config`

The `.env.example` migration requires `vite-hub` in the range `>=0.5.1 <1`. The codemod reads a `catalog:` version from `pnpm-workspace.yaml` and an `npm:vite-hub@` alias. If the declared range allows an unsupported release, it stops without writing files. Update the range in `package.json`, then run the codemod again. If the codemod cannot read the declaration, such as `workspace:*`, `link:`, `file:`, a pkg.pr.new URL, or `latest`, it keeps it and lists a follow-up.

The codemod reads one of the two schema sources of the module:

- `safeRuntimeConfig.envSchema` points at a `.env.example` with `@env-spec` annotations. The codemod replaces it with `envSchema(new URL("./.env.example", import.meta.url), { prefix: "NUXT_" })` from `vite-hub/env/vite`. With the `NUXT_` prefix, `NUXT_PUBLIC_*` keys become Public Env and other `NUXT_*` keys become Server Env, with the same names and variables. Server `paths` stay the same. Public Env is flat, so a nested public path falls back to its flat name.
- `safeRuntimeConfig.$schema` is a Valibot, Zod 3, Zod 4, or ArkType schema, inline or in a module. For Zod 4 before 4.2, the codemod calls `toJSONSchema()` from the app's own Zod. It converts the schema to JSON Schema and writes `env()`, `env.number()`, `env.boolean()`, and `env.enum()` declarations under `vitehub.env`. Each declaration reads its `NUXT_*` variable with `env.source()`. `process.env.NAME || fallback` reads `NAME` with `env.source()` and keeps `fallback` as default (Env treats empty variables as unset, matching `||`). Literal `runtimeConfig` values, including empty strings, become defaults. The codemod validates each default against its field schema using the source module's input coercion and drops rejected defaults when validation is fatal (so Env requires the variable); nonfatal `onError` modes keep them. Checks follow the installed module version (pre-0.4.0 checks at build unless `validateAtRuntime: true`; 0.4.0+ also checks at server startup unless `validateAtRuntime: false`). Keys under `runtimeConfig.public` become Public Env, and credential-like server names get `secret: true`.

Env options cannot hold every schema rule, such as `v.minLength(16)`, `z.url()`, or `v.transform()`, or the shape of a JSON array. For these fields the codemod writes `server/env.schema.ts`, or `server/runtime-config.schema.ts` when the first file exists. The module exports the schema of each field: `.entries.x` for Valibot, `.shape.x` for Zod, and `.get("x")` for ArkType. It imports a `$schema` module. It moves an inline `$schema` and its imports into the module, unless the schema uses other `nuxt.config` bindings. The codemod runs each export on the loaded schema before it writes it. A server field reads its export with `env.schemaFrom()`: `env({ schema })` when the schema takes a string, and `env.json(schema)` when it takes a number, boolean, or array. A public field imports its export into `nuxt.config`, and Env runs it during the build. The codemod lists public ArkType rules as follow-ups. Env stops the app when a schema fails, so the codemod writes the module only when `nuxt-safe-runtime-config` did the same: `onError: 'throw'` with build or runtime validation on. With `onError: 'warn'` or `'ignore'`, the rules become follow-ups. Keep the `$schema` file and its schema library.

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

When `safeRuntimeConfig` declares neither and the app has no layers, the module validates nothing, so the codemod removes it from `modules`, `nuxt.config`, and `package.json`. It stops instead when code still calls `useSafeRuntimeConfig()`. Schema-free removal also stops when the config extends layers, uses a root spread, or has automatic `layers/` directories: inherited schemas and composable calls are unknown. Review those layers and remove the module by hand, or declare the schema in the app config before retrying.

In both cases the codemod replaces `'nuxt-safe-runtime-config'` with `'vite-hub/nuxt'` in `modules`, removes `safeRuntimeConfig` and the migrated `runtimeConfig` keys, sets `vitehub.host`, and swaps the package in `package.json`. It rewrites `useSafeRuntimeConfig()` to `useServerEnv()` from `vite-hub/env` in server files and to `usePublicEnv()` from `#vitehub/env/public` in app files.

An existing `modules` property must be an array literal. If it is an expression such as `buildModules()`, or a root spread could supply an inherited list, the codemod stops without writing files; make the list explicit before retrying. A dynamic `nitro.preset` also stops the codemod unless a ViteHub host is already explicit; use a string literal or set `vitehub.host` before retrying. Consumed local layers inside the app are included in call-site migration. Local layers outside the app directory are left unchanged and named in the report for manual migration before using the migrated app.

A standalone Nitro app that declares an unsupported Nitro version, directly or through an npm alias, stops with `CODEMODS_NITRO_UNSUPPORTED`. Keep `nuxt-safe-runtime-config/nitro` until the app runs on Nitro 3. If the diagnostic reports two Nitro packages, keep only the one the app uses before retrying.

A Nitro 3 app without `nuxt.config` that uses `nuxt-safe-runtime-config/nitro` gets the same `$schema` migration. The codemod writes `vite.config.ts` with `vitehub({ env })` before `nitro()` from `nitro/vite`, or inserts `vitehub()` before an inline `nitro()` call in an existing `vite.config`. Other Nitro options stay in `nitro.config`. All fields become Server Env and read their `NITRO_*` variable. A mapped string `preset` becomes `host`; without a config preset, ViteHub detects the host at build time. The codemod rewrites `useRuntimeConfig()` reads of migrated keys and reports indirect references, whole reads of partly migrated groups, and destructuring that mixes a secret with other keys. It adds `vite-hub` and `vite` and rewrites plain `nitro dev` and `nitro build` scripts.

The Nitro migration stops without editing files if it cannot identify the Vite plugins or Nitro module list, if Vite overrides `runtimeConfig`, `safeRuntimeConfig`, or `modules`, if a Nitro script needs manual conversion, if the app uses `envSchema`, or if `vite.config` already calls `vitehub()`.

The report lists what Env cannot express and what the codemod could not rewrite: rules that no schema module keeps, unions of input types, unsupported defaults, non-empty secret defaults omitted from Env declarations, secret reads that need `.unseal()`, reads that pass the config object on, `useRuntimeConfig()` reads of migrated keys, template reads, and ESLint rules of the module. Zod 3 input coercion is reported because Env accepts different inputs. Unsupported Zod 3 wrappers, including `.catch()` fallbacks, stay in `runtimeConfig` for manual migration. Public Env values are fixed when you build, while Nuxt applied `NUXT_PUBLIC_*` overrides when the server started.

[`examples/nuxt-safe-runtime-config`](./examples/nuxt-safe-runtime-config) is a Nuxt app that uses the module. The end-to-end test builds and starts it, migrates a copy, type-checks and builds the copy with `vite-hub/nuxt`, and compares the typed values that one server route returns:

```sh
corepack pnpm exec vp run codemods:e2e
```

## `t3-env`

The codemod finds the file that calls `createEnv()` from `@t3-oss/env-nuxt`, loads its Valibot, Zod 3, Zod 4, or ArkType schemas without validating the current environment, and declares one value per variable under `vitehub.env`. Each declaration reads the original variable with `env.source()`. `DATABASE_URL` becomes `useServerEnv().databaseUrl`, and `NUXT_PUBLIC_SITE_URL` becomes `usePublicEnv().siteUrl`. Credential-like server names become `secret: true`.

It rewrites `env.KEY` reads in files that import the env module, through relative paths or the `~`, `~~`, `@`, `@@`, `#shared`, and `#server` aliases. Server reads become `useServerEnv().key`, with `.unseal()` on required secrets and `?.unseal()` on optional secrets so the code keeps the raw string or `undefined`, and public reads become `usePublicEnv().key`. It removes the `import './env'` that validated the env module from `nuxt.config`.

When no file imports the env module after the rewrite, the codemod deletes it and removes `@t3-oss/env-nuxt`. A file that runs outside Nuxt, such as `drizzle.config.ts`, keeps both, and the report names it. The report also lists what Env does not keep: formats, lengths, patterns, transforms, unions, server reads in browser code, template reads, and `createEnv()` options such as `skipValidation`.

The migration copies the schema's value shape. Parser behavior needs manual review. The report always asks you to check every migrated variable with missing and invalid values. Coercion, catch fallbacks, refinements, and transforms need manual review, including wrappers that the codemod does not recognize. For example, `z.coerce.boolean()` turns `"false"` into `true`, while `env.boolean()` returns `false`; schema `catch()` fallbacks on invalid values are not kept. Keep equivalent parsing and fallback handling where code reads the value.

## `resend`

The codemod rewrites `emails.send()` on `useResend()` clients of `nuxt-resend` and on `new Resend()` clients in server code to `email.send()` from `vite-hub/email`. It renames `reply_to` to `replyTo` and turns `const { data, error } = await ...send()` into `const [error, data] = await email.send()`. It replaces `nuxt-resend` with `vite-hub/nuxt` and sets `vitehub.email` to the Resend driver. The API key is Secret Env read from `NUXT_RESEND_API_KEY`, or from the variables that `runtimeConfig.resend.apiKey` and `new Resend()` read.

Code that checks `runtimeConfig.resend.apiKey` keeps working: the codemod preserves existing runtime config and declares the module's key when it removes `nuxt-resend`, even when it cannot detect readers. Dynamic runtime config needs a manual declaration. Credential inference follows global Env reads and proven runtime-config bindings; unknown sources need manual migration. `nuxt-resend` stays while a `useResend()` call is left that the codemod does not rewrite, such as a class field, and the `resend` package stays while code uses `batch`, contacts, audiences, or CommonJS imports. The report lists literal or dynamic API keys to move to Env, clients with different credential sources, `react` payloads, fields outside the portable Email message, and results that code reads in another shape. All migrated sends share one Email credential. Check that the sources refer to the same account; keep clients with different credentials on the SDK or configure them separately by hand. In `vite dev`, Email keeps messages in the development outbox unless `vitehub.email.remote` is `true`.

## `nuxt-cron`

The codemod moves each `defineCronHandler()` job from `server/<jobsDir>` to `server/schedules/<name>.ts` as a `defineSchedule()` Definition, and drops a `.cron` suffix from the name. Presets such as `daily` become five-field cron strings, and functions that return a literal cron keep it. On Node, it sets `vitehub.schedule.runtime.driver` to `process`, so the Process Runtime runs the jobs in the server process as `nuxt-cron` did, and `timeZone` stays. On other hosts, it sets `vitehub.schedule: true`: the host runs each Schedule from its own cron in UTC, and the codemod drops `timeZone` and reports it.

Jobs with six-field crons, computed times or time zones, or a shape the codemod cannot read stay with `nuxt-cron`, which stays installed, and the report says why. A computed module time zone keeps each job that does not override it with a literal. The report also lists `runOnInit`, which Schedule does not have.

Jobs that map to the same Schedule name all stay unchanged, including names from existing files with another source extension or an `index` file. Configuration and module options must be object literals with explicit, unique property names. Opaque option objects, spreads, dynamic keys, or accessors stop the migration without edits; jobs with such options stay with `nuxt-cron`. Inline `vite-hub/nuxt` options take precedence over root `vitehub` options. Existing root or inline Schedule options require a manual migration; the codemod stops without edits. It also stops when the effective host or jobs directory is computed, or the host is `deno`, whose Nuxt integration cannot provide Schedule. On Node it enables KV when absent, and stops if KV is explicitly disabled: configure a default KV store before retrying.

## `nuxt-better-auth`

The codemod moves a Nuxt app from `@nuxtjs/better-auth` to ViteHub Auth. It reads the app and its local layers (`layers/*` and relative `extends` paths):

- `server/auth.config.ts` becomes `server/auth.ts`, and `defineServerAuth()` becomes `defineAuth()` from `vite-hub/auth`. The Better Auth options stay. In a callback, `requestOrigin` stays and `runtimeConfig` becomes `useRuntimeConfig()` from `nitro/runtime-config`. When the app has a Database, or a NuxtHub one, the codemod adds `database: authDatabase()`.
- `app/auth.config.ts` becomes `app/auth.client.ts`, and `defineClientAuth()` becomes `defineAuthClient()` from `vite-hub/auth/vue`. A config without options goes away.
- A supported route rule with `auth` becomes `definePageMeta({ auth })` on each page it matches. A page that sets supported `auth` meta keeps it. Signed-in API rules become `access.routes` entries. Exact public exceptions and the Auth endpoints stay outside the generated API guard.
- `auth.redirects.login` and `auth.redirects.guest` become `access.signIn` and `access.afterSignIn` in `server/auth.ts`.
- In server code, `serverAuth(event)` becomes `useAuth(event)` and `requireUserSession(event)` becomes `requireAuth(event)`. Optional session reads use Better Auth's `getSession()` and forward its session cookies.
- `package.json` loses `@nuxtjs/better-auth` and gets `vite-hub`, `@vite-hub/auth`, and `better-auth` `^1.7.15`.

The codemod stops without editing Auth when it cannot preserve the source policy. For example, it stops on user-field checks, overlapping page rules, path-dependent page rules, guest-only API rules, and computed route redirects. It checks nested local layers, and a layer that `extends` names by package: it resolves the package as Nuxt does and stops only when that layer holds Auth settings or code that the migration changes, because it edits no file of such a layer. It stops for a Nuxt environment override such as `$production` or `$env` only when the override sets `auth`, `modules`, `vitehub`, `extends`, an `auth` route rule, or custom directories or hooks. It also stops for `extends` overrides and for `extends` entries it cannot find on disk. When it stops, the error lists every blocker it found. It also stops when ViteHub Auth is disabled or the source configs cannot move to Definitions that ViteHub can load.

The report lists manual changes for `requireUserSession()` with options, client composables such as `useSignIn()` and `fetchSession()`, unsupported module options and helpers, `#nuxt-better-auth` types, and `NUXT_BETTER_AUTH_SECRET` in env files.

```sh
npx @vite-hub/codemods nuxt-better-auth [dir] [--dry-run]
```

## `docus`

The codemod moves a site that extends the `docus` layer to `@vite-hub/docs`:

- `extends: ['docus']` goes, and `@vite-hub/docs/nuxt` joins `modules`. `site.name`, `site.url`, `llms.domain`, and the app config `seo`, `github`, and `socials` become `docs.site`, `docs.github`, and `docs.socials`.
- Files in `content/` lose the `1.` order prefix of Nuxt Content, and the order goes to `navigation.order`, or `order` in the folder's `.navigation.yml`. Page URLs stay the same.
- Frontmatter keeps only the fields that `@vite-hub/docs` reads, because another field fails its build. `seo.ogImage` becomes `seo.image`, `navigation.icon` becomes `icon`, and a page without `title` takes its first `# Heading`. `::callout` becomes `::note`.
- `package.json` loses `docus`, `@nuxt/content`, and `better-sqlite3`, and gets `@vite-hub/docs` and its peers.

The report lists what it does not move: Nuxt UI page components in Markdown, such as `::u-page-hero`, Vue components in `components/content/`, frontmatter fields such as `links`, and the app config keys and Docus module options without an equivalent.

The codemod stops without changing files if a destination is occupied, custom collections or extra Markdown could change the published pages, or it cannot preserve routes, local Markdown file links, or computed settings. Resolve the reported issue before migrating.

```sh
npx @vite-hub/codemods docus [dir] [--dry-run]
```

## `nuxt-content`

The codemod moves the collections of `content.config.ts` to `server/content.ts`. Each collection becomes a `glob()` Source with the same files and paths, and a `schema` goes through `contentSource()`. `source.prefix` and `source.exclude` keep their paths. `z` from `@nuxt/content` becomes `z` from `zod`. Content serves the Sources with `access: 'public'`, as Nuxt Content did. `@nuxt/content` becomes `vite-hub/nuxt`, and `package.json` gets `vite-hub` and `@vite-hub/content`.

The report lists `queryCollection()` reads and `<ContentRenderer>`, because ViteHub Content reads with `content.get(path)` and `content.list()`. It also flags data collections, which need the `json()` or `yaml()` plugin, and the `content` options of `nuxt.config`. The codemod stops without changing files if any collection has a Source or schema it cannot translate safely, such as a remote `source.repository`, an exclusion it cannot rebase, or a schema that refers to a local declaration. A Docus site moves with `docus` instead.

```sh
npx @vite-hub/codemods nuxt-content [dir] [--dry-run]
```

## `owner-plugins`

An app turns on a feature only through `vitehub()`. Doctor rule `VHUB0040` reports an owner plugin, such as `hubKV()`, in the Vite config of an app that depends on `vite-hub`. This codemod moves it:

- `hubKV({ driver: 'redis' })` becomes `kv: { driver: 'redis' }`, and `hubQueue()` becomes `queue: true`. `hubI18n()` becomes `i18n: {}`. `hubEnv()` without options and plugins that `vitehub()` adds when the package is installed, such as `hubContent()`, go away.
- It adds the options to a `vitehub()` call that is already in `plugins`. If there is none, the first moved plugin becomes `vitehub({ ... })` and the codemod imports `vitehub` from `vite-hub` and adds `vite-hub` to `package.json`.
- The report lists each plugin that it cannot move: a plugin with a second argument or a spread, a plugin inside another call, a `true`-or-`false` option such as `auth` that gets an object, a key that `vitehub()` already sets, and owner plugins in `vite.plugins` of `nuxt.config`.

```sh
npx @vite-hub/codemods owner-plugins [dir] [--dry-run]
```

## `primitives`

Run this codemod in an app that depends on `vite-hub` or a package under `@vite-hub/*`. It updates known option and method names and converts numeric duration literals to strings with units. For example, it changes `handler` to `run` in `defineQueue()`.

When an API has no automatic replacement, such as `createShellRuntime`, the codemod leaves the call in place and reports its file and line.

```sh
npx @vite-hub/codemods primitives [dir] [--dry-run]
```

## `nuxt-server-imports`

On Nuxt 5, `vite-hub/nuxt` auto-imports its server helpers only when the app sets `experimental.nitroAutoImports: true` or `nitroLegacy`. This codemod adds an explicit import to each Nuxt server file that uses a ViteHub helper without one.

The diff below starts with an explicit H3 import from `nitro/h3`. The codemod does not change your existing H3 imports or install Nitro. To use the import shown here, follow the [Nuxt setup](https://vitehub.dev/docs/getting-started/installation) for your version.

```diff [server/api/welcome.post.ts]
 import { defineEventHandler, readBody } from "vite-hub/server"
+import { kv } from "vite-hub/kv"
+import { useQueue } from "vite-hub/queue"

 export default defineEventHandler(async (event) => {
   const { email } = await readBody<{ email: string }>(event)
   const [error] = await useQueue("welcome").send({ email })
```

- It reads the server directory (`serverDir`) of the app and of each local layer, and the helper list of `vite-hub/nuxt`.
- It joins a name with an existing value import of the same `vite-hub/*` entry. It leaves a name that the file declares or imports.
- It preserves app-owned server auto-imports, including utility re-exports and names set in `nitro.imports`. The report lists the preserved names.
- It leaves files alone when Nuxt still injects the ViteHub helpers. If it cannot resolve the effective config or an auto-import source statically, it reports what to check instead of guessing.
- The report names the files that still use Nitro and H3 helpers, such as `defineEventHandler`, without an import. The Nuxt 5 build error lists their import paths.

The full migration runs `nuxt-server-imports` just before `vite-hub-server`. If earlier codemods changed files, it scans them again for helpers that now need imports, such as `useAuth` from `nuxt-better-auth`.

## `vite-hub-server`

`vite-hub/server` exports Nitro 3's H3 API, so an app does not need a separate `h3` dependency. The codemod moves static imports and re-exports from `nitro/h3` to `vite-hub/server`. It also moves bare `h3` imports and re-exports when the app declares an H3 2-only dependency range. Otherwise, it lists the affected files for manual migration: check their APIs against Nitro 3's H3 before switching. The codemod preserves specifiers and quotes, and it does not change dynamic `import()` calls:

```sh
npx @vite-hub/codemods vite-hub-server [dir] [--dry-run]
```

```diff [server/api/health.get.ts]
-import { defineEventHandler } from "nitro/h3"
+import { defineEventHandler } from "vite-hub/server"
```

The codemod only rewrites files in the selected package, not in nested packages. Install a version of `vite-hub` that exports `vite-hub/server` before running it. If that path does not resolve, the codemod leaves your imports unchanged. It does not edit `package.json`. Remove `h3` only when no other code needs it.

## Check real apps

`test/real-world/projects.json` pins open source Nuxt apps that use the supported modules. The runner clones each app outside the repository, installs it when its codemod loads app code, runs the migration, and checks which codemods ran and what the report says:

```sh
corepack pnpm exec vp run -t @vite-hub/codemods#build
node packages/codemods/test/real-world/run.mjs [--build] [id...]
```

With `--build`, it also moves each app that has a `build` entry to Nuxt 5 nightly with the local `vite-hub` checkout, builds it, starts the server, and checks the probes. Set `VITEHUB_REAL_WORLD_DIR` to choose where the apps go.

## Add a codemod

A codemod is a `Codemod` object with a `name`, a one-line `description`, a `detect()` function that tells whether the app uses what it migrates, and a `run()` function that returns planned edits and follow-ups. `run()` must not write files; the runner writes them, or prints them in a dry run. Add the codemod to `src/registry.ts`; the order there is the order in which the migration runs codemods. Shared `nuxt.config` and `package.json` helpers live in `src/shared`.

```ts
import { runCodemod, formatReport } from "@vite-hub/codemods"

const run = await runCodemod("nuxt-safe-runtime-config", { cwd: "./app", dryRun: true })
console.log(formatReport(run))
```
