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

function readOwnEntry<TEntry extends object>(databases: Readonly<Record<string, TEntry>>, name: string): TEntry {
  const descriptor = Object.getOwnPropertyDescriptor(databases, name)
  // SAFETY: Every key in `allowed` is an own property on `databases` holding a `TEntry`.
  return (descriptor ? descriptor.value : Reflect.get(databases, name)) as TEntry
}

/**
 * Creates `useDatabase()` for a runtime registry. Each entry gets `capabilities`, read from its database on each access. `names` are the Databases that have a Definition. `databases` can hold
 * more entries, such as the placeholder `default` that backs the `db` export, but `useDatabase()` only returns these.
 */
export function createUseDatabase<TEntry extends object>(databases: Readonly<Record<string, TEntry>>, names: readonly string[]) {
  const allowed = new Set(names)
  const defaultResolution = resolveDefaultDatabase(names)
  const defaultName = defaultResolution.status === "resolved" ? defaultResolution.name : undefined
  let defaultEntry: WithCapabilities<TEntry> | undefined
  const entries = new Map<string, WithCapabilities<TEntry>>()
  return function useDatabase(name?: PropertyKey): WithCapabilities<TEntry> {
    if (name === undefined) {
      if (defaultName !== undefined) return defaultEntry ??= withCapabilities(readOwnEntry(databases, defaultName))
      throw defaultResolution.status === "ambiguous"
        ? databaseErrorDiagnostics.DATABASE_NAME_REQUIRED({ choices: defaultResolution.names })
        : databaseErrorDiagnostics.DATABASE_NOT_FOUND({ choices: [], database: "default" })
    }
    if (typeof name === "string" && allowed.has(name)) {
      let entry = entries.get(name)
      if (!entry) {
        entry = withCapabilities(readOwnEntry(databases, name))
        entries.set(name, entry)
      }
      return entry
    }
    throw databaseErrorDiagnostics.DATABASE_NOT_FOUND({ choices: [...names].sort(), database: String(name) })
  }
}

/**
 * Gives these Databases to a copy of this package that has none. In dev, Node loads a second copy for the packages that
 * it loads itself, such as Agent and Workspace, and that copy reads the Databases of the copy that the host built.
 */
export function shareRuntimeDatabases(read: () => { configured: ReadonlySet<string>, databases: Readonly<Record<string, unknown>> }): void {
  Reflect.set(globalThis, sharedRuntimeKey, read)
}
