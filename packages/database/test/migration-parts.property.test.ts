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
const breakpoint = "\n--> statement-breakpoint\n"
const separator = fc.constantFrom("\n", breakpoint, " ", "\n\n")

const migration = fc.array(fc.tuple(piece, separator), { maxLength: 8 })

function render(list: Array<[{ kind: "comment" | "statement", text: string }, string]>) {
  return list.map(([item, glue]) => `${item.text}${glue}`).join("")
}

describe("migration parts (#3959, #5102)", () => {
  it("on SQLite, gives one part for each real statement and no part that holds only comments", () => {
    fc.assert(fc.property(migration, (list) => {
      const parts = migrationParts(render(list), "sqlite")
      const expected = list.flatMap(([item]) => item.kind === "statement" ? [[item.text]] : [])
      expect(parts.map(part => splitSqlStatements(part))).toEqual(expected)
    }), propertyRuns())
  })

  it("on Postgres, keeps statements together between breakpoints and drops comment-only parts", () => {
    fc.assert(fc.property(migration, (list) => {
      const groups: string[][] = [[]]
      for (const [item, glue] of list) {
        if (item.kind === "statement") groups[groups.length - 1]!.push(item.text)
        if (glue === breakpoint) groups.push([])
      }
      const parts = migrationParts(render(list), "postgresql")
      expect(parts.map(part => splitSqlStatements(part, "postgresql"))).toEqual(groups.filter(group => group.length > 0))
    }), propertyRuns())
  })
})
