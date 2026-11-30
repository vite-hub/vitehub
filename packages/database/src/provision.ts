import { cloudflareProvisionSkipWarning, createCloudflareProvisionClient, isShellSafeProvisionValue, listCloudflarePages, resolveCloudflareProvisionConfig } from "@vite-hub/internal/provision"

import { resolveConfigValue } from "./config-value.ts"
import { resolveDBViteConfig } from "./config.ts"

import type { CloudflareProvisionRequest, ProvisionAction, ProvisionStep } from "@vite-hub/internal/provision"
import type { CollectedDatabaseContributions } from "./contributions.ts"
import type { DatabaseConfigValue, DatabaseOptions } from "./types.ts"
import { databaseErrorDiagnostics } from "./error-diagnostics.ts"

type DatabaseProvisionOptions = DatabaseOptions | (Exclude<DatabaseOptions, false> & { nuxtHostResource: true })

interface CloudflareD1Database {
  uuid?: string
  name?: string
  read_replication?: { mode?: unknown }
}

const CLOUDFLARE_D1_LIST_PER_PAGE = 100

interface PlannedDatabase {
  databaseId?: string
  databaseName?: string
  definitions: string[]
  nuxt: boolean
  readReplication: boolean
}

function parseDatabases(value: unknown): CloudflareD1Database[] {
  if (!Array.isArray(value)) throw databaseErrorDiagnostics.DATABASE_PROVISION_FAILED({ problem: "list" })
  // SAFETY: D1 database fields are optional and consumers narrow them before use.
  return value as CloudflareD1Database[]
}

function parseDatabase(value: unknown): CloudflareD1Database {
  if (!value || Object(value) !== value) throw databaseErrorDiagnostics.DATABASE_PROVISION_FAILED({ problem: "database" })
  return value
}

export function getDatabaseNuxtProvisionStateKey(databaseName: string) {
  return encodeURIComponent(databaseName.trim())
}

// Provision State is a file that developers can edit, so a key may not decode.
function decodeStateKey(key: string): string {
  try {
    return decodeURIComponent(key)
  }
  catch {
    return key
  }
}

/** Contributions and server directories that the Database plugin resolved, so plans include contributed Definitions. */
export interface DatabaseProvisionContext {
  contributions?: CollectedDatabaseContributions
  serverDirs?: string[]
}

// Resolves discovered Cloudflare D1 databases keyed by Database Definition name.
function planDatabases(rootDir: string, options: DatabaseProvisionOptions | undefined, context?: DatabaseProvisionContext): PlannedDatabase[] {
  const nuxtHostResource = Boolean(options && "nuxtHostResource" in options && options.nuxtHostResource === true)
  // An enabled Vite database always has a default Database. The Nuxt host resource is the Nuxt default Database.
  const config = resolveDBViteConfig(options, rootDir, { implicitDefault: !nuxtHostResource, contributions: context?.contributions, serverDirs: context?.serverDirs })
  const planned = new Map<string, PlannedDatabase>()
  function add(resource: { databaseId?: DatabaseConfigValue, databaseName?: DatabaseConfigValue, readReplication?: boolean }, definition?: string) {
    const databaseId = resolveConfigValue(resource.databaseId)?.trim() || undefined
    const databaseName = resolveConfigValue(resource.databaseName)
    if (!databaseId && !databaseName) return
    const key = databaseId ? `id:${databaseId}` : `name:${databaseName}`
    const readReplication = resource.readReplication === true
    const matching = planned.get(key)
    const entry = matching ?? { databaseId, databaseName, definitions: [], nuxt: false, readReplication }
    if (definition) entry.definitions.push(definition)
    else entry.nuxt = true
    entry.readReplication ||= readReplication
    planned.set(key, entry)
  }
  for (const definition of config?.databaseNames ?? []) {
    const cloudflare = config?.databases[definition]?.cloudflare
    if (cloudflare) add(cloudflare, definition)
  }
  if (options && options.driver === "cloudflare" && nuxtHostResource) add(options)
  return [...planned.values()]
}

