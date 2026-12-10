import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { d1DatabaseCapabilities, databaseCapabilitiesKey } from "../src/runtime/capabilities.ts"
import { createUseDatabase } from "../src/runtime/use-database.ts"

const databaseName = fc.oneof(
  fc.constantFrom("default", "main", "analytics", "toString", "__proto__", "constructor", "hasOwnProperty", ""),
  fc.string({ maxLength: 6 }),
)

const databaseNames = fc.uniqueArray(databaseName, { maxLength: 4 })

function registryOf(names: readonly string[]) {
  const databases: Record<string, { name: string }> = Object.create(null)
  for (const name of names) databases[name] = { name }
  return databases
}

function codeOf(call: () => unknown): string | undefined {
  try {
    call()
  }
  catch (error) {
    return error instanceof Error && "code" in error ? String(error.code) : "RAW"
  }
}

describe("useDatabase() (#3794)", () => {
  it("returns the Database of any configured name and throws DATABASE_NOT_FOUND for any other name", () => {
    fc.assert(fc.property(databaseNames, databaseName, (names, name) => {
      const useDatabase = createUseDatabase(registryOf(names), names)
      if (names.includes(name)) expect(useDatabase(name)).toEqual({ name })
      else expect(codeOf(() => useDatabase(name))).toBe("DATABASE_NOT_FOUND")
    }), propertyRuns())
  })

  it("throws DATABASE_NOT_FOUND for a name that is not a string, whatever the registry holds", () => {
    fc.assert(fc.property(databaseNames, fc.oneof(fc.integer(), fc.constant(Symbol("db")), fc.constant(null)), (names, name) => {
      const useDatabase = createUseDatabase(registryOf(names), names)
      expect(codeOf(() => useDatabase(name as PropertyKey))).toBe("DATABASE_NOT_FOUND")
    }), propertyRuns())
  })

  it("without a name returns default, else the only Database, else throws a catalog error", () => {
    fc.assert(fc.property(databaseNames, (names) => {
      const useDatabase = createUseDatabase(registryOf(names), names)
      if (names.includes("default")) expect(useDatabase()).toEqual({ name: "default" })
      else if (names.length === 1) expect(useDatabase()).toEqual({ name: names[0] })
      else expect(codeOf(() => useDatabase())).toBe(names.length ? "DATABASE_NAME_REQUIRED" : "DATABASE_NOT_FOUND")
    }), propertyRuns())
  })

  it("gives each entry the capabilities of its database", () => {
    const db = { [databaseCapabilitiesKey]: d1DatabaseCapabilities }
    const useDatabase = createUseDatabase({ main: { db } }, ["main"])
    expect(useDatabase("main").capabilities).toBe(d1DatabaseCapabilities)
    expect(useDatabase().capabilities.transaction).toBe(false)
  })
})
