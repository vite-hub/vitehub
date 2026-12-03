import { describe, expect, it } from "vitest"

import { markKit0CasedUniqueNames } from "../src/internal/snapshot-uniques.ts"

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
