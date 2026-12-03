import { describe, expect, it } from "vitest"

import { markKit0CasedUniqueNames } from "../src/internal/snapshot-uniques.ts"

describe("markKit0CasedUniqueNames", () => {
  it("marks only the unique names that Drizzle Kit 0.x made from a cased key", () => {
    const unique = (name: string, columns: string[]) => ({ entityType: "uniques", table: "users", name, nameExplicit: true, columns })
    const snapshot = { ddl: [
      unique("users_emailAddress_unique", ["email_address"]),
      unique("users_display_name_unique", ["display_name"]),
      unique("users_email_key", ["email_address"]),
      unique("users_legacyId_unique", ["external_id"]),
      { entityType: "indexes", table: "users", name: "users_emailAddress_unique", nameExplicit: true, columns: ["email_address"] },
    ] }

    expect(markKit0CasedUniqueNames(snapshot)).toBe(2)
    expect(snapshot.ddl.map(entity => entity.nameExplicit)).toEqual([false, false, true, true, true])
  })
})
