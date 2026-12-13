import fc from "fast-check"
import { expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { array, defineCollection } from "../src/index.ts"

it("keeps filtered and searched pages intact across host locales (#6956)", async () => {
  const lower = String.prototype.toLocaleLowerCase
  let host = "en-US"
  const locale = vi.spyOn(String.prototype, "toLocaleLowerCase").mockImplementation(function (this: string, locales) {
    return lower.call(this, locales ?? host)
  })
  try {
    await fc.assert(fc.asyncProperty(
      fc.constantFrom("İstanbul", "IĞDIR", "İZMİR", "GUIDE"),
      fc.boolean(),
      fc.boolean(),
      fc.integer({ min: 1, max: 8 }),
      async (city, search, lowercase, limit) => {
        host = "en-US"
        const items = Array.from({ length: limit + 1 }, (_, id) => ({ city, id }))
        const collection = defineCollection({
          route: false,
          source: array(items, { filters: ["city"], search: ["city"] }),
        })
        const value = lowercase ? city.toLowerCase() : city
        const query = await collection.parseQuery(search ? { search: value.slice(0, 3) } : { city: value })
        const first = await collection.page({ limit, query })
        host = "tr-TR"
        const second = await collection.page({ cursor: first.nextCursor!, limit, query })
        expect(second.total).toBe(items.length)
        expect([...first.items, ...second.items]).toEqual(items)
      },
    ), propertyRuns())
  }
  finally {
    locale.mockRestore()
  }
})
