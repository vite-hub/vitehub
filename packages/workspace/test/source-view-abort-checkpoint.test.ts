import { expect, it } from "vitest"

import { custom } from "../src/index.ts"
import { createWorkspaceSourceView } from "../src/sources/view.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"

it("does not write one snapshot key twice at once when a call is aborted", async () => {
  const store = createMemoryWorkspaceStore()
  const inflight = new Map<string, number>()
  let maxPerKey = 0
  const setMeta = store.setMeta!.bind(store)
  store.setMeta = async (key, value) => {
    const count = (inflight.get(key) ?? 0) + 1
    inflight.set(key, count)
    maxPerKey = Math.max(maxPerKey, count)
    await new Promise(resolve => setTimeout(resolve, 20))
    try {
      return await setMeta(key, value)
    }
    finally {
      inflight.set(key, (inflight.get(key) ?? 1) - 1)
    }
  }

  const abort = new AbortController()
  let stall = true
  const view = createWorkspaceSourceView({
    name: "abort-checkpoint",
    sources: {
      docs: custom({
        materialize: "lazy",
        async getKeys() { return ["a.md", "b.md"] },
        async getItem(key) {
          if (key === "b.md" && stall) {
            stall = false
            await new Promise((_, reject) => {
              abort.signal.addEventListener("abort", () => reject(abort.signal.reason), { once: true })
              setTimeout(() => abort.abort(new DOMException("Canceled", "AbortError")), 10)
            })
          }
          return { key, path: key, content: `# ${key}\n` }
        },
        async getMeta(key) { return { ref: key } },
      }),
    },
  }, store)

  const aborted = view.materializeSources({ signal: abort.signal, sources: ["docs"] }).catch(error => error)
  const next = view.materializeSources({ sources: ["docs"] })
  expect(await aborted).toBeInstanceOf(DOMException)
  await next
  expect(maxPerKey).toBe(1)
})
