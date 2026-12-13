import fc from "fast-check"
import * as v from "valibot"
import { describe, expect, it } from "vitest"

import { hostileKey, propertyRuns } from "../../internal/test-utils/property.ts"
import { fieldErrors, submitForm } from "../src/client.ts"
import { createMemoryFormsStore, defineForm, handleFormRequest } from "../src/index.ts"

const name = fc.oneof(fc.constantFrom(...Object.getOwnPropertyNames(Object.prototype)), hostileKey).filter(key => key.length > 0)

describe("fieldErrors (#6889)", () => {
  it("keeps the first message for every field name", () => {
    fc.assert(fc.property(name, fc.string(), fc.string(), (key, message, later) => {
      const errors = fieldErrors({ issues: [{ message, path: [key] }, { message: later, path: [key] }] })
      expect(Object.getPrototypeOf(errors)).toBe(Object.prototype)
      expect(Object.entries(errors)).toEqual([[key, message]])
    }), propertyRuns())
  })

  it("shows validation errors for constructor and toString after submission", async () => {
    const form = defineForm({
      schema: v.object({
        constructor: v.pipe(v.string(), v.minLength(2, "Enter a constructor.")),
        toString: v.pipe(v.string(), v.minLength(2, "Enter a label.")),
      }),
    })
    const [error] = await submitForm("feedback", { constructor: "x", toString: "y" }, {
      fetch: async (input, init) => handleFormRequest("feedback", form, new Request(new URL(String(input), "https://site.test"), init), { store: createMemoryFormsStore() }),
    })
    expect(error?.status).toBe(400)
    const errors = fieldErrors(error)
    expect(errors).toEqual({ constructor: "Enter a constructor.", toString: "Enter a label." })
  })
})
