import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { defineRelations } from "drizzle-orm"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import fc from "fast-check"
import { describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createCloudflareD1HttpResolver } from "../src/runtime/d1-http.ts"
import { createDrizzleSqliteAdapter } from "../src/runtime/drizzle-adapter.ts"

import type { BatchItem } from "drizzle-orm/batch"

const schema = {
  notes: sqliteTable("notes", {
    id: integer("id").primaryKey(),
    title: text("title").notNull(),
  }),
}

const size = fc.nat({ max: 5 })

describe("db.batch() of a list that the code builds (#4712)", () => {
  it("on a D1 binding, resolves an empty list without calling the binding and passes any other list through", async () => {
    await fc.assert(fc.asyncProperty(size, async (count) => {
      const statement = { all: async () => ({ results: [] }), bind: () => statement, raw: async () => [], run: async () => ({}) }
      const batch = vi.fn(async (statements: unknown[]) => {
        if (!statements.length) throw new Error("D1_ERROR: No SQL statements detected.")
        return statements.map(() => ({ results: [] }))
      })
      const binding = { batch, prepare: () => statement }
      const db = createDrizzleSqliteAdapter({ cloudflare: { binding: "DB" }, name: "default" }, defineRelations(schema), { missingConnection: "a D1 binding", requireRemoteUrl: true })
      const results = await runWithActiveCloudflareEnv({ DB: binding }, () => {
        const writes: BatchItem<"sqlite">[] = []
        for (let index = 0; index < count; index++) writes.push(db.delete(schema.notes))
        return db.batch(writes)
      })
      expect(results).toHaveLength(count)
      expect(batch).toHaveBeenCalledTimes(count ? 1 : 0)
    }), propertyRuns())
  })

  it("on D1 over HTTP, sends no request for an empty list and one request for any other list", async () => {
    await fc.assert(fc.asyncProperty(size, async (count) => {
      const request = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { batch?: unknown[] }
        const length = body.batch?.length ?? 1
        return Response.json({ success: true, result: Array.from({ length }, () => ({ success: true, results: { columns: [], rows: [] } })) })
      })
      const getDatabase = createCloudflareD1HttpResolver({
        cloudflare: { databaseId: "notes-id", http: { authToken: "token", url: "https://d1.example.com/raw" } },
        name: "default",
      }, defineRelations(schema), request as typeof fetch)
      const db = getDatabase()
      const writes: BatchItem<"sqlite">[] = []
      for (let index = 0; index < count; index++) writes.push(db.delete(schema.notes))
      const results = await db.batch(writes)
      expect(results).toHaveLength(count)
      expect(request).toHaveBeenCalledTimes(count ? 1 : 0)
    }), propertyRuns())
  })
})