export function createDatabaseProvisionStep(
  resolveRootDir: () => string,
  options?: DatabaseProvisionOptions,
  resolveContext?: () => DatabaseProvisionContext,
): ProvisionStep {
  return {
    id: "database:cloudflare-d1",
    provider: "cloudflare",
    recordedState() {
      const planned = planDatabases(resolveRootDir(), options, resolveContext?.())
      return [{
        category: "d1",
        declared: planned.flatMap(database => database.definitions),
        deleteHint: ({ id }) => `delete D1 database ${id} in the Cloudflare dashboard, or find its name with \`wrangler d1 list\` and run \`wrangler d1 delete <name>\``,
      }, {
        category: "d1Nuxt",
        declared: planned.flatMap(database => database.nuxt && database.databaseName ? [getDatabaseNuxtProvisionStateKey(database.databaseName)] : []),
        deleteHint: ({ key }) => {
          const name = decodeStateKey(key)
          return isShellSafeProvisionValue(name) ? `run \`wrangler d1 delete ${name}\`` : "delete the D1 database in the Cloudflare dashboard"
        },
      }]
    },
    async plan(context) {
      const config = resolveCloudflareProvisionConfig(context.env)
      if (!config) {
        context.logger.warn(cloudflareProvisionSkipWarning("database: skipping Cloudflare D1"))
        context.markPlanUnchecked?.()
        return []
      }

      const planned = planDatabases(resolveRootDir(), options, resolveContext?.())
      if (!planned.length) return []

      const request = createCloudflareProvisionClient(config, context.fetch)
      const named = planned.filter((database): database is PlannedDatabase & { databaseName: string } => !database.databaseId && Boolean(database.databaseName))
      const listed = named.length ? await listCloudflarePages(request, "/d1/database", { parse: parseDatabases, perPage: CLOUDFLARE_D1_LIST_PER_PAGE }) : []
      const idByName = new Map(listed
        .filter((database): database is { name: string, uuid: string } => Boolean(database.name && database.uuid))
        .map(database => [database.name, database.uuid]))

      const replicationOfSetIds = await Promise.all(planned.flatMap(({ databaseId, databaseName, readReplication }) => databaseId && readReplication
        ? [setIdReplicationAction(request, databaseId, databaseName ?? databaseId)]
        : []))

      return [...replicationOfSetIds, ...await Promise.all(named.map(async ({ databaseName, definitions, nuxt, readReplication }): Promise<ProvisionAction> => {
        const existingId = idByName.get(databaseName)
        // The list response has no replication mode, so read it from the database itself.
        const replicationMode = existingId && readReplication
          ? (await request(`/d1/database/${encodeURIComponent(existingId)}`, { parse: parseDatabase })).result?.read_replication?.mode
          : undefined
        const update = existingId && readReplication && replicationMode !== "auto"
          ? `read replication: ${typeof replicationMode === "string" ? replicationMode : "unknown"} -> auto`
          : undefined
        return {
          kind: "cloudflare-d1",
          name: databaseName,
          exists: Boolean(existingId),
          ...(update ? { pending: true, update } : {}),
          apply: async () => {
            let id = existingId
            // D1 places replicas itself. Reads use them only when the Definition sets `readReplication`.
            const replication = readReplication ? { read_replication: { mode: "auto" } } : {}
            if (!id) {
              const created = await request("/d1/database", { method: "POST", body: { name: databaseName, ...replication }, parse: parseDatabase })
              id = created.result?.uuid
            }
            else if (update) {
              await request(`/d1/database/${encodeURIComponent(id)}`, { method: "PATCH", body: replication, parse: parseDatabase })
            }
            if (!id) return {}
            const definitionIds = Object.fromEntries(definitions.map(definition => [definition, id]))
            return { ids: { cloudflare: {
              ...(Object.keys(definitionIds).length ? { d1: definitionIds } : {}),
              ...(nuxt ? { d1Nuxt: { [getDatabaseNuxtProvisionStateKey(databaseName)]: id } } : {}),
            } } }
          },
        }
      }))]
    },
  }
}

async function setIdReplicationAction(request: CloudflareProvisionRequest, databaseId: string, name: string): Promise<ProvisionAction> {
  const path = `/d1/database/${encodeURIComponent(databaseId)}`
  const mode = (await request(path, { parse: parseDatabase })).result?.read_replication?.mode
  const update = mode === "auto" ? undefined : `read replication: ${typeof mode === "string" ? mode : "unknown"} -> auto`
  return {
    kind: "cloudflare-d1",
    name,
    exists: true,
    ...(update ? { pending: true, update } : {}),
    apply: async () => {
      if (update) await request(path, { method: "PATCH", body: { read_replication: { mode: "auto" } }, parse: parseDatabase })
      return {}
    },
  }
}
