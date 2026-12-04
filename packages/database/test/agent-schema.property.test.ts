import { createClient } from "@libsql/client"
import fc from "fast-check"
import { drizzle } from "drizzle-orm/libsql"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createAgentDatabase } from "../src/runtime/agent.ts"

const prefix = fc.constantFrom("sqlite", "sqlit", "", "SQLITE", "Sqlite", "sqlite3", "sqliteX")
const middle = fc.constantFrom("X", "1", " ", "-", "%", "a", "Z", "$")
const tail = fc.string({ maxLength: 4, unit: fc.constantFrom(..."abcXYZ019 %-") })

const tableName = fc.tuple(prefix, middle, tail).map(([head, mid, rest]) => `${head}${head.toLowerCase() === "sqlite" ? mid : ""}${rest}x`)

const tableNames = fc.uniqueArray(tableName, { maxLength: 5, selector: name => name.toLowerCase() })

describe("schema inspection (#5373)", () => {
  it("lists every user table whose name starts with sqlite and a character other than an underscore, and no internal table", async () => {
    await fc.assert(fc.asyncProperty(tableNames, fc.boolean(), async (names, autoincrement) => {
      const client = createClient({ url: ":memory:" })
      try {
        for (const name of names) {
          await client.execute(`CREATE TABLE "${name}" (id INTEGER PRIMARY KEY${autoincrement ? " AUTOINCREMENT" : ""})`)
        }
        const database = createAgentDatabase({ default: { db: drizzle({ client }) } })
        const listed = (await database.schema() as Array<{ name: string }>).map(row => row.name).sort()
        expect(listed).toEqual([...names].sort())
      }
      finally {
        client.close()
      }
    }), propertyRuns())
  })
})
