import { DatabaseSync } from "node:sqlite"
import { SQLiteDialect } from "drizzle-orm/sqlite-core"
import { createAuthEventsPlugin } from "../src/event-plugin.ts"
import type { AuthEventsConfiguration } from "../src/events.ts"
import type { SQL } from "drizzle-orm"
import type { EnvDatabase } from "@vite-hub/env/database"

export function eventDatabase(path = ":memory:") {
  const sqlite = new DatabaseSync(path)
  const dialect = new SQLiteDialect()
  const queries: string[] = []
  const statement = (query: SQL) => {
    const compiled = dialect.sqlToQuery(query)
    queries.push(compiled.sql)
    const params = compiled.params.map((value: unknown) => {
      if (value === null || typeof value === "number" || typeof value === "string") return value
      throw new TypeError("Unexpected SQLite parameter")
    })
    return { query: sqlite.prepare(compiled.sql), params }
  }
  const db: EnvDatabase = {
    all(query) { const compiled = statement(query); return compiled.query.all(...compiled.params) },
    run(query) { const compiled = statement(query); return compiled.query.run(...compiled.params) },
  }
  return { db, sqlite, queries }
}

export async function recordSignUp(options: AuthEventsConfiguration) {
  const init = createAuthEventsPlugin(options).init?.({} as never)
  const hooks = (init as { options: { databaseHooks: { user: { create: { after: (user: { id: string }, ctx: null) => Promise<void> } } } } }).options.databaseHooks
  await hooks.user.create.after({ id: "user-1" }, null)
}
