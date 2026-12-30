import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { migrationsFolderSignature, readOldMigrationsLayout } from "../internal/migrations-layout.ts"
import { migrationParts } from "../internal/migration-sql.ts"

import type { Client, InStatement, InValue, ResultSet, Transaction, TransactionMode } from "@libsql/client"

const cachedSqliteTestStatements = new Map<string, { signature: string, statements: string[] }>()

/**
 * An in-memory SQLite client for app tests. It applies the Drizzle Kit migrations of `migrationsDir`, relative to `root`, before the first
 * query, so each test starts with the tables of the app and no rows. Drizzle needs the client synchronously, so this
 * one waits for the real client inside each call.
 */
export function createTestDatabaseClient(root: string, migrationsDir: string): Client {
  const ready = (async () => {
    const [{ createClient }, fs, { resolve }] = await Promise.all([
      import("@libsql/client"),
      import("node:fs"),
      import("node:path"),
    ])
    const migrationsFolder = resolve(root, migrationsDir)
    const signature = migrationsFolderSignature(migrationsFolder, fs)
    let allStatements: string[]
    const cached = cachedSqliteTestStatements.get(migrationsFolder)
    if (cached && cached.signature === signature) {
      allStatements = cached.statements
    }
    else {
      const layout = readOldMigrationsLayout(migrationsFolder, fs)
      if (layout) throw databaseErrorDiagnostics.DATABASE_MIGRATIONS_OLD_LAYOUT({ dir: migrationsFolder, layout })
      allStatements = []
      if (fs.existsSync(migrationsFolder)) {
        const { readMigrationFiles } = await import("drizzle-orm/migrator")
        for (const migration of readMigrationFiles({ migrationsFolder })) {
          for (const part of migration.sql) allStatements.push(...migrationParts(part, "sqlite"))
        }
      }
      cachedSqliteTestStatements.set(migrationsFolder, { signature, statements: allStatements })
    }
    const client = createClient({ url: ":memory:" })
    if (allStatements.length) await client.migrate(allStatements)
    return client
  })()

  let closed = false
  return {
    get closed() { return closed },
    protocol: "file",
    async batch(statements: InStatement[], mode?: TransactionMode): Promise<ResultSet[]> { return await (await ready).batch(statements, mode) },
    close() {
      closed = true
      void ready.then(client => client.close(), () => {})
    },
    async execute(statement: InStatement | string, args?: InValue[]): Promise<ResultSet> {
      const client = await ready
      return typeof statement === "string" && args ? await client.execute(statement, args) : await client.execute(statement)
    },
    async executeMultiple(sql: string): Promise<void> { await (await ready).executeMultiple(sql) },
    async migrate(statements: InStatement[]): Promise<ResultSet[]> { return await (await ready).migrate(statements) },
    async reconnect(): Promise<void> { await (await ready).reconnect() },
    async sync(): Promise<undefined> { return undefined },
    async transaction(mode?: TransactionMode): Promise<Transaction> { return await (await ready).transaction(mode) },
  }
}
