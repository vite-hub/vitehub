# @vite-hub/codemods

[![npm version](https://img.shields.io/npm/v/@vite-hub/codemods)](https://npmx.dev/package/@vite-hub/codemods)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/codemods` moves an application to ViteHub. Each codemod edits the source files that it can change safely and ends with a report: the files it changed and a numbered list of manual follow-ups, with `file:line` where it applies.

The package requires Node.js 22.12 or newer. The migrated app needs Node.js 24.15 or newer for `vite-hub`, and the report says so when the shell runs an older Node.js.

## Migrate an app

```sh
npx @vite-hub/codemods [dir] [--dry-run] [--nuxt-nightly]
```

Run one codemod by name:

```sh
npx @vite-hub/codemods nuxt-safe-runtime-config [dir] [--dry-run] [--nuxt-nightly]
```

## User reference

- [Migrate an app with codemods](https://vitehub.dev/docs/codemods/get-started) for the workflow and report format.
- [Codemods reference](https://vitehub.dev/docs/codemods/reference) for CLI arguments, exit codes, Nuxt 4.7 / Nitro 3 checks, symlink safety, scratch directories, the Node API (`runMigration`, `runCodemod`, `formatReport`), adding a codemod, and `test/real-world/run.mjs`.
- [Move from a Nuxt module](https://vitehub.dev/docs/codemods/nuxt-modules) for `nuxt-safe-runtime-config`, `t3-env`, `resend`, `nuxt-cron`, `nuxt-better-auth`, `docus`, `nuxt-content`, `nuxt-server-imports`, and `vite-hub-server`.
- [Migrate from NuxtHub](https://vitehub.dev/docs/compare/nuxthub#migrate-from-nuxthub) for `nuxthub`.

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

## `owner-plugins`

An app turns on a feature only through `vitehub()`. Doctor rule `VHUB0040` reports an owner plugin, such as `hubKV()`, in the Vite config of an app that depends on `vite-hub`. This codemod moves it:

- `hubKV({ driver: 'redis' })` becomes `kv: { driver: 'redis' }`, and `hubQueue()` becomes `queue: true`. `hubI18n()` becomes `i18n: {}`. `hubEnv()` without options and plugins that `vitehub()` adds when the package is installed, such as `hubContent()`, go away.
- It adds the options to a `vitehub()` call that is already in `plugins`. If there is none, the first moved plugin becomes `vitehub({ ... })` and the codemod imports `vitehub` from `vite-hub` and adds `vite-hub` to `package.json`.
- The report lists each plugin that it cannot move: a plugin with a second argument or a spread, a plugin inside another call, a `true`-or-`false` option such as `auth` that gets an object, a key that `vitehub()` already sets, and owner plugins in `vite.plugins` of `nuxt.config`.

## `primitives`

Run this codemod in an app that depends on `vite-hub` or a package under `@vite-hub/*`. It updates known option and method names and converts numeric duration literals to strings with units. For example, it changes `handler` to `run` in `defineQueue()`.

When an API has no automatic replacement, such as `createShellRuntime`, the codemod leaves the call in place and reports its file and line.

## Codemod contracts not in the user guide

- **`nuxthub`**: The host comes from `nitro.preset`, then `cloudflare` when the app has a Wrangler config, then `node`. Brings `drizzle-orm` and `drizzle-kit` to at least `^1.0.0-rc.5`. Moves a literal `hub` under `$production`, `$development`, `$test`, or `$env` to `vitehub` while keeping explicit `false` values, and leaves a block alone when it cannot rule out overwriting existing `vitehub` settings. An existing `modules` property must be an array literal. Reads only top-level files of `server/db/schema/` (skipping other dialects, re-exporting every schema file in an aggregate, and moving `drizzle-orm/*-core` and `hub.db.migrationsDirs`). For Postgres, reads `POSTGRES_URL`, then `POSTGRESQL_URL`, then `DATABASE_URL`; `driver: 'd1-http'` becomes `cloudflare: { databaseId, http: true }`. Passes `casing` to `pgTableCreator()` and `sqliteTableCreator()`, leaves `kv.keys()` in place and reports a follow-up that names `kv.list({ prefix })`, returns `blob.serve()` unchanged (in an H3 handler its event argument becomes `event.req`), rewrites `hub:db` and `@nuxthub/db` imports to `vite-hub/database`, keeps R2 bucket jurisdiction, and removes `migrations_table: "_hub_migrations"` from Wrangler config. Flags `hubBlob()`, `hubKV()`, `hubDatabase()`, `hubAI()`, `hub:db:schema:extend`, `hub:db:migrations:dirs`, `hub:db:queries:paths`, and installed packages depending on `@nuxthub/core`. Resolves package layers in `extends` without editing them; treats a folder with `@nuxthub/core` only in `peerDependencies` and no `hub` config as a Nuxt layer and changes nothing; run it in the app that extends the layer. The codemod does not move local data or baseline the database.
- **`nuxt-safe-runtime-config`**: Public Env is flat, so a nested public path falls back to its flat name. For Zod 4 before 4.2, calls `toJSONSchema()` from the app's own Zod. `process.env.NAME || fallback` reads `NAME` with `env.source()` and keeps `fallback` as default. Writes `server/runtime-config.schema.ts` when `server/env.schema.ts` already exists, exporting `.entries.x` (Valibot), `.shape.x` (Zod), and `.get("x")` (ArkType), unless an inline `$schema` uses other `nuxt.config` bindings. Zod 3 input coercion is reported and unsupported Zod 3 wrappers (including `.catch()` fallbacks) stay in `runtimeConfig`. Consumed local layers inside the app are included in call-site migration; local layers outside the app directory are left unchanged and named in the report. [`examples/nuxt-safe-runtime-config`](./examples/nuxt-safe-runtime-config) is verified end-to-end with `corepack pnpm exec vp run codemods:e2e`.
- **`t3-env`**: Removes `import './env'` from `nuxt.config`. The report lists server reads in browser code, template reads, and `createEnv()` options such as `skipValidation`.
- **`resend`**: Preserves existing `runtimeConfig.resend.apiKey` and declares the module's key when removing `nuxt-resend`, even when it cannot detect readers; dynamic runtime config needs a manual declaration. Credential inference follows global Env reads and proven runtime-config bindings.
- **`nuxt-cron`**: Functions that return a literal cron keep it; a computed module time zone keeps each job that does not override it with a literal. Inline `vite-hub/nuxt` options take precedence over root `vitehub` options. On Node it enables KV when absent.
- **`nuxt-better-auth`**: In a callback, `requestOrigin` stays and `runtimeConfig` becomes `useRuntimeConfig()` from `nitro/runtime-config`. Renames `defineClientAuth()` to `defineAuthClient()`, adds `better-auth` `^1.7.15` to `package.json`, removes an empty `app/auth.config.ts`, stops on path-dependent page rules and computed route redirects, and lists `#nuxt-better-auth` types as follow-ups.
- **`docus`**: Removes `docus`, `@nuxt/content`, and `better-sqlite3`; moves `site.*`, `llms.domain`, and app config `seo`, `github`, and `socials` into `docs.site`, `docs.github`, and `docs.socials` (reporting `studio.media.external` as a follow-up), and turns `navigation.icon` into `icon` and `::callout` into `::note`.
- **`nuxt-content`**: Wraps a collection `schema` with `contentSource()`, keeps `source.prefix` and `source.exclude`, moves `z` from `@nuxt/content` to `zod`, flags data collections for `json()` or `yaml()`, and stops on remote `source.repository`, un-rebasable exclusions, or schemas referring to local declarations.
- **`nuxt-server-imports`**: Runs just before `vite-hub-server` in a full migration and re-scans files changed by earlier codemods.
- **`Codemod` interface**: Each codemod exports `{ name, description, detect(), run() }`, where `detect()` reports whether the app uses what the codemod migrates.

A plain Vite or Node app needs no `nuxt.config`. Read the [Codemods docs](https://vitehub.dev/docs/codemods).
