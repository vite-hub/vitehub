import { expect, it } from "vitest"

import { custom } from "../src/index.ts"
import { createWorkspaceSourceView } from "../src/sources/view.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"

it("does not read an earlier snapshot when the requested startup revision is unavailable", async () => {
  const store = createMemoryWorkspaceStore()
  let denied = false
  const open = (id: string) => {
    const docs = custom({
      materialize: "startup",
      fingerprint: { id },
      async resolveRevision() { return { id, immutable: true } },
      async getKeys() {
        if (denied) throw new Error("Access denied")
        return ["review.md"]
      },
      async getItem(key) { return { key, content: id } },
    })
    return createWorkspaceSourceView({ name: "support", sources: { docs } }, store)
  }
  await expect(open("v1").readFile("docs/review.md")).resolves.toBe("v1")
  denied = true
  const next = open("v2")
  const failed: string[] = []
  await next.materializeSources({
    async onProgress(event) {
      if (event.status !== "failed") return
      failed.push(event.source)
      await expect(next.readFile("docs/review.md")).rejects.toThrow("Access denied")
    },
  })
  expect(failed).toEqual(["docs"])
  await expect(next.readFile("docs/review.md")).rejects.toThrow("Access denied")
  await expect(next.exists("docs/review.md")).rejects.toThrow("Access denied")
  denied = false
  await expect(next.readFile("docs/review.md")).resolves.toBe("v2")
})
