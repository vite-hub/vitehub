import * as v from "valibot"
import { describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { coerceFormFields, collectFields } from "../src/fields.ts"
import { createMemoryFormsStore, defineForm, formFields, handleFormRequest } from "../src/index.ts"

import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"

const origin = "https://site.test"

async function nativePost(schema: StandardSchemaV1, body: URLSearchParams) {
  const store = createMemoryFormsStore()
  const response = await handleFormRequest("signup", defineForm({ schema }), new Request(`${origin}/_vitehub/forms/signup`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin, accept: "application/json" },
    body,
  }), { store })
  return { status: response.status, data: (await store.list())[0]?.data }
}

describe("native posts decode each field on its own (#5949)", () => {
  it.each([
    ["Zod", z.object({ agree: z.boolean(), seats: z.number() })],
    ["Zod with a date field", z.object({ agree: z.boolean(), seats: z.number(), from: z.coerce.date().optional() })],
    ["Valibot strictObject", v.strictObject({ agree: v.boolean(), seats: v.number() })],
    ["Valibot looseObject", v.looseObject({ agree: v.boolean(), seats: v.number() })],
  ])("decodes the boolean and number of %s", async (_name, schema) => {
    expect(await nativePost(schema, new URLSearchParams({ agree: "on", seats: "3" }))).toEqual({ status: 201, data: { agree: true, seats: 3 } })
  })

  it("still names the field that a surface cannot draw", () => {
    expect(() => formFields(z.object({ seats: z.number(), from: z.coerce.date() }))).toThrow(expect.objectContaining({ code: "FORMS_FIELD_NOT_DRAWABLE", message: expect.stringContaining("from") }))
  })

  it("leaves a lossy literal untouched while decoding its sibling", async () => {
    const schema = z.object({ choice: z.literal([1n, "1"]), seats: z.number() })
    expect(await nativePost(schema, new URLSearchParams({ choice: "1", seats: "3" }))).toEqual({ status: 201, data: { choice: "1", seats: 3 } })
    expect(() => formFields(schema)).toThrow(expect.objectContaining({ code: "FORMS_FIELD_NOT_DRAWABLE", message: expect.stringContaining("choice") }))
  })
})

describe("collectFields memoization", () => {
  function trackedJsonSchema(): { schema: StandardSchemaV1 & StandardJSONSchemaV1, inputSpy: ReturnType<typeof vi.fn> } {
    const base = z.object({
      seats: z.number(),
      agree: z.boolean(),
      plan: z.enum(["starter", "pro"]),
    })
    const inputSpy = vi.fn((options: StandardJSONSchemaV1.Options) => base["~standard"].jsonSchema.input(options))
    const schema: StandardSchemaV1 & StandardJSONSchemaV1 = {
      "~standard": {
        ...base["~standard"],
        jsonSchema: {
          ...base["~standard"].jsonSchema,
          input: inputSpy,
        },
      },
    }
    return { schema, inputSpy }
  }

  it("compiles a schema once across formFields, defineForm, coerceFormFields, and handleFormRequest", async () => {
    const { schema, inputSpy } = trackedJsonSchema()
    const form = defineForm({ schema })

    const first = formFields(schema)
    const second = formFields(form)
    expect(second).toEqual(first)
    expect(collectFields(schema)).toBe(collectFields(form))

    const values: Record<string, unknown> = { seats: "4", agree: "on", plan: "pro" }
    coerceFormFields(schema, values)
    expect(values).toEqual({ seats: 4, agree: true, plan: "pro" })

    const response = await nativePost(schema, new URLSearchParams({ seats: "5", agree: "on", plan: "starter" }))
    expect(response).toEqual({ status: 201, data: { seats: 5, agree: true, plan: "starter" } })
    expect(inputSpy).toHaveBeenCalledTimes(1)
  })

  it("caches distinct schema objects independently", () => {
    const first = trackedJsonSchema()
    const second = trackedJsonSchema()

    expect(formFields(first.schema)).toEqual(formFields(second.schema))
    expect(first.inputSpy).toHaveBeenCalledTimes(1)
    expect(second.inputSpy).toHaveBeenCalledTimes(1)
  })

  it("returns defensive copies from formFields so caller mutations cannot corrupt cached fields", () => {
    const schema = v.object({
      plan: v.picklist(["starter", "pro"]),
      seats: v.number(),
    })

    const fields = formFields(schema)
    fields[0]!.label = "Tampered"
    ;(fields[0]!.options as string[]).push("enterprise")
    fields.push({ name: "injected", type: "string", label: "Injected", required: false })

    const fresh = formFields(schema)
    expect(fresh.map(field => field.name)).toEqual(["plan", "seats"])
    expect(fresh[0]?.label).toBe("Plan")
    expect(fresh[0]?.options).toEqual(["starter", "pro"])

    const values: Record<string, unknown> = { plan: "pro", seats: "7" }
    coerceFormFields(schema, values)
    expect(values).toEqual({ plan: "pro", seats: 7 })
  })
})
