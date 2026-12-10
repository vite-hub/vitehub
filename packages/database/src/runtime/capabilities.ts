import { invariantError } from "@vite-hub/internal/invariant"
import { defineDriverCapabilities, inspectCapabilities, unsupportedOperation } from "@vite-hub/runtime/capabilities"

import type { OperationUnsupportedData } from "@vite-hub/runtime/capabilities"
import type { ResultError } from "@vite-hub/runtime"

/**
 * What the driver of a Database can do. `useDatabase().capabilities` returns it. A call whose flag is `false` rejects
 * with `DATABASE_OPERATION_UNSUPPORTED` and the reason.
 */
export type DatabaseCapabilities = {
  /** `db.batch([...])` runs the queries in order as one atomic transaction. */
  readonly batch: boolean
  /** `db.$replica` or a D1 session reads from a read replica. */
  readonly replicas: boolean
  /** `db.transaction(async tx => ...)` runs an interactive transaction: code runs between the queries. */
  readonly transaction: boolean
}

const d1Transaction = "Cloudflare D1 has no interactive transaction: it rejects BEGIN and SAVEPOINT. Use `db.batch([...])`, which D1 runs as one atomic transaction, or `db.$query()` for one statement."
const noReplicas = "ViteHub does not open libSQL embedded replicas, so every query goes to the database URL."

export const d1DatabaseCapabilities: DatabaseCapabilities = defineDriverCapabilities("d1", { batch: true, replicas: true, transaction: false }, {
  transaction: d1Transaction,
})

export const d1HttpDatabaseCapabilities: DatabaseCapabilities = defineDriverCapabilities("d1-http", { batch: true, replicas: false, transaction: false }, {
  replicas: "D1 over HTTP queries the primary database. Read replicas need the Sessions API of a D1 binding.",
  transaction: d1Transaction,
})

export const libsqlDatabaseCapabilities: DatabaseCapabilities = defineDriverCapabilities("libsql", { batch: true, replicas: false, transaction: true }, {
  replicas: noReplicas,
})

export const sqliteDatabaseCapabilities: DatabaseCapabilities = defineDriverCapabilities("sqlite", { batch: true, replicas: false, transaction: true }, {
  replicas: "A local SQLite file is one database with no read replicas.",
})

export const pgliteDatabaseCapabilities: DatabaseCapabilities = defineDriverCapabilities("pglite", { batch: true, replicas: false, transaction: true }, {
  replicas: "PGlite is one database in this process, so `db.$replica` queries PGlite too.",
})

export const postgresDatabaseCapabilities: DatabaseCapabilities = defineDriverCapabilities("postgres", { batch: true, replicas: true, transaction: true })

/** The key under which a runtime database tells its capabilities, without a connection. */
export const databaseCapabilitiesKey: unique symbol = Symbol.for("vitehub.database.capabilities")

function isDatabaseCapabilities(value: unknown): value is DatabaseCapabilities {
  return inspectCapabilities(value) !== undefined
}

/** The capabilities of a runtime database from this package. */
export function readDatabaseCapabilities(db: unknown): DatabaseCapabilities {
  const capabilities: unknown = Reflect.get(Object(db), databaseCapabilitiesKey)
  if (!isDatabaseCapabilities(capabilities)) throw invariantError("each runtime database tells its capabilities")
  return capabilities
}

/** The error of a Database call that the driver cannot run. */
export function unsupportedDatabaseOperation(capabilities: DatabaseCapabilities, operation: keyof DatabaseCapabilities): ResultError<"DATABASE_OPERATION_UNSUPPORTED", OperationUnsupportedData> {
  return unsupportedOperation("DATABASE", capabilities, operation)
}
