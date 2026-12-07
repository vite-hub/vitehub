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

/**
 * Creates `useDatabase()` for a runtime registry. Each entry gets `capabilities`, read from its database on each access. `names` are the Databases that have a Definition. `databases` can hold
 * more entries, such as the placeholder `default` that backs the `db` export, but `useDatabase()` only returns these.
 */
export function createUseDatabase<TEntry extends object>(databases: Readonly<Record<string, TEntry>>, names: readonly string[]) {
  return function useDatabase(name?: PropertyKey): WithCapabilities<TEntry> {
    if (name === undefined) {
      const resolution = resolveDefaultDatabase(names)
      if (resolution.status === "resolved") return withCapabilities(databases[resolution.name]!)
      throw resolution.status === "ambiguous"
        ? databaseErrorDiagnostics.DATABASE_NAME_REQUIRED({ choices: resolution.names })
        : databaseErrorDiagnostics.DATABASE_NOT_FOUND({ choices: [], database: "default" })
    }
    if (typeof name === "string" && names.includes(name)) return withCapabilities(databases[name]!)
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
