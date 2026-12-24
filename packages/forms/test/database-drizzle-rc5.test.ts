import { PGlite } from "@electric-sql/pglite"
import { drizzle } from "drizzle-orm/pglite"
import { expect, it, vi } from "vitest"

vi.mock("drizzle-orm/pg-core", async importActual => {
  const { PgDatabase: _omitted, ...rc5Exports } = await importActual<Record<string, unknown>>()
  return rc5Exports
})

it("stores submissions in Postgres when drizzle-orm does not export PgDatabase, as in 1.0.0-rc.5", async () => {
  const { createDrizzleFormsStore, formsPostgresTables } = await import("../src/database.ts")
  const client = new PGlite()
  await client.exec(`${formsPostgresTables.join(";\n")};`)
  const store = createDrizzleFormsStore(drizzle({ client }))
  const row = { id: "a", form: "contact", data: { message: "Hi" }, page: "/", anchor: null, user: null, status: "open", createdAt: 1, updatedAt: 1 } as const
  await expect(store.insert(row)).resolves.toBe(true)
  await expect(store.list()).resolves.toMatchObject([{ id: "a" }])
  await client.close()
})
