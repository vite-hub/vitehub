import fc from "fast-check"
import { assert, expect, it } from "vitest"

import { hostileJson, propertyRuns } from "../../internal/test-utils/property.ts"
import { createWorkspaceAssets } from "../src/runtime/assets.ts"

it("keeps bundled bytes intact when a reader edits its copy (#6980)", async () => {
  await fc.assert(fc.asyncProperty(fc.uint8Array({ minLength: 1 }), async (bytes) => {
    const assets = createWorkspaceAssets({ "data.bin": { load: async () => bytes.slice() } })
    const binary = { encoding: "binary" } as const
    const copy = await assets.readFile("data.bin", binary)
    copy[0] = bytes[0] === 0 ? 1 : 0

    expect(await assets.readFile("data.bin", binary)).toEqual(bytes)
  }), propertyRuns())
})

it("keeps bundled stats and nested metadata private across stat, list and glob (#6980)", async () => {
  await fc.assert(fc.asyncProperty(hostileJson, async (value) => {
    const assets = createWorkspaceAssets({
      "doc.md": { load: async () => "docs", metadata: { tags: [value] } },
    })
    const expected = { size: 4, metadata: { tags: [value] } }
    for (const entry of [await assets.stat("doc.md"), ...await assets.list(), ...await assets.glob("*.md")]) {
      expect(entry).toMatchObject(expected)
      entry.size = 0
      const tags = entry.metadata?.tags
      assert(Array.isArray(tags))
      tags.pop()
      expect(await assets.stat("doc.md")).toMatchObject(expected)
    }
  }), propertyRuns())
})
