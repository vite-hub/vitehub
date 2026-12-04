import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { migrationParts, splitSqlStatements } from "../src/internal/migration-sql.ts"

const comment = fc.constantFrom("-- note\n", "-- a; b\n", "/* block */", "/* x; y */", "-- DROP TABLE t;\n")
const statement = fc.nat({ max: 9 }).map(index => `CREATE TABLE t${index} (id integer);`)
const piece = fc.oneof(
  fc.record({ kind: fc.constant("comment" as const), text: comment }),
  fc.record({ kind: fc.constant("statement" as const), text: statement }),
)
const separator = fc.constantFrom("\n", "\n--> statement-breakpoint\n", " ", "\n\n")

const migration = fc.array(fc.tuple(piece, separator), { maxLength: 8 })

function render(list: Array<[{ kind: "comment" | "statement", text: string }, string]>) {
  return list.map(([item, glue]) => `${item.text}${glue}`).join("")
}

describe("migration parts (#3959, #5102)", () => {
  it("on SQLite, gives one part for each real statement and no part that holds only comments", () => {
    fc.assert(fc.property(migration, (list) => {
      const parts = migrationParts(render(list), "sqlite")
      const statements = list.filter(([item]) => item.kind === "statement").length
      expect(parts).toHaveLength(statements)
      for (const part of parts) expect(splitSqlStatements(part)).toHaveLength(1)
    }), propertyRuns())
  })

  it("on Postgres, gives no part that holds only comments", () => {
    fc.assert(fc.property(migration, (list) => {
      for (const part of migrationParts(render(list), "postgresql")) expect(splitSqlStatements(part, "postgresql").length).toBeGreaterThan(0)
    }), propertyRuns())
  })
})
