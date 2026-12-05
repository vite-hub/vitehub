import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { DatabaseMigrationStatus } from "@vite-hub/database"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "@vite-hub/agent/server"
import { operationCliPath } from "@vite-hub/internal/operations"

import { consoleState } from "../src/console/internal.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleOperations } from "../src/console/runtime/server/operation-contributions.ts"
import { installConsoleDatabase } from "../src/console/runtime/server/database.ts"
import { installConsoleInvocations } from "../src/console/runtime/server/invocations.ts"
import { consoleOperationModules } from "../src/console/operation-modules.ts"
import { agentConsoleOperations } from "../src/agent/console/operations.ts"
import { databaseConsoleOperations } from "../src/database/console/operations.ts"
import { installViteHubConsoleOperations } from "./support/console-operations.ts"
import { handleConsoleRpcRequest } from "./support/console-rpc.ts"
import { operationRpcBody, operationRpcResponseResult } from "../../internal/test-utils/operation-rpc.ts"

const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull().unique(),
})
const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  authorId: integer("author_id").notNull().references(() => users.id),
  title: text("title").notNull(),
})
const schema = { posts, users }
const clients: Array<ReturnType<typeof createClient>> = []

async function install(): Promise<void> {
  const client = createClient({ url: "file::memory:" })
  clients.push(client)
  const db = drizzle({ client })
  await client.execute("create table users (id integer primary key autoincrement, email text not null unique)")
  await client.execute("create table posts (id integer primary key autoincrement, author_id integer not null references users(id), title text not null)")
  await db.insert(users).values([{ email: "ada@example.com" }, { email: "grace@example.com" }, { email: "linus@example.com" }])
  await db.insert(posts).values({ authorId: 1, title: "First" })
  installConsoleDatabase("/project", { default: { db, schema } }, ["default"])
}

function call(operation: string, input: unknown = {}, headers: Record<string, string> = {}) {
  return handleConsoleRpcRequest(new Request("http://vitehub.local/_vitehub/rpc", {
    body: operationRpcBody(operation, input),
    headers: { "content-type": "application/json", [consoleRpcHeader]: "1", ...headers },
    method: "POST",
  }))
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close()
  delete consoleState().database
  installConsoleAccess({ mode: "open" })
  installConsoleOperations([])
})

beforeEach(async () => {
  await installViteHubConsoleOperations()
})

