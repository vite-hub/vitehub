import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

import type { ResolvedDBViteConfig } from "../types.ts"

export const DRIZZLE_POSTGRES_NODE_ENTRY_AND_TRANSPORT = /[\\/]drizzle-orm[\\/]postgres[\\/]client[\\/]dist[\\/](?:index|node)\.js$/

export const DRIZZLE_POSTGRES_TRANSPORT_PLUGIN_NAME = "vitehub:database-drizzle-postgres-transport"

/**
 * Keeps the transport of Drizzle's Postgres driver in a bundle, as a `transform` result for a module that
 * `DRIZZLE_POSTGRES_NODE_ENTRY_AND_TRANSPORT` matches. drizzle-orm declares `"sideEffects": false`, but its Node client
 * entry registers the socket transport with a bare `import "./index.js"`. Rolldown drops that import, and the first
 * query fails with "no transport" (https://github.com/drizzle-team/drizzle-orm/issues/6715). Both modules must keep
 * their side effects: Rolldown does not follow a side-effect import out of a module that has none.
 */
export function keepDrizzlePostgresTransport(code: string) {
  return { code, map: null, moduleSideEffects: true }
}

/** The Rolldown plugin form of `keepDrizzlePostgresTransport()`, for a Nitro config. */
export function drizzlePostgresTransport() {
  return {
    name: DRIZZLE_POSTGRES_TRANSPORT_PLUGIN_NAME,
    transform: { filter: { id: DRIZZLE_POSTGRES_NODE_ENTRY_AND_TRANSPORT }, handler: keepDrizzlePostgresTransport },
  }
}

/** Adds the transport plugin to a Nitro Rolldown config once, when a Postgres Database uses Drizzle's own driver. */
export function installDrizzlePostgresTransport(nitroOptions: object, databaseConfig: ResolvedDBViteConfig): void {
  if (!drizzlePostgresDatabases(databaseConfig).length) return
  const rollupConfig: unknown = Reflect.get(nitroOptions, "rollupConfig")
  const config: { plugins?: unknown } = rollupConfig && typeof rollupConfig === "object" ? rollupConfig : {}
  Reflect.set(nitroOptions, "rollupConfig", config)
  const plugins: unknown[] = Array.isArray(config.plugins) ? config.plugins : config.plugins ? [config.plugins] : []
  config.plugins = plugins
  if (plugins.some(plugin => plugin && typeof plugin === "object" && Reflect.get(plugin, "name") === DRIZZLE_POSTGRES_TRANSPORT_PLUGIN_NAME)) return
  plugins.push(drizzlePostgresTransport())
}

/** The Postgres Databases that use Drizzle's own driver. */
export function drizzlePostgresDatabases(config: ResolvedDBViteConfig): string[] {
  return config.databaseNames.filter(name => config.databases[name]?.dialect === "postgresql" && config.databases[name]?.driver === "drizzle-postgres")
}

/** Fails a Cloudflare build that uses Drizzle's Postgres driver, which cannot connect from Workers yet (drizzle-orm#6735). */
export function assertDrizzlePostgresHost(config: ResolvedDBViteConfig, provider: string | undefined): void {
  if (provider !== "cloudflare") return
  const databases = drizzlePostgresDatabases(config)
  if (databases.length) throw databaseErrorDiagnostics.DATABASE_DRIVER_HOST_UNSUPPORTED({ databases })
}
