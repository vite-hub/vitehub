import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { collectDurability } from "../src/durability.ts"

import type { Durability } from "../src/durability.ts"

const name = fc.constantFrom(undefined, "default", "main", "analytics")
const report = fc.record({ name, store: fc.constantFrom("postgres", "sqlite", "d1") })

describe("collectDurability() properties", () => {
  it("finds the report with the name, else the only report when the caller asks for it (#5252)", () => {
    fc.assert(fc.property(fc.array(report, { maxLength: 3 }), name, fc.boolean(), (databases, wanted, onlyIfUnambiguous) => {
      const reports: Durability[] = databases.map(({ name, store }) => ({ name, primitive: "database", reason: "test", scope: "shared", store }))
      let found: Durability | undefined
      collectDurability([
        { primitive: "database", report: () => reports },
        {
          primitive: "kv",
          report: (context) => {
            found = context.find("database", wanted, onlyIfUnambiguous)
            return []
          },
        },
      ], {})
      const named = reports.find(entry => (entry.name ?? "default") === (wanted ?? "default"))
      expect(found).toBe(named ?? (onlyIfUnambiguous && reports.length === 1 ? reports[0] : undefined))
    }), propertyRuns())
  })
})
