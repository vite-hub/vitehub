import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { hasKit0UniqueIndexes, recordUniqueIndexesAsConstraints } from "../src/internal/snapshot-uniques.ts"

import type { SqliteSnapshot } from "../src/internal/snapshot-uniques.ts"

const tables = ["users", "posts", "tags"]
const columns = ["email", "slug", "name"]
const pairs = tables.flatMap(table => columns.map(column => ({ column, table })))

const flag = fc.boolean()
const pairState = fc.record({
  inSchemaAsConstraint: flag,
  inSchemaAsIndex: flag,
  kind: fc.constantFrom("unique", "plain", "partial", "other-name", "absent"),
})
const state = fc.array(pairState, { minLength: pairs.length, maxLength: pairs.length })

function build(states: Array<typeof pairState extends fc.Arbitrary<infer T> ? T : never>) {
  const snapshot: SqliteSnapshot = { ddl: [] }
  const schema: SqliteSnapshot = { ddl: [] }
  let expected = 0
  let kit0 = false
  for (const [index, { column, table }] of pairs.entries()) {
    const item = states[index]!
    const name = `${table}_${column}_unique`
    if (item.kind !== "absent") {
      snapshot.ddl.push({
        columns: [column],
        entityType: "indexes",
        isUnique: item.kind !== "plain",
        name: item.kind === "other-name" ? `${table}_${column}_idx` : name,
        table,
        where: item.kind === "partial" ? "x > 1" : null,
      })
    }
    if (item.inSchemaAsConstraint) schema.ddl.push({ columns: [column], entityType: "uniques", name, table })
    if (item.inSchemaAsIndex) schema.ddl.push({ columns: [column], entityType: "indexes", name: item.kind === "other-name" ? `${table}_${column}_idx` : name, table })
    if (item.kind === "unique" || item.kind === "other-name") {
      if (item.inSchemaAsConstraint && !item.inSchemaAsIndex) expected++
    }
    if (item.kind === "unique") kit0 = true
  }
  return { expected, kit0, schema, snapshot }
}

describe("snapshot unique indexes of Drizzle Kit 0.x (#4458, #4748)", () => {
  it("replaces each unique index that the schema declares as a UNIQUE constraint, and nothing else", () => {
    fc.assert(fc.property(state, (states) => {
      const { expected, schema, snapshot } = build(states)
      const before = snapshot.ddl.map(entity => ({ ...entity }))
      const replaced = recordUniqueIndexesAsConstraints(snapshot, schema)
      expect(replaced).toBe(expected)
      expect(snapshot.ddl).toHaveLength(before.length)
      expect(snapshot.ddl.filter(entity => entity.entityType === "uniques")).toHaveLength(expected)
      for (const [index, entity] of snapshot.ddl.entries()) if (entity.entityType === "indexes") expect(entity).toEqual(before[index])
    }), propertyRuns())
  })

  it("is idempotent: a second run replaces nothing", () => {
    fc.assert(fc.property(state, (states) => {
      const { schema, snapshot } = build(states)
      recordUniqueIndexesAsConstraints(snapshot, schema)
      const once = structuredClone(snapshot)
      expect(recordUniqueIndexesAsConstraints(snapshot, schema)).toBe(0)
      expect(snapshot).toEqual(once)
    }), propertyRuns())
  })

  it("reports a Kit 0.x unique index exactly when a whole-table unique index has a name that ends in _unique", () => {
    fc.assert(fc.property(state, (states) => {
      const { kit0, snapshot } = build(states)
      expect(hasKit0UniqueIndexes(snapshot)).toBe(kit0)
    }), propertyRuns())
  })
})
