import { describe, expect, it } from "vitest"
import * as v from "valibot"

import { documents } from "../src/collections.ts"
import { createContent, createHistoryWorkspace } from "./support/workspace.ts"

async function createPreloadWorkspace(options: { withPreload?: boolean } = {}) {
  const withPreload = options.withPreload ?? true
  const preloadedCalls: string[][] = []
  const unpreloadedReads: string[] = []
  let inFlight = 0
  let maxInFlight = 0
  let historyRef: {
    commit: (input: { changes: { put?: Record<string, { content: string }> }, ifHead: string | null, message: string, ref: string }) => Promise<unknown>
  } | undefined

  const workspace = await createHistoryWorkspace({
    wrap(store) {
      const history = store.history!
      historyRef = history as never
      const origOpen = history.open.bind(history)
      history.open = async (revisionId: string) => {
        const view = await origOpen(revisionId)
        const preloaded = new Map<string, Uint8Array>()
        const origRead = view.readFile.bind(view)
        return {
          ...view,
          ...(withPreload
            ? {
                async preload(paths: readonly string[]) {
                  preloadedCalls.push([...paths])
                  for (const path of paths) {
                    preloaded.set(path, await origRead(path, { encoding: "binary" }))
                  }
                },
              }
            : { preload: undefined }),
          async readFile(path: string, readOptions?: { encoding?: "utf8" | "binary" }) {
            const cached = preloaded.get(path)
            if (cached) {
              return (readOptions?.encoding === "binary" ? cached : new TextDecoder().decode(cached)) as never
            }
            unpreloadedReads.push(path)
            inFlight++
            if (inFlight > maxInFlight) maxInFlight = inFlight
            await new Promise(resolve => setTimeout(resolve, 5))
            inFlight--
            return await origRead(path, readOptions as never)
          },
        }
      }
    },
  })

  return {
    get maxInFlight() { return maxInFlight },
    history: historyRef!,
    preloadedCalls,
    resetCounts() {
      preloadedCalls.length = 0
      unpreloadedReads.length = 0
      maxInFlight = 0
    },
    unpreloadedReads,
    workspace,
  }
}

describe("Content runtime preload and concurrency", () => {
  it("preloads draft documents in publish() and reads concurrently when preload is unavailable", async () => {
    const preloadable = await createPreloadWorkspace({ withPreload: true })
    const content = createContent({
      workspace: preloadable.workspace,
      collections: {
        posts: documents({ path: "posts/*.md", fields: { title: v.string() } }),
      },
    })
    const put: Record<string, { content: string }> = {}
    for (let index = 0; index < 16; index++) {
      put[`posts/post-${String(index).padStart(2, "0")}.md`] = { content: `---\ntitle: Post ${index}\n---\nBody ${index}\n` }
    }
    await preloadable.history.commit({ ref: "draft", ifHead: null, changes: { put }, message: "seed" })
    preloadable.resetCounts()

    const published = await content.publish()
    expect(published.documents).toHaveLength(16)
    expect(published.documents.map(doc => doc.id)).toEqual(
      Array.from({ length: 16 }, (_, index) => `post-${String(index).padStart(2, "0")}`),
    )
    expect(preloadable.preloadedCalls).toHaveLength(1)
    expect(preloadable.preloadedCalls[0]).toHaveLength(16)
    expect(preloadable.unpreloadedReads).toEqual([])

    const direct = await createPreloadWorkspace({ withPreload: false })
    const directContent = createContent({
      workspace: direct.workspace,
      collections: {
        posts: documents({ path: "posts/*.md", fields: { title: v.string() } }),
      },
    })
    await direct.history.commit({ ref: "draft", ifHead: null, changes: { put }, message: "seed" })
    direct.resetCounts()

    const directPublished = await directContent.publish()
    expect(directPublished.documents).toHaveLength(16)
    expect(direct.maxInFlight).toBeGreaterThan(1)
    expect(direct.maxInFlight).toBeLessThanOrEqual(8)
  })

  it("preloads documents before resolving custom routes", async () => {
    const store = await createPreloadWorkspace({ withPreload: true })
    const content = createContent({
      workspace: store.workspace,
      collections: {
        posts: documents({ path: "posts/*.md", url: "/blog/:slug", fields: { slug: v.string(), title: v.string() } }),
      },
    })
    const put: Record<string, { content: string }> = {}
    for (let index = 0; index < 20; index++) {
      put[`posts/post-${String(index).padStart(2, "0")}.md`] = { content: `---\nslug: slug-${index}\ntitle: Post ${index}\n---\nBody\n` }
    }
    await store.history.commit({ ref: "published", ifHead: null, changes: { put }, message: "seed" })
    store.resetCounts()

    const resolved = await content.resolve("/blog/slug-19")
    expect(resolved).toMatchObject({ collection: "posts", id: "post-19" })
    expect(store.preloadedCalls).toHaveLength(1)
    expect(store.preloadedCalls[0]).toHaveLength(20)
    expect(store.unpreloadedReads).toEqual([])
  })

  it("preloads translation and source lineage files in status()", async () => {
    const store = await createPreloadWorkspace({ withPreload: true })
    const content = createContent({
      workspace: store.workspace,
      collections: {
        docs: documents({ path: "docs/{locale}/*.md", locales: ["en", "es", "fr"], fields: { title: v.string() } }),
      },
    })
    const put: Record<string, { content: string }> = {}
    for (let index = 0; index < 10; index++) {
      for (const locale of ["en", "es", "fr"]) {
        put[`docs/${locale}/doc-${String(index).padStart(2, "0")}.md`] = { content: `---\ntitle: Doc ${index} ${locale}\n---\nBody\n` }
      }
    }
    await store.history.commit({ ref: "draft", ifHead: null, changes: { put }, message: "seed" })
    store.resetCounts()

    const statuses = await content.collection("docs").status()
    expect(statuses).toHaveLength(10)
    expect(statuses[0]?.translations).toEqual({ es: "stale", fr: "stale" })
    expect(store.unpreloadedReads).toEqual([])
    expect(store.preloadedCalls.length).toBeGreaterThanOrEqual(2)
  })
})
