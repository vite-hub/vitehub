import { resolveDefaultDatabase } from "../default-database-name.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { readDatabaseCapabilities } from "./capabilities.ts"
import { sharedRuntimeKey } from "./shared-runtime.ts"

import type { DatabaseCapabilities } from "./capabilities.ts"

type WithCapabilities<TEntry> = TEntry & { readonly capabilities: DatabaseCapabilities }

function withCapabilities<TEntry extends object>(entry: TEntry): WithCapabilities<TEntry> {
  if (!Object.hasOwn(entry, "capabilities")) Object.defineProperty(entry, "capabilities", { get: () => readDatabaseCapabilities(Reflect.get(entry, "db")) })
  // SAFETY: the line above defines `capabilities` on the entry.
  return entry as WithCapabilities<TEntry>
}

function readOwnEntry<TEntry extends object>(databases: Readonly<Record<string, TEntry>>, key: string): TEntry | undefined {
  return Object.hasOwn(databases, key) ? databases[key] : undefined
}

/**
 * Creates `useDatabase()` for a runtime registry. Each entry gets `capabilities`, read from its database on each access. `names` are the Databases that have a Definition. `databases` can hold
 * more entries, such as the placeholder `default` that backs the `db` export, but `useDatabase()` only returns these.
 */
export function createUseDatabase<TEntry extends object>(databases: Readonly<Record<string, TEntry>>, names: readonly string[]) {
  const configured = new Set(names)
  const defaultResolution = resolveDefaultDatabase(names)
  const entries = new Map<string, WithCapabilities<TEntry>>()
  function lookup(key: string) {
    const cached = entries.get(key)
    if (cached) return cached
    const entry = readOwnEntry(databases, key)
    if (!entry) return
    const result = withCapabilities(entry)
    entries.set(key, result)
    return result
  }
  let sortedNames: string[] | undefined
  return function useDatabase(name?: PropertyKey): WithCapabilities<TEntry> {
    if (name === undefined) {
      if (defaultResolution.status === "resolved") {
        const entry = lookup(defaultResolution.name)
        if (entry) return entry
      }
      throw defaultResolution.status === "ambiguous"
        ? databaseErrorDiagnostics.DATABASE_NAME_REQUIRED({ choices: defaultResolution.names })
        : databaseErrorDiagnostics.DATABASE_NOT_FOUND({ choices: [], database: "default" })
    }
    if (typeof name === "string" && configured.has(name)) {
      const entry = lookup(name)
      if (entry) return entry
    }
    sortedNames ??= [...names].sort()
    throw databaseErrorDiagnostics.DATABASE_NOT_FOUND({ choices: sortedNames, database: String(name) })
  }
}

/**
 * Gives these Databases to a copy of this package that has none. In dev, Node loads a second copy for the packages that
 * it loads itself, such as Agent and Workspace, and that copy reads the Databases of the copy that the host built.
 */
export function shareRuntimeDatabases(read: () => { configured: ReadonlySet<string>, databases: Readonly<Record<string, unknown>> }): void {
  Reflect.set(globalThis, sharedRuntimeKey, read)
}
