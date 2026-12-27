import { resolve } from "node:path"

import { files as createFilesSource } from "@vite-hub/source"
import { describe, expect, it } from "vitest"

import { docsAgentCopy } from "../src/agent-copy.ts"
import { createDocsManifest, readDocsContent } from "../src/manifest.ts"
import { findDocsPage } from "../src/navigation.ts"
import { createBoundedAsyncCache } from "../src/runtime/response-cache.ts"

const fixtureDir = resolve(import.meta.dirname, "fixtures/content")

describe("createBoundedAsyncCache", () => {
  it("deduplicates concurrent loads, evicts LRU overflow and rejections, and respects shouldCache", async () => {
    const cache = createBoundedAsyncCache<string>(2, value => value !== "skip")
    let calls = 0
    const deferred = Promise.withResolvers<string>()
    const p1 = cache.get("k1", () => { calls++; return deferred.promise })
    const p2 = cache.get("k1", () => { calls++; return Promise.resolve("other") })
    deferred.resolve("v1")
    expect(await Promise.all([p1, p2])).toEqual(["v1", "v1"])
    expect(calls).toBe(1)

    await expect(cache.get("fail", async () => { throw new Error("boom") })).rejects.toThrow("boom")
    expect(await cache.get("fail", async () => "recovered")).toBe("recovered")

    let skippedCalls = 0
    expect(await cache.get("uncached", async () => { skippedCalls++; return "skip" })).toBe("skip")
    expect(await cache.get("uncached", async () => { skippedCalls++; return "skip" })).toBe("skip")
    expect(skippedCalls).toBe(2)

    expect(await cache.get("k1", async () => "should-not-run")).toBe("v1")
    expect(await cache.get("k3", async () => "v3")).toBe("v3")
    let failReloaded = false
    expect(await cache.get("fail", async () => { failReloaded = true; return "reloaded" })).toBe("reloaded")
    expect(failReloaded).toBe(true)
  })
})

describe("docsAgentCopy lazy footer", () => {
  it("computes section links only when footer is read and memoizes the result", async () => {
    const manifest = await createDocsManifest({ dir: fixtureDir, base: "/docs" })
    const kvPage = findDocsPage(manifest, "/docs/kv/configure")!.page
    let sectionsAccessed = 0
    const proxyManifest = {
      ...manifest,
      get sections() {
        sectionsAccessed++
        return manifest.sections
      },
    }
    const copy = docsAgentCopy(proxyManifest, kvPage, "# Configure\n\nBody.", "https://docs.example.com", "https://github.com/vite-hub/vitehub/issues")
    expect(copy.markdown).toContain("# Configure")
    expect(sectionsAccessed).toBe(0)

    const footer = copy.footer
    expect(sectionsAccessed).toBeGreaterThan(0)
    expect(footer).toContain("<!-- vitehub-docs:section-links -->")
    expect(footer).toContain("https://github.com/vite-hub/vitehub/issues")

    const accessesAfterFirst = sectionsAccessed
    expect(copy.footer).toBe(footer)
    expect(sectionsAccessed).toBe(accessesAfterFirst)
    expect(Object.keys(copy)).toEqual(["markdown", "footer"])
  })
})

describe("readDocsContent parallel I/O ordering", () => {
  it("preserves exact source and sorted file order when reads finish out of order", async () => {
    const makeDelayedSource = (prefix: string, delays: number[]) => {
      const entries: Record<string, () => Promise<string>> = {}
      for (let i = 0; i < delays.length; i++) {
        const key = `docs/${prefix}/p-${String(i).padStart(2, "0")}.md`
        const delay = delays[i]!
        entries[key] = async () => {
          await new Promise(resolveDelay => setTimeout(resolveDelay, delay))
          return `---\ntitle: ${prefix}-${i}\n---\nBody ${prefix}-${i}.\n`
        }
      }
      return createFilesSource(entries)
    }

    const snapshot = await readDocsContent({
      dir: fixtureDir,
      base: "/docs",
      sources: [
        makeDelayedSource("first", [20, 15, 10, 5, 1]),
        makeDelayedSource("second", [18, 12, 8, 4, 1]),
      ],
    })
    expect(snapshot.files.map(file => `${file.source}:${file.file}`)).toEqual([
      "docs-0:docs/first/p-00.md",
      "docs-0:docs/first/p-01.md",
      "docs-0:docs/first/p-02.md",
      "docs-0:docs/first/p-03.md",
      "docs-0:docs/first/p-04.md",
      "docs-1:docs/second/p-00.md",
      "docs-1:docs/second/p-01.md",
      "docs-1:docs/second/p-02.md",
      "docs-1:docs/second/p-03.md",
      "docs-1:docs/second/p-04.md",
    ])
  })
})
