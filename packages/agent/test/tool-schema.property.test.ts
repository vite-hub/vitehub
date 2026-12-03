import fc from "fast-check"
import { jsonSchema } from "ai"
import { describe, expect, it } from "vitest"

import { hostileJson, propertyRuns } from "../../internal/test-utils/property.ts"
import { inspectAgentTools } from "../src/tool-inspection.ts"
import { agentToolJsonSchema } from "../src/tool-schema.ts"

import type { JSONSchema7 } from "json-schema"

const propertyName = fc.oneof(fc.constantFrom("id", "jsonSchema", "expand", "~standard", "constructor"), fc.string({ maxLength: 6 }))

const objectSchema: fc.Arbitrary<JSONSchema7> = fc.record({
  properties: fc.dictionary(propertyName, fc.constantFrom<JSONSchema7>({ type: "string" }, { type: "number" }, { type: "boolean" }, { items: { type: "string" }, type: "array" })),
  required: fc.array(propertyName, { maxLength: 3 }),
  type: fc.constant("object" as const),
}, { requiredKeys: ["type"] })

describe("agentToolJsonSchema() properties", () => {
  it("returns the JSON Schema inside an AI SDK jsonSchema() wrapper, for each tool schema (#4093)", () => {
    fc.assert(fc.property(objectSchema, (input) => {
      const schema = jsonSchema(input)
      expect(agentToolJsonSchema(schema as never, "input")).toEqual(input)
      expect(inspectAgentTools({ threads_get: { inputSchema: schema as never } })?.[0]?.inputSchema).toEqual(input)
    }), propertyRuns())
  })

  it("keeps a plain JSON Schema object as it is, even when it has a jsonSchema key (#4093)", () => {
    fc.assert(fc.property(objectSchema, hostileJson, (input, inner) => {
      const plain = { ...input, jsonSchema: inner } as never
      expect(agentToolJsonSchema(plain, "input")).toBe(plain)
    }), propertyRuns())
  })
})
