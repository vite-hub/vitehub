import { expect, it } from "vitest"

import { custom } from "../src/index.ts"
import { syncWorkspaceSources } from "../src/sources/sync.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"

it("reports a skip Source as skipped when another sync locks it while the first sync waits on a queued Source", async () => {
  const store = createMemoryWorkspaceStore()
  let releaseB!: () => void
  const bGate = new Promise<void>((resolve) => { releaseB = resolve })
  let runsA = 0
  const definition = {
    name: "skip-recheck",
    sources: {
      A: custom({
        sync: { concurrency: "skip" },
        async getKeys() {
          runsA++
          await new Promise(resolve => setTimeout(resolve, 20))
          return ["a.md"]
        },
        async getItem(key: string) { return { key, content: "# A" } },
      }),
      B: custom({
        sync: true,
        async getKeys() {
          await bGate
          return ["b.md"]
        },
        async getItem(key: string) { return { key, content: "# B" } },
      }),
    },
  }
  const run = (sources: string[]) => syncWorkspaceSources(definition, store, { sources })
  const z = run(["B"])
  await new Promise(resolve => setTimeout(resolve, 5))
  const x = run(["A", "B"])
  await new Promise(resolve => setTimeout(resolve, 5))
  const y = run(["A"])
  await new Promise(resolve => setTimeout(resolve, 5))
  releaseB()
  const [, xResult] = await Promise.all([z, x, y])
  expect(runsA).toBe(1)
  expect(xResult.sources.find(source => source.source === "A")?.status).toBe("skipped")
})
