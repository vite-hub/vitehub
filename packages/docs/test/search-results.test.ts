import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"

import { ModuleKind, ScriptTarget, transpileModule } from "typescript"
import { beforeEach, describe, expect, it, vi } from "vitest"

import * as navigation from "../src/navigation.ts"

import type { DocsSearch } from "../runtime/app/utils/docs-search.ts"
import type { DocsSearchSection } from "../src/types.ts"

const sections: DocsSearchSection[] = [
  { id: "/docs/kv", title: "KV", titles: ["KV"], level: 1, content: "Store values by key." },
  { id: "/docs/kv#expire-a-key", title: "Expire a key", titles: ["KV", "Expire a key"], level: 2, content: `Set a time to live.\n\n${"Keys go away after the ttl. ".repeat(12)}` },
  { id: "/other/page#deep", title: "Deep", titles: ["Intro", "Deep"], level: 3, content: "Deep text about expire." },
]

const manifest = {
  pages: [],
  sections: [{ id: "kv", title: "Key value", path: "/docs/kv", pages: [{ title: "KV", sourceTitle: "KV", path: "/docs/kv", navigation: true }] }],
}

const source = readFileSync(resolve(import.meta.dirname, "../runtime/app/composables/useDocsSearchResults.ts"), "utf8")
const code = transpileModule(source, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ESNext } }).outputText

const loadDocsSearch = vi.fn<(appBase: string) => Promise<DocsSearch | undefined>>()

function load() {
  const exports: { useDocsSearchResults?: () => (query: string, limit?: number) => Promise<{ title: string, path: string, section: string, snippet: string }[]> } = {}
  runInNewContext(code, {
    exports,
    require: (id: string) => {
      if (id === "#docs/navigation") return navigation
      if (id === "../utils/docs-search") return { loadDocsSearch }
      if (id === "./docs") return { useDocsConfig: () => ({ appBase: "/" }), useDocsManifest: () => manifest }
      throw new Error(`Unexpected import: ${id}`)
    },
  })
  return exports.useDocsSearchResults!()
}

describe("useDocsSearchResults", () => {
  beforeEach(() => {
    loadDocsSearch.mockReset()
    loadDocsSearch.mockResolvedValue(navigation.createDocsSearch(sections))
  })

  it("returns router paths with a heading hash, the section title, and a trimmed snippet", async () => {
    const results = await load()("expire")
    expect(results.map(result => result.path)).toEqual(["/docs/kv#expire-a-key", "/other/page#deep"])
    expect(results[0]).toMatchObject({ title: "Expire a key", section: "Key value" })
    expect(results[0]!.snippet.length).toBeLessThanOrEqual(160)
    expect(results[0]!.snippet).not.toContain("\n")
    expect(results[1]!.section).toBe("Intro")
  })

  it("applies the limit", async () => {
    expect(await load()("kv", 1)).toHaveLength(1)
  })

  it("returns nothing for an empty query without loading the index", async () => {
    expect(await load()("  ")).toEqual([])
    expect(loadDocsSearch).not.toHaveBeenCalled()
  })

  it("returns nothing when the index fails to load", async () => {
    loadDocsSearch.mockResolvedValue(undefined)
    expect(await load()("kv")).toEqual([])
  })
})
