import { describe, expect, it } from "vitest"

import { parsePartialSqliteSnapshot, parseSqliteSnapshot, tryParseSqliteSnapshot } from "../src/internal/cli-schemas.ts"
import { hasKit0UniqueIndexes, markKit0CasedUniqueNames, recordUniqueIndexesAsConstraints } from "../src/internal/snapshot-uniques.ts"

describe("converted SQLite snapshots", () => {
  it("preserves an unnamed composite primary key while recording a unique constraint", () => {
    const primaryKey = { entityType: "pks", table: "members", name: null, columns: ["team", "user"] }
    const index = { entityType: "indexes", table: "members", name: "members_email_unique", columns: ["email"], isUnique: true }
    const unique = { entityType: "uniques", table: "members", name: "members_email_unique", columns: ["email"] }
    const source = JSON.stringify({ ddl: [primaryKey, index] })
    const partial = parsePartialSqliteSnapshot(source)
    expect(hasKit0UniqueIndexes({ ddl: partial.ddl ?? [] })).toBe(true)
    const snapshot = parseSqliteSnapshot(source)
    const schema = tryParseSqliteSnapshot({ ddl: [unique] })
    expect(recordUniqueIndexesAsConstraints(snapshot, schema!)).toBe(1)
    expect(snapshot.ddl).toEqual([primaryKey, unique])
  })

  it.each(["indexes", "uniques"])("still validates the name of a %s row", (entityType) => {
    expect(() => parseSqliteSnapshot(JSON.stringify({ ddl: [{ entityType, name: null }] }))).toThrow()
  })
})

describe("markKit0CasedUniqueNames", () => {
  it("ignores snapshots without a DDL or delta array", () => {
    expect(markKit0CasedUniqueNames(null)).toEqual([])
    expect(markKit0CasedUniqueNames({ ddl: {}, deltas: "invalid" })).toEqual([])
  })

  it("marks only the unique names that Drizzle Kit 0.x made from a cased key", () => {
    const unique = (name: string, columns: string[]) => ({ entityType: "uniques", table: "users", name, nameExplicit: true, columns })
    const snapshot = { ddl: [
      unique("users_emailAddress_unique", ["email_address"]),
      unique("users_display_name_unique", ["display_name"]),
      unique("users_email_key", ["email_address"]),
      unique("users_legacyId_unique", ["external_id"]),
      { entityType: "indexes", table: "users", name: "users_emailAddress_unique", nameExplicit: true, columns: ["email_address"] },
    ] }

    expect(markKit0CasedUniqueNames(snapshot)).toEqual(["users_emailAddress_unique", "users_display_name_unique"])
    expect(snapshot.ddl.map(entity => entity.nameExplicit)).toEqual([false, false, true, true, true])
  })

  it("matches a table name with underscores, as in polar_order_polarId_unique", () => {
    const snapshot = { ddl: [
      { entityType: "uniques", table: "polar_order", name: "polar_order_polarId_unique", nameExplicit: true, columns: ["polar_id"] },
      { entityType: "uniques", table: "polar_order", name: "polar_order_checkoutID_unique", nameExplicit: true, columns: ["checkout_id"] },
    ] }

    expect(markKit0CasedUniqueNames(snapshot)).toEqual(["polar_order_polarId_unique", "polar_order_checkoutID_unique"])
  })
})
