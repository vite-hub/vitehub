import * as v from "valibot"
import { describe, expect, it } from "vitest"
import { z } from "zod"

import { createMemoryFormsStore, defineForm, formFields, handleFormRequest } from "../src/index.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"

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