describe("database operations", () => {
  it("puts the table commands under `vitehub database`", () => {
    const paths = databaseConsoleOperations.filter(operation => operation.name.startsWith("databases.")).map(operation => ({ name: operation.name, ...operationCliPath(operation) }))
    expect(paths).toEqual([
      { command: "rows", name: "databases.browse", namespace: "database" },
      { command: "migrations", name: "databases.migrations", namespace: "database" },
      { command: "tables", name: "databases.tables", namespace: "database" },
    ])
  })

  it("serves the operations of the Database module that an app with only the databases section registers", async () => {
    const enabled = consoleOperationModules.filter(entry => entry.enabled({ documents: false, sections: ["databases"], site: false }))
    expect(enabled.map(entry => entry.export)).toEqual(["databaseConsoleOperations"])
    installConsoleOperations([{ operations: (await Promise.all(enabled.map(entry => entry.load()))).flat(), plugin: "vite-hub" }])
    await install()

    const tables = await call("databases.tables")
    expect(tables.status).toBe(200)
    await expect(operationRpcResponseResult(tables)).resolves.toMatchObject({ ok: true, value: { database: "default" } })
    expect((await call("agents.list")).status).toBe(404)
  })

  it("lists the tables with their columns and relationships, and no rows", async () => {
    await install()

    const response = await call("databases.tables")

    expect(response.status).toBe(200)
    const { value } = await operationRpcResponseResult(response) as { value: Record<string, unknown> }
    expect(Object.keys(value).sort()).toEqual(["database", "databases", "relationships", "tables"])
    expect(value).toMatchObject({
      database: "default",
      databases: ["default"],
      relationships: [{ from: { column: "author_id", table: "posts" }, to: { column: "id", table: "users" } }],
    })
    expect((value.tables as Array<{ name: string }>).map(table => table.name)).toEqual(["posts", "users"])
  })

  it("lists the migration status of each database, or one, and reads it under a read-only grant", async () => {
    await install()
    const status: DatabaseMigrationStatus[] = [{ allowDataLoss: false, database: "default", dialect: "sqlite", migrations: [{ name: "0000_init", state: "applied" }, { dataLoss: [{ reason: "drops a column", statement: "ALTER TABLE `users` DROP COLUMN `nickname`" }], name: "0001_drop", state: "pending" }] }]
    const asked: Array<string | undefined> = []
    installConsoleDatabase("/project", consoleState().database!.databases, ["default"], async (name) => {
      asked.push(name)
      return status
    })

    const all = await call("databases.migrations")
    expect(all.status).toBe(200)
    await expect(operationRpcResponseResult(all)).resolves.toMatchObject({ ok: true, value: { databases: status } })
    expect((await call("databases.migrations", { database: "default" })).status).toBe(200)
    expect(asked).toEqual([undefined, "default"])

    const missing = await call("databases.migrations", { database: "other" })
    expect(missing.status).toBe(404)
    await expect(operationRpcResponseResult(missing)).resolves.toMatchObject({ message: 'The app has no database "other".', ok: false })

    installConsoleAccess({ authorize: () => ({ sections: ["databases:read"] }), mode: "open" })
    expect((await call("databases.migrations")).status).toBe(200)
    installConsoleAccess({ authorize: () => ({ sections: ["env"] }), mode: "open" })
    expect((await call("databases.migrations")).status).toBe(403)
  })

  it("says so when the build does not report migrations", async () => {
    await install()
    const response = await call("databases.migrations")
    expect(response.status).toBe(404)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ message: "This build does not report migrations.", ok: false })
  })

  it("reads one page of rows, sorted and searched, and caps the limit", async () => {
    await install()

    const page = await operationRpcResponseResult(await call("databases.browse", { direction: "desc", limit: 2, sort: "email", table: "users" })) as { value: { rows: Array<Record<string, { value: string }>>, total: number } }
    expect(page.value.total).toBe(3)
    expect(page.value.rows.map(row => row.email!.value)).toEqual(["linus@example.com", "grace@example.com"])

    const search = await operationRpcResponseResult(await call("databases.browse", { search: "ada", table: "users" })) as { value: { rows: unknown[], total: number } }
    expect(search.value).toMatchObject({ total: 1 })

    const capped = await call("databases.browse", { limit: 1_000, table: "users" })
    expect(capped.status).toBe(400)
  })

  it("fails a command that names a table that does not exist, but not the Console page", async () => {
    await install()

    const cli = await call("databases.browse", { table: "missing" }, { "x-vitehub-surface": "cli" })
    expect(cli.status).toBe(404)
    await expect(operationRpcResponseResult(cli)).resolves.toMatchObject({ message: 'The database has no table "missing".', ok: false })

    const console_ = await call("databases.browse", { table: "missing" })
    expect(console_.status).toBe(200)
  })

  it("reads under a read-only grant and is denied without the section", async () => {
    await install()

    installConsoleAccess({ authorize: () => ({ sections: ["databases:read"] }), mode: "open" })
    expect((await call("databases.tables")).status).toBe(200)
    expect((await call("databases.browse", { table: "users" })).status).toBe(200)

    installConsoleAccess({ authorize: () => ({ sections: ["kv"] }), mode: "open" })
    expect((await call("databases.tables")).status).toBe(403)
    expect((await call("databases.browse", { table: "users" })).status).toBe(403)
  })
})

describe("usage operation", () => {
  it("serves fresh journal usage through the Agent owner module", async () => {
    const enabled = consoleOperationModules.filter(entry => entry.enabled({ documents: false, sections: ["agents", "usage"], site: false }))
    installConsoleOperations([{ operations: (await Promise.all(enabled.map(entry => entry.load()))).flat(), plugin: "vite-hub" }])
    const store = createMemoryAgentInvocationStore()
    installConsoleInvocations("/project", defineAgentInvocations({ store }))
    try {
      await expect(operationRpcResponseResult(await call("invocations.usage"))).resolves.toMatchObject({ ok: true, value: { available: false } })
      const timestamp = new Date().toISOString()
      await store.create({
        agentName: "bot",
        completedAt: timestamp,
        createdAt: timestamp,
        id: "usage-run",
        observations: [{
          attributes: { "usage.record": { usage: { totalTokens: 5 } } },
          name: "agent.invocation.finish",
          sequence: 1,
          timestamp,
          type: "run",
        }],
        status: "completed",
        traceId: "trace:usage-run",
        updatedAt: timestamp,
      })
      await expect(operationRpcResponseResult(await call("invocations.usage"))).resolves.toMatchObject({ ok: true, value: { totals: { invocations: 1, totalTokens: 5 } } })
    } finally {
      delete consoleState().invocations
    }
  })

  it("reads the Usage section, and is `vitehub agent usage`", () => {
    const usage = agentConsoleOperations.find(operation => operation.name === "invocations.usage")
    expect(usage).toMatchObject({ kind: "read", section: "usage" })
    expect(usage && operationCliPath(usage)).toEqual({ command: "usage", namespace: "agent" })
    expect((usage?.cli || undefined)?.default).toBeUndefined()
  })
})
