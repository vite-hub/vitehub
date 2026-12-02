import * as v from "valibot"
import { describe, expect, it } from "vitest"
import { z } from "zod"

import { createMemoryFormsStore, defineForm, handleFormRequest } from "../src/index.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"

const origin = "https://site.test"

async function nativePost(schema: StandardSchemaV1, body: URLSearchParams) {
  const store = createMemoryFormsStore()
  const response = await handleFormRequest("topics", defineForm({ schema }), new Request(`${origin}/_vitehub/forms/topics`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin, accept: "application/json" },
    body,
  }), { store })
  return { status: response.status, data: (await store.list())[0]?.data }
}

describe("native posts: a checkbox group (#5948)", () => {
  const schemas = {
    valibot: v.object({ topics: v.array(v.picklist(["news", "jobs"])), seats: v.optional(v.array(v.number())) }),
    zod: z.object({ topics: z.array(z.enum(["news", "jobs"])), seats: z.array(z.number()).optional() }),
  }

  it.each(Object.entries(schemas))("decodes two, one, or no ticked boxes with %s", async (_vendor, schema) => {
    expect(await nativePost(schema, new URLSearchParams([["topics", "news"], ["topics", "jobs"]]))).toEqual({ status: 201, data: { topics: ["news", "jobs"] } })
    expect(await nativePost(schema, new URLSearchParams([["topics", "news"]]))).toEqual({ status: 201, data: { topics: ["news"] } })
    expect(await nativePost(schema, new URLSearchParams())).toEqual({ status: 201, data: { topics: [] } })
  })

  it.each(Object.entries(schemas))("decodes each item to its type, and leaves out an optional list with %s", async (_vendor, schema) => {
    expect(await nativePost(schema, new URLSearchParams([["seats", "2"]]))).toEqual({ status: 201, data: { topics: [], seats: [2] } })
    expect(await nativePost(schema, new URLSearchParams([["topics", "other"]]))).toMatchObject({ status: 400 })
  })

  it("leaves tuple prefixes alone when the tuple has a rest schema", async () => {
    const schema = z.object({ address: z.tuple([z.string(), z.string()], z.number()) })
    const body = new URLSearchParams([["address", "Main St"], ["address", "Springfield"]])
    expect(await nativePost(schema, body)).toEqual({ status: 201, data: { address: ["Main St", "Springfield"] } })
  })

  it("supplies empty arrays for required Valibot keys and preserves defaults for omittable keys", async () => {
    const schema = v.object({
      nullable: v.nullable(v.optional(v.array(v.string()))),
      undefinedable: v.undefinedable(v.array(v.string())),
      optional: v.optional(v.nullable(v.array(v.string())), ["news"]),
      exactOptional: v.exactOptional(v.array(v.string()), ["news"]),
      nullish: v.nullish(v.array(v.string()), ["news"]),
      fallback: v.fallback(v.array(v.string()), ["news"]),
    })
    expect(await nativePost(schema, new URLSearchParams())).toEqual({
      status: 201,
      data: { nullable: [], undefinedable: [], optional: ["news"], exactOptional: ["news"], nullish: ["news"], fallback: ["news"] },
    })
  })
})
