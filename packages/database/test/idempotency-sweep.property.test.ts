import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import fc from "fast-check"
import { afterEach, describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { runIdempotent } from "../src/runtime/idempotency.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("idempotency key sweep (#5310)", () => {
  it("runs the call once and returns its value when the sweep of expired keys fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    await fc.assert(fc.asyncProperty(fc.string({ minLength: 1, maxLength: 12 }), fc.jsonValue().map(item => JSON.parse(JSON.stringify(item)) as unknown), async (key, value) => {
      const client = createClient({ url: ":memory:" })
      try {
        const db = drizzle({ client })
        const all = db.all.bind(db)
        db.all = (async (statement: Parameters<typeof all>[0]) => {
          const text = JSON.stringify(statement)
          if (text.includes("DELETE")) throw new Error("sweep failed")
          return all(statement)
        }) as typeof db.all
        let calls = 0
        const [error, result] = await runIdempotent(db, key, () => { calls++; return value })
        expect(error).toBeUndefined()
        expect(calls).toBe(1)
        expect(result).toEqual(value)
      }
      finally {
        client.close()
      }
    }), propertyRuns())
  })
})
