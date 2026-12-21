import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { findDataLoss, withoutNewTableDataLoss } from "../src/internal/migration-sql.ts"

import type { DatabaseDialect } from "../src/types.ts"

const names = ["notes", "users", "tags", "posts"]
const loss = fc.constantFrom("drop", "truncate", "dropColumn", "delete")

const plan = fc.record({
  dialect: fc.constantFrom<DatabaseDialect>("sqlite", "postgresql"),
  tables: fc.array(fc.record({ created: fc.boolean(), createdBeforeLossMigration: fc.boolean(), loss }), { minLength: 1, maxLength: 4 }),
})

function name(dialect: DatabaseDialect, index: number) {
  return dialect === "sqlite" ? `\`${names[index]}\`` : `"public"."${names[index]}"`
}

function lossStatement(dialect: DatabaseDialect, index: number, kind: string) {
  const table = name(dialect, index)
  if (kind === "drop") return `DROP TABLE ${table};`
  if (kind === "truncate") return dialect === "sqlite" ? `DELETE FROM ${table};` : `TRUNCATE TABLE ONLY ${table};`
  if (kind === "delete") return `DELETE FROM ${table};`
  return `ALTER TABLE ${table} DROP COLUMN \`body\`;`.replaceAll("`", dialect === "sqlite" ? "`" : "\"")
}

describe("data loss in one run of pending migrations (#3269)", () => {
  it("keeps the loss on a table that existed before the run and drops it on a table that the run created first", () => {
    fc.assert(fc.property(plan, ({ dialect, tables }) => {
      const create = tables.flatMap((table, index) => table.created ? [{ index, statement: `CREATE TABLE ${name(dialect, index)} (id integer PRIMARY KEY NOT NULL, body text);`, early: table.createdBeforeLossMigration }] : [])
      const first = create.filter(item => item.early).map(item => item.statement)
      const second = [...create.filter(item => !item.early).map(item => item.statement), ...tables.map((table, index) => lossStatement(dialect, index, table.loss))]
      const run = [first, second].map(statements => ({ dataLoss: findDataLoss(statements, new Map(), undefined, dialect), statements }))
      const kept = withoutNewTableDataLoss(run, dialect).flatMap(migration => migration.dataLoss.map(item => item.statement))
      const expected = tables.flatMap((table, index) => table.created ? [] : [lossStatement(dialect, index, table.loss)])
      expect(kept.toSorted()).toEqual(expected.toSorted())
    }), propertyRuns())
  })
})

it("distinguishes PostgreSQL column expressions from copies of older rows (#7651)", () => {
  const column = fc.constantFrom("id", '"id("', '"as"', '"a)b"')
  const definition = fc.constantFrom(
    "integer GENERATED ALWAYS AS IDENTITY, stamp bigint DEFAULT extract(epoch FROM now())",
    "bigint DEFAULT CAST(extract(epoch FROM now()) AS bigint)",
  )
  fc.assert(fc.property(column, definition, fc.boolean(), (name, type, copy) => {
    const body = copy ? `(${name}) AS SELECT id FROM legacy` : `(${name} ${type})`
    const statements = [`CREATE TABLE notes ${body};`, "DROP TABLE notes;"]
    const dataLoss = findDataLoss(statements, new Map(), undefined, "postgresql")
    const [migration] = withoutNewTableDataLoss([{ statements, dataLoss }], "postgresql")
    expect(migration!.dataLoss).toHaveLength(copy ? 1 : 0)
  }), propertyRuns())
})
