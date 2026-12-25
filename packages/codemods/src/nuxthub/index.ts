import { shellQuote } from "@vite-hub/internal/shell-quote"
import packageJson from "../../package.json" with { type: "json" }
import { detectNuxtModule, readDependencies } from "../shared/detect.ts"
import { readNuxtConfig } from "../shared/nuxt-config.ts"
import { nuxtServerLayout } from "../shared/nuxt-server-layout.ts"
import { allowsNuxt5 } from "../shared/nuxt-version.ts"
import { editPackageJson } from "../shared/package-json.ts"
import { appFeatures, editConfig, hasHubSetting, moduleName, readDatabaseOptions, readHub } from "./config.ts"
import { findLayerSchemas, movePostgresMigrations, moveSchema } from "./database.ts"
import { findRedisKVSource } from "./kv-env.ts"
import { rewriteSources } from "./sources.ts"
import { findNuxtHubModuleFollowUps } from "./modules.ts"
import { inspectPackageLayers } from "./package-layers.ts"
import { findGlobalH3Overrides } from "./overrides.ts"
import { findWranglerFile, planWrangler, readCloudflareResourceOptions } from "./wrangler.ts"

import type { NuxtConfigFile } from "../shared/nuxt-config.ts"
import type { Codemod, CodemodContext, CodemodResult, FileEdit, FollowUp } from "../types.ts"
import type { Dialect, HubDatabaseOptions } from "./config.ts"
import type { MigrationsMove, SchemaMove } from "./database.ts"

const drizzleRange = "1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"

function runner(installCommand: string): string {
  if (installCommand.startsWith("pnpm")) return "pnpm"
  if (installCommand.startsWith("yarn")) return "yarn"
  if (installCommand.startsWith("bun")) return "bunx"
  return "npx"
}

type DatabasePlan = HubDatabaseOptions & { dialect: Dialect }

