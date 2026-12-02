import { withConfigValueFallback } from "../config-value.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

import type { CloudflareD1BindingConfig, CloudflareD1Projection, RuntimeDrizzleDatabaseConfig } from "../types.ts"

export function mergeCloudflareConfig(
  defaults: CloudflareD1BindingConfig | undefined,
  definition: CloudflareD1BindingConfig | undefined,
  ownsResource = definition?.databaseId !== undefined || definition?.databaseName !== undefined,
): CloudflareD1BindingConfig | undefined {
  if (!defaults) return definition
  if (!definition && !ownsResource) return defaults
  definition ??= {}
  const value: CloudflareD1BindingConfig = { ...defaults }
  if (definition.binding !== undefined) value.binding = definition.binding
  if (ownsResource) {
    value.databaseId = definition.databaseId
    value.databaseName = definition.databaseName
  }
  const defaultHttp = defaults.http
  const definitionHttp = definition.http
  if (definitionHttp !== undefined) {
    value.http = definitionHttp !== true && defaultHttp && defaultHttp !== true
      ? {
          authToken: definitionHttp.authToken ?? defaultHttp.authToken,
          url: definitionHttp.url ?? defaultHttp.url,
        }
      : definitionHttp
  }
  if (definition.migrationsTable !== undefined) value.migrationsTable = definition.migrationsTable
  if (definition.readReplication !== undefined) value.readReplication = definition.readReplication
  if (ownsResource || definition.previewDatabaseId !== undefined) value.previewDatabaseId = definition.previewDatabaseId
  return value
}

export function resolveRuntimeCloudflareConfig(
  defaults: CloudflareD1BindingConfig | undefined,
  definition: CloudflareD1BindingConfig | undefined,
  options: Partial<CloudflareD1Projection> & { migrationsDir?: string, name: string },
) {
  const inheritsResource = options.resource !== "configured" && definition?.databaseId === undefined && definition?.databaseName === undefined
  const value = mergeCloudflareConfig(inheritsResource && (options.defaultDatabaseName || options.externalBinding)
    ? { ...defaults, databaseName: options.defaultDatabaseName }
    : defaults, definition, !inheritsResource)
  if (!value) return
  const inheritedBinding = options.name === "default" ? defaults?.binding : undefined
  const binding = options.resource === "opaque" && !inheritsResource
    ? undefined
    : definition?.binding?.trim() || options.binding
      || (inheritsResource || !defaults ? resolveCloudflareD1BindingName(options.name, inheritedBinding) : undefined)
  const config: CloudflareD1BindingConfig & { migrationsDir?: string } = { ...value, binding }
  if (inheritsResource || options.resource !== "opaque") config.databaseId = withConfigValueFallback(config.databaseId, options.provisionedId)
  if (options.migrationsDir) config.migrationsDir = options.migrationsDir
  return config
}

export function resolveDevRemoteConfig<TConfig extends RuntimeDrizzleDatabaseConfig>(config: TConfig, remote: boolean | undefined): TConfig {
  const http = config.cloudflare?.http
  if (remote === false && http) throw databaseErrorDiagnostics.DATABASE_REMOTE_CONFLICT({ database: config.name })
  if (remote !== true && !http) return config
  return { ...config, cloudflare: { ...config.cloudflare, http: http ?? true }, remote: true }
}

function resolveBindingName(prefix: string, database: string, binding: string | undefined) {
  const trimmed = typeof binding === "string" ? binding.trim() : ""
  if (trimmed) return trimmed
  if (database === "default") return prefix
  const suffix = database
    .replace(/[^a-z0-9]+/gi, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_")
    .toUpperCase()
  return `${prefix}_${suffix || "DATABASE"}`
}

export function resolveCloudflareD1BindingName(database: string, binding: string | undefined) {
  return resolveBindingName("DB", database, binding)
}

export function resolveCloudflareHyperdriveBindingName(database: string, binding: string | undefined) {
  return resolveBindingName("HYPERDRIVE", database, binding)
}
