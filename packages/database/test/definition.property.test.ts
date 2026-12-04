import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { defineDatabase } from "../src/definition.ts"

const allowed = new Set(["cloudflare", "connection", "name", "relations", "remote", "schema"])

const options = fc.record({
  connection: fc.option(fc.constant({ url: "file:app.sqlite" }), { nil: undefined }),
  name: fc.option(fc.constantFrom("default", "analytics", "a.b", "x-y_z"), { nil: undefined }),
}, { requiredKeys: [] })

const property = fc.oneof(
  fc.constantFrom("then", "default", "__esModule", "select", "insert", "run", "query", "batch", "$client", "db", "all", "toJSON", "constructor"),
  fc.string({ maxLength: 8 }),
)

describe("SQLite defineDatabase() result (#4309)", () => {
  it("has only the keys of the Definition, and reads any other key as undefined", () => {
    fc.assert(fc.property(options, property, (input, key) => {
      const definition = defineDatabase({ ...input, schema: {} } as never)
      for (const own of Reflect.ownKeys(definition)) expect(allowed.has(String(own))).toBe(true)
      if (!allowed.has(key) && !(key in Object.prototype)) expect(Reflect.get(definition, key)).toBeUndefined()
      expect(Reflect.get(definition, "then")).toBeUndefined()
    }), propertyRuns())
  })
})
