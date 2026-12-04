import { authErrorDiagnostics } from "./error-diagnostics.ts"

/** Reads the adapter's target without loading Better Auth or the Database runtime. */
export function authDatabaseName(database: unknown): string | undefined {
  if (typeof database !== "function") return
  const name: unknown = Reflect.get(database, "vitehubDatabase")
  return typeof name === "string" ? name : undefined
}

/**
 * The owned tables have text IDs that Better Auth makes, or `uuid` IDs on Postgres. `serial` needs integer IDs, and
 * `false` needs a database default that a text ID does not have.
 */
export function assertAuthDatabaseIdStrategy(generateId: unknown): void {
  if (generateId === "serial" || generateId === false) {
    throw authErrorDiagnostics.AUTH_C0053({ message: "`authDatabase()` owns tables with text IDs, or `uuid` IDs on Postgres. Use Better Auth's default ID generator, `uuid`, or a custom function returning strings; `advanced.database.generateId` cannot be `serial` or `false`. Use another Better Auth adapter to own a different ID schema." })
  }
}

/** The ID columns of a Postgres Database and the `generateId` of the running options do not agree, so no insert can work. */
export function authDatabaseIdColumnError(database: string, model: string, uuidColumn: boolean): Error {
  const detail = uuidColumn
    ? "has a `uuid` ID, but `advanced.database.generateId` is not `\"uuid\"`, so Better Auth would write a text ID"
    : "has no `uuid` ID, but `advanced.database.generateId` is `\"uuid\"`, so Better Auth would leave the ID to a database default"
  return authErrorDiagnostics.AUTH_C0053({ message: `The \`${model}\` table of the ${JSON.stringify(database)} Database of \`authDatabase()\` ${detail}. Write \`advanced: { database: { generateId: "uuid" } }\` inline in the Auth Definition so that the Auth Vite plugin can read it, then run \`vitehub database generate\` and apply the migration.` })
}

/** The Auth Vite plugin reads `additionalFields` from the Definition to add their columns, so they must be static. */
export function authDatabaseAdditionalFieldsError(detail: string): Error {
  return authErrorDiagnostics.AUTH_C0055({ message: `\`authDatabase()\` adds a column for each additional field, but ${detail}.` })
}

/** The Better Auth options need a table, a column, or a name that the Database of `authDatabase()` does not have. */
export function authDatabaseSchemaError(detail: string): Error {
  return authErrorDiagnostics.AUTH_C0056({ message: `\`authDatabase()\` cannot store the Better Auth options: ${detail}.` })
}

export function authDatabasePlacementError(): Error {
  return authErrorDiagnostics.AUTH_C0054({ message: "`authDatabase()` needs one statically invariant Database: call it inline as `defineAuth()`'s `database`, in an object or a callback's single unconditional returned object. Do not select it in branches." })
}

/** Outside a development server, Auth keeps users in memory only when the Definition asks for it. */
export function authMemoryDatabaseError(): Error {
  return authErrorDiagnostics.AUTH_C0063({ message: "`defineAuth()` has no `database` or `preset`. Auth keeps users and sessions in memory only on a development server, because a restart or a second instance loses them." })
}
