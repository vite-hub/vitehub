import { effectScope } from "vue"
import { expect, it } from "vitest"

import { defineCollection } from "../src/index.ts"
import { useCollection } from "../src/client.ts"

import type { CollectionFacets } from "../src/index.ts"

const definition = defineCollection(async () => ({ items: [], nextCursor: null }), { access: "public", pagination: "provider" })

declare global {
  interface ViteHubCollectionMap {
    "facet-rule": typeof definition
  }
}

async function onClient(facets: unknown): Promise<{ error?: unknown, facets?: unknown }> {
  const scope = effectScope()
  const collection = scope.run(() => useCollection("facet-rule", { immediate: false, request: async () => ({ facets, items: [], nextCursor: null }) }))!
  await collection.refresh()
  scope.stop()
  return { error: collection.error.value, facets: collection.facets.value }
}

async function onProvider(facets: unknown): Promise<{ error?: unknown, facets?: unknown }> {
  // @ts-expect-error -- The runtime rule must reject facets that the types forbid, so the loader returns an untyped value.
  const collection = defineCollection(async () => ({ facets, items: [], nextCursor: null }), { pagination: "provider", route: false })
  return await collection.page({ query: {} }).then(page => ({ facets: page.facets }), (error: unknown) => ({ error }))
}

const valid: CollectionFacets[] = [
  {},
  { kind: [] },
  { kind: [{ count: 0, value: "a" }, { count: 3, value: "" }], tag: [{ count: 1, value: "b" }] },
]

const invalid: unknown[] = [
  null,
  [],
  "kind",
  { kind: "a" },
  { kind: {} },
  { kind: [null] },
  { kind: ["a"] },
  { kind: [{ count: 1 }] },
  { kind: [{ count: 1, value: 1 }] },
  { kind: [{ count: -1, value: "a" }] },
  { kind: [{ count: 1.5, value: "a" }] },
  { kind: [{ count: "1", value: "a" }] },
  { kind: [{ count: Number.NaN, value: "a" }] },
  { kind: [{ count: 1, value: "a" }], tag: [{ count: 1, value: null }] },
]

it.each(valid)("keeps valid facets on the client and from a provider loader: %j", async (facets) => {
  expect(await onClient(facets)).toEqual({ error: null, facets })
  expect(await onProvider(facets)).toEqual({ facets })
})

it.each(invalid.map(facets => ({ facets })))("rejects malformed facets on the client and from a provider loader: %j", async ({ facets }) => {
  expect(await onClient(facets)).toMatchObject({ error: { code: "SOURCE_R0002", message: expect.stringContaining("facets must map fields") } })
  expect(await onProvider(facets)).toMatchObject({ error: { message: expect.stringContaining("facets must map fields") } })
})
