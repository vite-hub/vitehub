import { getHostingProvider } from "@vite-hub/internal/hosting"
import { join, relative, resolve } from "pathe"

import { resolveConfigValue } from "../config-value.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { readPostgresEnvKey } from "../runtime/postgres-env.ts"

import type { ResolvedDBViteConfig, ResolvedDrizzleDatabaseConfig } from "../types.ts"

/** The Nitro surface that `migrateOnDeploy` reads and changes. */
export interface MigrateOnDeployNitro {
  hooks: {
    afterEach?(callback: (event: { name: string }) => void): void
    hook(name: "build:before", callback: () => void): void
    hook(name: "compiled", callback: () => Promise<void>): void
  }
  options: { cloudflare?: { deployConfig?: boolean, wrangler?: unknown }, commands?: Record<string, unknown>, dev?: boolean, output: { dir?: string, serverDir: string }, preset?: string }
}

export interface MigrateOnDeployTarget {
  /** The D1 bindings whose migrations the build copies into the server output. */
  bindings: readonly string[]
  config: ResolvedDBViteConfig | undefined
  discovery?: boolean
  missingD1Ids?: readonly string[]
}

function postgresDatabases(config: ResolvedDBViteConfig | undefined): ResolvedDrizzleDatabaseConfig[] {
  return config ? config.databaseNames.map(name => config.databases[name]!).filter(database => database.dialect === "postgresql") : []
}

function assertMigrateOnDeploySupported(config: ResolvedDBViteConfig | undefined, provider: "cloudflare" | "vercel"): void {
  if (!config) return
  for (const name of config.databaseNames) {
    const database = config.databases[name]!
    const problem = database.dialect === "postgresql"
      ? database.driver === "pglite" ? "It runs on PGlite, which has no server to migrate." : undefined
      : provider === "vercel"
        ? "A Vercel build migrates only Postgres databases."
        : !database.cloudflare
            ? "It has no D1 binding."
            : database.cloudflare.http ? "It uses Cloudflare D1 over HTTP." : undefined
    if (problem) throw databaseErrorDiagnostics.DATABASE_MIGRATE_ON_DEPLOY_UNSUPPORTED({ database: name, problem })
  }
}

function isDeployBuild(env: NodeJS.ProcessEnv): boolean {
  if (env.VITEHUB_MIGRATE_ON_DEPLOY === "0") return false
  return env.VITEHUB_MIGRATE_ON_DEPLOY === "1" || (env.VERCEL === "1" && env.VERCEL_ENV === "production")
}

/**
 * Applies the pending migrations of the Postgres databases after a deploy build, with the migrator and lock of
 * `vitehub database migrate`. The migration URL is `connection.url` or the PG* variables of the build environment.
 */
export async function migratePostgresOnDeploy(config: ResolvedDBViteConfig | undefined, env: NodeJS.ProcessEnv = process.env, log: (message: string) => void = console.info): Promise<void> {
  const databases = postgresDatabases(config)
  if (!config || !databases.length || !isDeployBuild(env)) return
  const missing = databases.filter(database => !resolveConfigValue(database.connection?.url, env)?.trim() && !readPostgresEnvKey(env)).map(database => database.name)
  if (missing.length) throw databaseErrorDiagnostics.DATABASE_MIGRATE_ON_DEPLOY_URL_MISSING({ databases: missing })
  const { migratePostgresDatabases } = await import("./migration-plan.ts")
  const error = await migratePostgresDatabases(
    databases.map(database => ({ ...database, migrationsDir: resolve(config.rootDir, database.migrationsDir) })),
    { allowDataLoss: env.VITEHUB_DATABASE_ALLOW_DATA_LOSS === "1", env, projectRoot: config.rootDir },
    log,
  )
  if (error) throw error
}

function withD1MigrationsBeforeDeploy(deploy: string, bindings: readonly string[], config: string): string {
  return [...bindings.map(binding => `npx wrangler d1 migrations apply ${binding} --remote --config ${config}`), deploy].join(" && ")
}

function wranglerConfigArgument(outputDir: string, serverDir: string): string {
  const path = relative(outputDir, join(serverDir, "wrangler.json"))
  return /^[\w./-]+$/.test(path) ? `./${path}` : `./'${path.replaceAll("'", `'\\''`)}'`
}

/**
 * Adds the D1 migrations to the Cloudflare deploy command before Nitro writes it to `nitro.json`. `build:before` runs
 * after every Nitro module set the command, so the order of the modules does not matter. `target` returns `undefined`
 * when `migrateOnDeploy` is off. Vite also calls the returned updater after Database configuration resolves, since
 * Nitro runs `build:before` during Vite configuration, before Database bindings are ready.
 */
export function installMigrateOnDeploy(nitro: MigrateOnDeployNitro, target: () => MigrateOnDeployTarget | undefined): () => void {
  let written: string | undefined
  const update = () => {
    const { commands, dev, output, preset } = nitro.options
    if (dev || preset === "nitro-prerender") return
    const resolved = target()
    if (!resolved) return
    const provider = getHostingProvider(preset)
    if (provider !== "cloudflare" && provider !== "vercel") {
      throw databaseErrorDiagnostics.DATABASE_MIGRATE_ON_DEPLOY_UNSUPPORTED({ problem: `The build targets ${preset ?? "an unknown host"}.` })
    }
    const { bindings, config, discovery, missingD1Ids } = resolved
    assertMigrateOnDeploySupported(config, provider)
    if (provider === "vercel" || config?.databaseNames.every(name => config.databases[name]!.dialect === "postgresql")) return
    const deploy = commands?.deploy
    if (deploy === written) return
    if (!commands || typeof deploy !== "string" || !output.dir) {
      throw databaseErrorDiagnostics.DATABASE_MIGRATE_ON_DEPLOY_UNSUPPORTED({ problem: "Nitro has no deploy command as a shell command." })
    }
    if (!config?.databaseNames.length) return
    if (missingD1Ids?.length) {
      if (discovery) return
      throw databaseErrorDiagnostics.DATABASE_MISSING_D1_RESOURCE({ databases: missingD1Ids, missingId: true })
    }
    if (!bindings.length) {
      throw databaseErrorDiagnostics.DATABASE_MIGRATE_ON_DEPLOY_UNSUPPORTED({ problem: "The build wrote no D1 migrations into the server output. Set the Cloudflare preset in the Nitro config." })
    }
    if (nitro.options.cloudflare?.deployConfig === false) {
      throw databaseErrorDiagnostics.DATABASE_MIGRATE_ON_DEPLOY_UNSUPPORTED({ problem: "D1 migrations need the generated Wrangler config. Enable cloudflare.deployConfig or disable database.migrateOnDeploy." })
    }
    written = withD1MigrationsBeforeDeploy(deploy, [...new Set(bindings)], wranglerConfigArgument(output.dir, output.serverDir))
    commands.deploy = written
  }
  let ready = !nitro.hooks.afterEach
  if (nitro.hooks.afterEach) {
    nitro.hooks.afterEach(({ name }) => {
      if (name !== "build:before") return
      ready = true
      update()
    })
  }
  else nitro.hooks.hook("build:before", update)
  nitro.hooks.hook("compiled", async () => {
    if (nitro.options.dev || nitro.options.preset === "nitro-prerender") return
    const resolved = target()
    if (resolved) await migratePostgresOnDeploy(resolved.config)
  })
  return () => { if (ready) update() }
}
