import fc from "fast-check"
import { expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { defineSource, useSource } from "../src/index.ts"

it("pages each distinct file key once, regardless of separator and loader order (#6957)", async () => {
  const keys = ["guide/api", "guide\\api", "guide//api", "guide/api/start.md", "guide/other/index.md", "guides/outside.md"]
  const expected = [
    { key: "guide//api", type: "file" },
    { key: "guide/api", type: "file" },
    { key: "guide/other", type: "directory" },
    { key: "guide\\api", type: "file" },
  ]
  await fc.assert(fc.asyncProperty(
    fc.shuffledSubarray(keys, { minLength: keys.length }),
    fc.integer({ min: 1, max: expected.length }),
    async (order, limit) => {
      const reader = useSource(defineSource({
        name: "docs",
        async getKeys() { return order },
        async getItem(key: string) { return { key, content: key } },
      }))
      let cursor: string | undefined
      for (let offset = 0; offset < expected.length; offset += limit) {
        const [error, page] = await reader.list("guide", { cursor, limit })
        expect(error).toBeUndefined()
        const items = expected.slice(offset, offset + limit)
        expect(page?.items).toEqual(items)
        expect(page?.cursor).toBe(offset + limit < expected.length ? items.at(-1)!.key : null)
        cursor = page?.cursor ?? undefined
      }
    },
  ), propertyRuns())
})
