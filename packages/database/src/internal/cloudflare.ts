import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, extname, join, resolve } from "node:path"

import { parseJSONC } from "confbox/jsonc"
import { parseTOML } from "confbox/toml"
import { isPlaceholderCloudflareId } from "@vite-hub/internal/build/cloudflare"
import { isPlainObject } from "@vite-hub/internal/object"

import { resolveConfigValue } from "../config-value.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { resolveCloudflareD1BindingName } from "./cloudflare-config.ts"

import type { CloudflareD1BindingConfig, DatabaseConfigValue, DatabaseOptions, ResolvedDBViteConfig } from "../types.ts"

export function resolveWranglerMigrationTables(root: string, inline: unknown): Map<string, string> {
  let directory = resolve(root)
  let project: unknown
  while (true) {
    const file = ["wrangler.json", "wrangler.jsonc", "wrangler.toml"].map(name => join(directory, name)).find(path => existsSync(path) && statSync(path).isFile())
    if (file) {
      const source = readFileSync(file, "utf8")
      if (source.trim()) project = extname(file) === ".toml" ? parseTOML(source) : parseJSONC(source, { allowTrailingComma: true })
      break
    }
    const parent = dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  const tables = new Map<string, string>()
  for (const bindings of [inline, isPlainObject(project) ? project.d1_databases : undefined]) {
    if (!Array.isArray(bindings)) continue
    for (const binding of bindings) {
      if (isPlainObject(binding) && typeof binding.binding === "string" && typeof binding.migrations_table === "string" && !tables.has(binding.binding)) {
        tables.set(binding.binding, binding.migrations_table)
      }
    }
  }
  return tables
}

export function cloudflareOptions(
  options: DatabaseOptions | undefined,
): CloudflareD1BindingConfig | undefined {
  if (options === false || !options || options.driver !== "cloudflare") return
  const value: CloudflareD1BindingConfig = {}
  if (options.binding !== undefined) value.binding = options.binding
  if (options.databaseId !== undefined) value.databaseId = options.databaseId
  if (options.databaseName !== undefined) value.databaseName = options.databaseName
  if (options.cloudflare?.http !== undefined) value.http = options.cloudflare.http
  if (options.migrationsTable !== undefined) value.migrationsTable = options.migrationsTable
  if (options.previewDatabaseId !== undefined) value.previewDatabaseId = options.previewDatabaseId
  if (options.readReplication !== undefined) value.readReplication = options.readReplication
  return Object.keys(value).length ? value : undefined
}

interface CloudflareD1ProvisionState {
  cloudflare?: {
    d1?: Record<string, string>
  }
}

interface CloudflareD1WranglerBinding {
  binding: string
  database_id?: string
  database_name: string
  migrations_dir?: string
  migrations_pattern?: string
  migrations_table?: string
  preview_database_id?: string
}

interface CloudflareD1UnresolvedBinding {
  binding: string
  database: string
  migrationsDir?: string
  migrationsTable?: string
  previewDatabaseId?: string
}

interface CloudflareD1BindingInput {
  binding?: string
  connectionUrl?: DatabaseConfigValue
  database?: string
  databaseId?: DatabaseConfigValue
  databaseName?: DatabaseConfigValue
  migrationsDir?: string
  migrationsTable?: string
  previewDatabaseId?: DatabaseConfigValue
}

interface ResolvedCloudflareD1Binding {
  bindingName: string
  d1Database?: CloudflareD1WranglerBinding
  missingDatabaseId?: true
  unresolved?: CloudflareD1UnresolvedBinding
}

interface ResolvedCloudflareD1Bindings {
  d1Databases: CloudflareD1WranglerBinding[]
  missingDatabaseIds: string[]
  unresolved: CloudflareD1UnresolvedBinding[]
}

interface ResolveCloudflareD1BindingsOptions {
  provisionState?: CloudflareD1ProvisionState
}

function resolveProvisionedD1Id(provisionState: CloudflareD1ProvisionState | undefined, name: string) {
  return provisionState?.cloudflare?.d1?.[name]
}

function resolveNonEmptyConfigValue(value: DatabaseConfigValue | undefined) {
  const resolved = resolveConfigValue(value)
  return resolved?.trim() ? resolved : undefined
}

function createUnresolvedBinding(
  name: string,
  binding: string,
  database: CloudflareD1BindingInput,
): CloudflareD1UnresolvedBinding {
  const previewDatabaseId = resolveNonEmptyConfigValue(database.previewDatabaseId)
  return {
    binding,
    database: name,
    ...(database.migrationsDir ? { migrationsDir: database.migrationsDir } : {}),
    ...(database.migrationsTable ? { migrationsTable: database.migrationsTable } : {}),
    ...(previewDatabaseId ? { previewDatabaseId } : {}),
  }
}

export function resolveCloudflareD1Binding(
  input: CloudflareD1BindingInput,
  options: ResolveCloudflareD1BindingsOptions = {},
): ResolvedCloudflareD1Binding {
  const database = input.database?.trim() || "default"
  const bindingName = resolveCloudflareD1BindingName(database, input.binding)
  const configuredId = resolveConfigValue(input.databaseId)
  const effectiveId = configuredId === undefined || isPlaceholderCloudflareId(configuredId)
    ? resolveProvisionedD1Id(options.provisionState, database)
    : configuredId
  const databaseId = effectiveId?.trim() && !isPlaceholderCloudflareId(effectiveId) ? effectiveId : undefined
  const databaseName = resolveNonEmptyConfigValue(input.databaseName)
  const previewDatabaseId = resolveNonEmptyConfigValue(input.previewDatabaseId)
  const missingId = databaseName && !databaseId ? { missingDatabaseId: true as const } : undefined

  if (!databaseId && isRemoteLibsqlUrl(input.connectionUrl)) return { bindingName, ...missingId }

  if (!databaseName?.trim()) {
    return {
      bindingName,
      unresolved: createUnresolvedBinding(database, bindingName, input),
    }
  }

  return {
    bindingName,
    ...missingId,
    d1Database: {
      binding: bindingName,
      ...(databaseId ? { database_id: databaseId } : {}),
      database_name: databaseName,
      ...(input.migrationsDir ? { migrations_dir: input.migrationsDir } : {}),
      ...(input.migrationsTable ? { migrations_table: input.migrationsTable } : {}),
      ...(previewDatabaseId ? { preview_database_id: previewDatabaseId } : {}),
    },
  }
}

export function resolveCloudflareD1Bindings(
  config: ResolvedDBViteConfig,
  options: ResolveCloudflareD1BindingsOptions = {},
): ResolvedCloudflareD1Bindings {
  const d1Databases: CloudflareD1WranglerBinding[] = []
  const missingDatabaseIds: string[] = []
  const unresolved: CloudflareD1UnresolvedBinding[] = []
  const bindingDatabases = new Map<string, string>()

  for (const name of config.databaseNames) {
    const database = config.databases[name]?.cloudflare
    if (!database || config.definitionDefaults.cloudflareProjections[name]?.externalBinding) continue
    if (database.http) continue

    const projection = resolveCloudflareD1Binding({
      database: name,
      binding: database.binding,
      connectionUrl: config.databases[name]?.connection?.url,
      databaseId: database.databaseId,
      databaseName: database.databaseName,
      migrationsDir: database.migrationsDir,
      migrationsTable: database.migrationsTable,
      previewDatabaseId: database.previewDatabaseId,
    }, { provisionState: options.provisionState })
    if (projection.d1Database) {
      const previous = bindingDatabases.get(projection.bindingName)
      if (previous) {
        throw databaseErrorDiagnostics.DATABASE_BINDING_CONFLICT({ binding: projection.bindingName, first: `The Database Definitions "${previous}"`, kind: "D1", second: `"${name}"` })
      }
      bindingDatabases.set(projection.bindingName, name)
      d1Databases.push(projection.d1Database)
    }
    if (projection.missingDatabaseId) missingDatabaseIds.push(name)
    if (projection.unresolved) unresolved.push(projection.unresolved)
  }

  return { d1Databases, missingDatabaseIds, unresolved }
}

export function isRemoteLibsqlUrl(value: DatabaseConfigValue | undefined) {
  const url = resolveConfigValue(value)
  return typeof url === "string" && /^(?:libsql:|https?:\/\/|wss?:\/\/)/i.test(url)
}

export function mergeCloudflareD1Bindings(
  current: unknown,
  generated: CloudflareD1WranglerBinding[],
): CloudflareD1WranglerBinding[] {
  const bindings: CloudflareD1WranglerBinding[] = []
  const bindingNames = new Set<string>()

  if (Array.isArray(current)) {
    for (const binding of current) {
      if (isCloudflareD1WranglerBinding(binding) && !bindingNames.has(binding.binding)) {
        bindings.push({ ...binding })
        bindingNames.add(binding.binding)
      }
    }
  }

  for (const binding of generated) {
    const index = bindings.findIndex(item => item.binding === binding.binding)
    const current = bindings[index]
    if (!current) bindings.push(binding)
    else if (!binding.database_id && current.database_name === binding.database_name) {
      const merged = { ...current, ...binding }
      if (binding.migrations_dir) {
        merged.migrations_dir = current.migrations_dir || binding.migrations_dir
        delete merged.migrations_pattern
      }
      bindings[index] = merged
    }
    else bindings[index] = { ...binding }
  }

  return bindings
}

function isCloudflareD1WranglerBinding(value: unknown): value is CloudflareD1WranglerBinding {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const binding = value as Partial<CloudflareD1WranglerBinding>
  return typeof binding.binding === "string"
    && (binding.database_id === undefined || typeof binding.database_id === "string")
    && typeof binding.database_name === "string"
}

export interface CloudflareHyperdriveWranglerBinding {
  binding: string
  id: string
}

/** Lists the Wrangler Hyperdrive bindings of Postgres Definitions that resolve a Hyperdrive id at build time. */
export function resolveCloudflareHyperdriveBindings(config: ResolvedDBViteConfig): CloudflareHyperdriveWranglerBinding[] {
  const bindings: CloudflareHyperdriveWranglerBinding[] = []
  const owners = new Map<string, { database: string, id: string }>()
  for (const name of config.databaseNames) {
    const hyperdrive = config.databases[name]?.hyperdrive
    const id = resolveConfigValue(hyperdrive?.hyperdriveId)?.trim()
    if (!hyperdrive || !id) continue
    const previous = owners.get(hyperdrive.binding)
    if (previous?.id === id) continue
    if (previous) {
      throw databaseErrorDiagnostics.DATABASE_BINDING_CONFLICT({ binding: hyperdrive.binding, first: `The Database Definitions "${previous.database}"`, kind: "Hyperdrive", second: `"${name}"` })
    }
    owners.set(hyperdrive.binding, { database: name, id })
    bindings.push({ binding: hyperdrive.binding, id })
  }
  return bindings
}

/** Adds generated Hyperdrive bindings to Wrangler config. A generated binding replaces one with the same name. */
export function mergeCloudflareHyperdriveBindings(current: unknown, generated: CloudflareHyperdriveWranglerBinding[]): unknown[] {
  const generatedNames = new Set(generated.map(binding => binding.binding))
  const kept = Array.isArray(current) ? current.filter(binding => !isPlainObject(binding) || !generatedNames.has(String(binding.binding))) : []
  return [...kept, ...generated]
}
