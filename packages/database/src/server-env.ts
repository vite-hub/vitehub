import type { PackageServerEnvField, PackageServerEnvFields } from "@vite-hub/internal/build/vite"
import { isRecord } from "@vite-hub/internal/object"

import { resolveCloudflareHyperdriveBindings } from "./internal/cloudflare.ts"
import type { DatabaseConfigValue, ResolvedDBViteConfig, ResolvedDrizzleDatabaseConfig } from "./types.ts"

function databaseLabel(name: string): string {
  return name === "default" ? "the default Database" : `the ${name} Database`
}

function valueField(value: DatabaseConfigValue | undefined, description: string): PackageServerEnvField | undefined {
  if (value === undefined || typeof value === "string") return
  const names = value.source?.names ?? (value.source?.name ? [value.source.name] : [])
  return names.length ? { names, secret: true, description } : undefined
}

function databaseFields(name: string, database: ResolvedDrizzleDatabaseConfig, cloudflare: boolean, hyperdrive: Set<string>): PackageServerEnvFields {
  if (cloudflare && ((database.cloudflare && !database.cloudflare.http) || (database.hyperdrive && hyperdrive.has(database.hyperdrive.binding)))) return {}
  const label = databaseLabel(name)
  const fields: Record<string, PackageServerEnvField | undefined> = {}
  const http = database.cloudflare?.http
  if (http === true) {
    fields.accountId = { names: ["CLOUDFLARE_ACCOUNT_ID"], secret: false, description: `The Cloudflare account that owns the D1 database of ${label}.` }
    fields.apiToken = { names: ["CLOUDFLARE_API_TOKEN"], secret: true, description: `The Cloudflare API token that connects to the D1 database of ${label} over HTTP.` }
    fields.databaseId = valueField(database.cloudflare?.databaseId, `The ID of the D1 database of ${label}.`)
  }
  else if (http) {
    fields.url = valueField(http.url, `The D1 HTTP URL of ${label}.`)
    fields.authToken = valueField(http.authToken, `The token that connects to the D1 HTTP URL of ${label}.`)
  }
  else {
    fields.url = valueField(database.connection?.url, `The connection URL of ${label}.`)
    fields.authToken = valueField(database.connection?.authToken, `The token that connects to ${label}, for example a Turso token.`)
  }
  return Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, PackageServerEnvField] => entry[1] !== undefined))
}

/**
 * The Server Env fields of the connection values that the Database Definitions read from env, such as
 * `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, by Database name, so Setup pages show them.
 */
export function databaseServerEnv(config: ResolvedDBViteConfig | undefined, host: string | undefined, configuredHyperdrive: unknown): PackageServerEnvFields {
  const fields: PackageServerEnvFields = {}
  if (!config) return fields
  const cloudflare = host === "cloudflare"
  const hyperdrive = new Set(cloudflare ? resolveCloudflareHyperdriveBindings(config).map(binding => binding.binding) : [])
  if (cloudflare && Array.isArray(configuredHyperdrive)) {
    for (const binding of configuredHyperdrive) {
      if (isRecord(binding) && typeof binding.binding === "string" && typeof binding.id === "string" && binding.id.trim()) hyperdrive.add(binding.binding)
    }
  }
  for (const [name, database] of Object.entries(config.databases)) {
    const group = databaseFields(name, database, cloudflare, hyperdrive)
    if (Object.keys(group).length) fields[name] = group
  }
  return fields
}