function dataFollowUps(run: string, input: { database?: DatabasePlan, migrations?: MigrationsMove, d1: boolean, kv: boolean, blob: boolean, cloudflare: boolean, kvBinding: string }): FollowUp[] {
  const followUps: FollowUp[] = []
  if (input.database) {
    const postgres = input.database.dialect === "postgresql"
    if (postgres) {
      followUps.push(
        { message: "Before starting the ViteHub app, set vitehub: { database: { migrateOnStart: false } }. In each Nuxt environment override that sets vitehub.database to true, replace true with { migrateOnStart: false } as well. Keep startup migrations off until the dry run shows only new migrations." },
        { message: "Back up the existing database and stop the app. For local PGlite, use pgDump with NuxtHub's PGlite version on .data/db/pglite, include _hub_migrations, and restore into a fresh database at .vitehub/data/database/pglite. See https://pglite.dev/docs/upgrade." },
        ...(input.migrations?.followUps ?? []),
        { message: "Keep NuxtHub's migration files. The codemod only scans server/db/migrations/. Check hub.db.migrationsDirs, Nuxt layers, and hub:db:migrations:dirs hooks for additional history. Bring over the existing Postgres SQL with the names that _hub_migrations lists and preserve the Drizzle journal and snapshots in meta/. Reconcile these files in the migrations folder of your Database Definition without overwriting existing history. Move any leading -- nuxthub:no-transaction marker to the first line as -- vitehub:no-transaction. Do not write a baseline." },
        { message: `Run \`${run} vitehub database up\` to convert flat SQL files to migration folders. If the target already contains converted migration folders, back them up and keep them separate during conversion, then reconcile the converted history with them.` },
        { message: `ViteHub reads NuxtHub's _hub_migrations table and does not run the migrations that it lists again. Run \`${run} vitehub database migrate --dry-run\` and check that only new migrations are pending. Then run \`${run} vitehub database migrate\`.` },
      )
    }
    else followUps.push(
      { message: "Back up the existing database and stop the app. For local SQLite, copy NuxtHub's .data/db/sqlite.db to ViteHub's default location with `mkdir -p .vitehub/data/database && cp .data/db/sqlite.db .vitehub/data/database/sqlite.db`, together with its -wal and -shm files if they exist." },
      { message: `Create the migration baseline with \`${run} vitehub database generate --name baseline\`. It writes server/databases/default/migrations/. Do not copy NuxtHub's server/db/migrations/ there.` },
      { message: "Compare the baseline SQL with the existing tables, columns, indexes, and constraints. When they match, add IF NOT EXISTS to each CREATE statement in the baseline folder's migration.sql, for example `CREATE TABLE IF NOT EXISTS`. The baseline then changes nothing in the existing database and creates the schema in a new one. Keep the folder name and snapshot.json." },
      input.d1
        ? { message: `Run \`${run} nuxt build\`, then record the baseline on D1 with \`${run} wrangler d1 migrations apply <database-name> --remote --config .output/server/wrangler.json\`. Check first with \`migrations list\` that only the baseline is pending. For the local SQLite copy, run \`${run} vitehub database migrate\`.` }
        : { message: `Record the baseline with \`${run} vitehub database migrate\`. Run it a second time to check that it applies nothing.` },
    )
    if (input.database.migrationsDuringBuild && !input.d1) {
      followUps.push(postgres
        ? { message: `NuxtHub applied migrations during the build. After you verify the migration history, you can turn startup migrations back on for your Node server. On other hosts, run \`${run} vitehub database migrate\` before each deploy. See https://vitehub.dev/docs/database/migrations#migrate-when-the-server-starts.` }
        : { message: `NuxtHub applied migrations during the build. ViteHub does not migrate SQLite on its own. Run \`${run} vitehub database migrate\` before each deploy, or set vitehub: { database: { migrateOnStart: true } } for a Node server. See https://vitehub.dev/docs/database/migrations#migrate-when-the-server-starts.` })
    }
  }
  if (input.kv) {
    const base = input.cloudflare ? `.vitehub/data/kv-cloudflare/${input.kvBinding}` : ".vitehub/data/kv"
    const path = shellQuote(base)
    const copy = [
      'const fs=require("node:fs"), path=require("node:path"), dest=process.argv[1]; fs.mkdirSync(dest,{recursive:true});',
      String.raw`for(const entry of fs.readdirSync(".data/kv",{recursive:true,withFileTypes:true})){if(!entry.isFile()||/^\.unstorage-tmp-[\da-z-]+$/.test(entry.name))continue;`,
      'const src=path.join(entry.parentPath,entry.name);',
      String.raw`const name="key-"+path.relative(".data/kv",src).split(path.sep).join(":").replace(/[%:]/g,encodeURIComponent).replace(/\.\.$/,".%2E");`,
      'fs.copyFileSync(src,path.join(dest,name),fs.constants.COPYFILE_EXCL)}',
    ].join(" ")
    followUps.push({ message: `Copy the local KV data for ${input.cloudflare ? "Node development without a Cloudflare binding" : "the Node fs-lite driver"} with the app stopped: \`node -e '${copy}' ${path}\`. The copy does not overwrite existing keys.${input.cloudflare ? " Binding-backed development (for example workerd) reads the binding instead; import the keys into that development namespace with Wrangler. Repeat the copy if you change vitehub.kv.binding." : ""}` })
  }
  if (input.blob) {
    followUps.push({ message: `ViteHub stores Blob metadata in another format, so copy each local blob through the API. With the dev server running, run \`${run} vitehub blob put <pathname> .data/blob/<pathname> --content-type <type>\` for each file. Custom metadata is not copied.` })
  }
  return followUps
}

async function isLayer(cwd: string, config: NuxtConfigFile): Promise<boolean> {
  if (hasHubSetting(config.root) || (await readDependencies(cwd)).has(moduleName)) return false
  return (await readDependencies(cwd, ["peerDependencies"])).has(moduleName)
}

