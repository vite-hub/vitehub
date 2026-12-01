import * as v from "valibot"
import { describe, expect, it } from "vitest"
import { z } from "zod"

import { createMemoryFormsStore, defineForm, handleFormRequest } from "../src/index.ts"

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

describe("native posts: empty optional text (#5947)", () => {
  const schemas = {
    valibot: v.object({ name: v.string(), email: v.optional(v.pipe(v.string(), v.email())), site: v.optional(v.pipe(v.string(), v.url())) }),
    zod: z.object({ name: z.string(), email: z.email().optional(), site: z.url().optional() }),
  }

  it.each(Object.entries(schemas))("drops an empty optional email and URL with %s", async (_vendor, schema) => {
    expect(await nativePost(schema, new URLSearchParams({ name: "Ada", email: "", site: "" }))).toEqual({ status: 201, data: { name: "Ada" } })
  })

  it.each(Object.entries(schemas))("keeps an empty required string with %s", async (_vendor, schema) => {
    expect(await nativePost(schema, new URLSearchParams({ name: "" }))).toEqual({ status: 201, data: { name: "" } })
  })
})
