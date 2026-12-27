import { describe, expect, it } from "vitest"

import { array, defineCollection } from "../src/index.ts"
import { mcpResources } from "../src/mcp.ts"

describe("10WH r7 source optimizations", () => {
  it("filters large expected value lists case-insensitively with Set lookup", async () => {
    const docs = Array.from({ length: 1_000 }, (_, i) => ({
      id: `Doc-${i}`,
      tags: [`Tag-${i % 10}`, `Group-${i % 50}`],
    }))
    const collection = defineCollection({
      source: array(docs, { filters: ["id", "tags"], maxLimit: 1_000 }),
      route: false,
    })

    const queryIds = Array.from({ length: 1_000 }, (_, i) => i === 777 ? "doc-777" : `missing-${i}`)
    const page = await collection.page({ limit: 50, query: { id: queryIds } })
    expect(page.total).toBe(1)
    expect(page.items.map(item => item.id)).toEqual(["Doc-777"])

    const multi = await collection.page({ limit: 50, query: { id: ["DOC-5", "doc-9", "doc-5"] } })
    expect(multi.total).toBe(2)
    expect(multi.items.map(item => item.id)).toEqual(["Doc-5", "Doc-9"])
  })

  it("bounds mcpResources getItems readResource concurrency on both cold and cached entry maps", async () => {
    let active = 0
    let maxActive = 0
    const resources = Array.from({ length: 32 }, (_, i) => ({
      mimeType: "text/plain",
      name: `doc-${i}`,
      uri: `file:///docs/doc-${i}.txt`,
    }))
    const client = {
      async listResources() {
        return { resources }
      },
      async readResource({ uri }: { uri: string }) {
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise(resolve => setTimeout(resolve, 4))
        active--
        return { contents: [{ mimeType: "text/plain", text: `body:${uri}`, uri }] }
      },
    }

    const source = mcpResources({ server: client })
    const coldItems = await source.getItems!({ rootDir: "" })
    expect(coldItems).toHaveLength(32)
    expect(maxActive).toBeGreaterThan(1)
    expect(maxActive).toBeLessThanOrEqual(8)

    active = 0
    maxActive = 0
    const ctx = { rootDir: "" }
    await source.getKeys(ctx)
    const cachedItems = await source.getItems!(ctx)
    expect(cachedItems).toHaveLength(32)
    expect(maxActive).toBeGreaterThan(1)
    expect(maxActive).toBeLessThanOrEqual(8)
  })
})