async function migrate({ cwd, dependencyRoot = cwd }: CodemodContext): Promise<CodemodResult> {
  const config = await readNuxtConfig(cwd)
  if (await isLayer(cwd, config)) {
    return {
      summary: `this folder is a Nuxt layer: ${moduleName} is only a peer dependency and ${config.fileName} has no hub key. Nothing changed.`,
      edits: [],
      followUps: [{ message: "Run the codemod in the app that extends this layer. Check its report for the layer's schema. The report lists NuxtHub imports in layers named by package. Check imports in layers named by relative path by hand." }],
      notes: [],
      nextSteps: [],
    }
  }
  const plan = readHub(config, await findRedisKVSource(cwd, config.fileName, config.code))
  const features = appFeatures(plan)
  const wranglerFile = findWranglerFile(cwd)
  const configResult = editConfig(config, plan, wranglerFile, await readCloudflareResourceOptions(cwd, wranglerFile, plan.bindings))
  const cloudflare = configResult.host === "cloudflare"
  const wrangler = await planWrangler(cwd, wranglerFile, features, cloudflare, plan.bindings, configResult.written)

  let schema: SchemaMove | undefined
  const database: DatabasePlan | undefined = features.database ? { dialect: features.database, ...readDatabaseOptions(config, features.database) } : undefined
  const packageLayers = await inspectPackageLayers(dependencyRoot, config, database)
  if (database) schema = await moveSchema(cwd, database.dialect, database)
  let migrations: MigrationsMove | undefined
  if (database?.dialect === "postgresql") migrations = await movePostgresMigrations(cwd, schema?.definition === true)
  const skip = new Set([config.fileName, ...(schema?.moved.values() ?? [])])
  const sources = await rewriteSources({ cwd, features, schema, skip, packageLayers: packageLayers.directories, layout: await nuxtServerLayout(cwd, config) })

  const enabled = (["database", "kv", "blob", "cache"] as const).filter(id => Boolean(features[id]))
  const packageResult = await editPackageJson(cwd, packageJson.version, {
    remove: [moduleName],
    add: ["vite-hub"],
    features: enabled,
    within: features.database ? { "drizzle-orm": drizzleRange, "drizzle-kit": drizzleRange } : undefined,
  })
  const run = runner(packageResult.installCommand)

  const databaseCodeFollowUps = database
    ? await findLayerSchemas(cwd, config, database.dialect, database.casing)
    : []

  const edits: FileEdit[] = [{ path: config.fileName, before: config.code, after: configResult.code }]
  if (packageResult.edit) edits.push(packageResult.edit)
  if (wrangler.edit) edits.push(wrangler.edit)
  edits.push(...(schema?.edits ?? []), ...(migrations?.edits ?? []), ...sources.edits)

  const notes = [
    await allowsNuxt5(cwd)
      ? "NuxtHub auto-imported kv, blob, db, and schema in server code. Nuxt 5 turns server auto-imports off, so the codemod imports them from vite-hub/* in each server file. Set experimental: { nitroAutoImports: true } in nuxt.config to auto-import them again."
      : "NuxtHub auto-imported kv, blob, db, and schema in server code. The codemod imports them from vite-hub/* in each server file, so the files keep working on Nuxt 5, which turns server auto-imports off.",
    database?.dialect === "postgresql"
      ? "Local data stays in .data/. ViteHub reads .vitehub/data/. See the follow-ups for how to transfer it."
      : "Local data stays in .data/. ViteHub reads .vitehub/data/. The follow-ups list the commands that copy it.",
  ]
  if (migrations?.moved) notes.push("NuxtHub's Postgres migrations moved to server/databases/default/migrations/ with the names that _hub_migrations lists. ViteHub writes new migrations there too and does not apply them during dev or build.")
  else if (database?.dialect === "sqlite") notes.push("NuxtHub's server/db/migrations/ stays in place for reference. ViteHub writes new migrations to server/databases/default/migrations/ and does not apply them during dev or build. Delete the old folder after the baseline.")
  if (features.cache) notes.push("Cached handlers come from Nitro and use the cache store of cache: true. In Nitro 3, import defineCachedHandler() (formerly cachedEventHandler()) and defineCachedFunction() from nitro/cache.")
  return {
    summary: `moved ${enabled.length ? enabled.join(", ") : "no features"} from hub to vitehub${configResult.host ? ` with host "${configResult.host}"` : ""}, rewrote ${sources.imports} import${sources.imports === 1 ? "" : "s"} and ${sources.calls} KV and Blob call${sources.calls === 1 ? "" : "s"}${schema?.moved.size ? `, and moved the schema to server/databases/default/` : ""}${migrations?.moved ? ` with ${migrations.files} Postgres migration${migrations.files === 1 ? "" : "s"}` : ""}.`,
    edits,
    requiresNitro3: true,
    followUps: [...configResult.followUps, ...await findGlobalH3Overrides(cwd), ...await findNuxtHubModuleFollowUps(cwd, config, dependencyRoot, database?.dialect === "postgresql"), ...wrangler.followUps, ...(schema?.followUps ?? []), ...databaseCodeFollowUps, ...packageLayers.followUps, ...sources.followUps, ...dataFollowUps(run, { database, migrations, d1: wrangler.d1, kv: features.kv && !configResult.redisKV, blob: features.blob, cloudflare, kvBinding: configResult.written.kv?.binding ?? "KV" })],
    notes,
    nextSteps: [
      `Run \`${packageResult.installCommand}\` to install ${packageResult.installs} and remove ${moduleName}.`,
      "Run `npx nuxi prepare`, then type-check the app.",
      `Run \`${run} nuxt build\` and \`${run} vitehub inspect output --json\` to check the resources and bindings.`,
    ],
  }
}

export const nuxthub: Codemod = {
  name: "nuxthub",
  description: "Move a Nuxt app from NuxtHub 0.10 (@nuxthub/core) to ViteHub KV, Blob, Database, and cache through vite-hub/nuxt.",
  usage: "[dir]",
  detect: ({ cwd }) => detectNuxtModule(cwd, moduleName, ["hub"]),
  run: migrate,
}
