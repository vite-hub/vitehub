import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, relative, resolve, sep } from "node:path"

import { collapseWranglerConfigFile, isPlaceholderCloudflareId, vitehubD1BindingsFile } from "@vite-hub/internal/build/cloudflare"
import type { WranglerEntrySpec } from "@vite-hub/internal/build/cloudflare"
import { isPlainObject } from "@vite-hub/internal/object"
import { isAbsolute } from "pathe"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

/**
 * One entry per D1 binding name. ViteHub's entry comes first and wins, and the project entry only fills fields it
 * lacks, so Nitro's array concatenation of a project wrangler.json never leaves Wrangler with two bindings of one name.
 * A real id replaces an all-zero placeholder. Unresolved primary IDs are left out for provisioning; preview IDs stay
 * to prevent remote development from falling back to production. ViteHub stages its migrations
 * in its own directory, so a project `migrations_dir` or `migrations_pattern` is dropped when ViteHub sets one.
 * The merge by binding name can go when Nitro releases https://github.com/nitrojs/nitro/pull/5146
 * (https://github.com/nitrojs/nitro/issues/5145). The placeholder and migrations rules stay.
 */
const d1EntrySpec: WranglerEntrySpec = {
  path: ["d1_databases"],
  identity: "binding",
  resource: ["database_id", "database_name", "preview_database_id"],
  ids: ["database_id", "preview_database_id"],
  preservePlaceholderIds: ["preview_database_id"],
  groups: [["migrations_dir", "migrations_pattern"]],
}

export async function writeManagedD1Bindings(serverDir: string, bindings: readonly { binding: string, database_name: string, database_id?: string }[]): Promise<void> {
  const file = resolve(serverDir, vitehubD1BindingsFile)
  const pending = bindings.flatMap(({ binding, database_name, database_id }) => database_id && !isPlaceholderCloudflareId(database_id) ? [] : [{ binding, database_name }])
  if (!pending.length) return await rm(file, { force: true })
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(pending))
}

export function assertD1MigrationTargets(bindings: readonly { binding: string, migrations_dir?: string }[], managed: readonly string[]): void {
  for (const target of managed) {
    const path = resolve(target)
    const normalized = relative(resolve("."), path)
    if (isAbsolute(target) || normalized === "" || normalized === ".." || normalized.startsWith(`..${sep}`)) {
      throw databaseErrorDiagnostics.DATABASE_D1_MIGRATIONS_DIR_INVALID()
    }
  }
  const managedPaths = new Set(managed.map(target => resolve(target)))
  const targets = bindings.map(binding => ({ binding: binding.binding, path: resolve(binding.migrations_dir ?? "migrations") }))
  for (const [index, target] of targets.entries()) {
    for (const other of targets.slice(index + 1)) {
      if (!managedPaths.has(target.path) && !managedPaths.has(other.path)) continue
      if (target.path === other.path || target.path.startsWith(`${other.path}${sep}`) || other.path.startsWith(`${target.path}${sep}`)) {
        throw databaseErrorDiagnostics.DATABASE_D1_MIGRATIONS_DIR_OVERLAP({ first: target.binding, second: other.binding })
      }
    }
  }
}

export async function collapseGeneratedWranglerD1Bindings(serverDir: string, migrationTargets: readonly string[]): Promise<void> {
  await collapseWranglerConfigFile(serverDir, {
    conflict: ({ field, generated, name, project, scope }) => databaseErrorDiagnostics.DATABASE_WRANGLER_BINDING_CONFLICT({ binding: name, field, generated: String(generated), project: String(project), scope }),
    specs: [d1EntrySpec],
  })
  const scopes = await readWranglerD1Scopes(serverDir)
  assertD1MigrationTargets(scopes.flatMap(({ entries }) => entries.flatMap(entry => typeof entry.binding === "string"
    ? [{ binding: entry.binding, migrations_dir: typeof entry.migrations_dir === "string" ? entry.migrations_dir : undefined }]
    : [])), migrationTargets)
  for (const { entries, suffix } of scopes) {
    for (const entry of entries) {
      if (entry.migrations_table !== "_hub_migrations") continue
      const binding = `${String(entry.binding)}${suffix}`
      console.warn(`[vitehub] The D1 binding "${binding}" uses NuxtHub's \`_hub_migrations\` table as its Wrangler migration history. NuxtHub records other names than Wrangler, so Wrangler treats every ViteHub migration as new. Before you apply the first ViteHub migration, remove \`migrations_table\` from the project's Wrangler config, or \`cloudflare.migrationsTable\` from the Database Definition, wherever it is set. Keep it only when ViteHub migrations were already applied with it. Read https://vitehub.dev/docs/compare/nuxthub#baseline-an-existing-cloudflare-d1-database`)
    }
  }
}

async function readWranglerD1Scopes(serverDir: string) {
  const text = await readFile(resolve(serverDir, "wrangler.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (text === undefined) return []
  const wrangler: unknown = JSON.parse(text)
  if (!isPlainObject(wrangler)) return []
  const scopes = [{ config: wrangler, suffix: "" }, ...(isPlainObject(wrangler.env) ? Object.entries(wrangler.env).map(([name, config]) => ({ config, suffix: ` in env.${name}` })) : [])]
  return scopes.map(({ config, suffix }) => {
    const databases = isPlainObject(config) && Array.isArray(config.d1_databases) ? config.d1_databases : []
    return { entries: databases.filter(isPlainObject), suffix }
  })
}
