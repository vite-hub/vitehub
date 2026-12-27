import { readdir, readFile } from "node:fs/promises"
import { resolve } from "node:path"

import { defineContent } from "@vite-hub/content"
import { useSource, glob } from "@vite-hub/source"
import { beforeAll, describe, expect, it } from "vitest"

import { createDocsManifest } from "../src/manifest.ts"
import { docsMarkdown, docsSearchSections } from "../src/markdown.ts"
import { createDocsSearch, docsIndexedPages, docsManifestPages, docsPanelSearchSections, docsUnindexedSearchSections } from "../src/navigation.ts"
import { tempDir } from "./support/temp.ts"

import type { DocsSearchSection } from "../src/types.ts"

const contentDir = resolve(import.meta.dirname, "../../../docs/content")
const examplesDir = resolve(import.meta.dirname, "../../../docs/app/examples")
let search: ReturnType<typeof createDocsSearch>

beforeAll(async () => {
  const manifest = await createDocsManifest({ dir: contentDir, base: "/docs" })
  const examples = Object.fromEntries(await Promise.all(
    (await readdir(examplesDir)).filter(file => file.endsWith(".vue")).map(async file => [
      file.slice(0, -4),
      await readFile(resolve(examplesDir, file), "utf8"),
    ] as const),
  ))
  const content = defineContent({
    route: false,
    live: false,
    markdown: docsMarkdown({ examples }),
    sources: { docs_0: () => useSource(glob({ include: ["**/*.md"] }), { rootDir: contentDir }) },
  })
  const files = new Map((await content.instances.find(instance => instance.name === "docs_0")!.snapshot()).items.map(file => [file.meta.key, file]))
  const records: DocsSearchSection[] = []
  for (const page of docsIndexedPages(manifest)) {
    const { nodes } = files.get(`docs_0/${page.file}`)!
    records.push(...docsSearchSections(page.path, page.sourceTitle, nodes))
  }
  records.push(...docsUnindexedSearchSections(manifest))
  search = createDocsSearch(docsPanelSearchSections(manifest, records))
}, 60_000)

function ids(query: string, limit = 12) {
  return search(query, limit).map(record => record.id)
}

describe("docs search on the vitehub.dev content", () => {
  it("ranks the page named by the query first, then its section pages, before the error code headings", () => {
    const results = ids("kv")
    expect(results[0]).toBe("/docs/kv")
    expect(results.slice(0, 7)).toEqual(expect.arrayContaining([
      "/docs/kv/configure",
      "/docs/kv/hosts",
      "/docs/kv/server-api",
    ]))
    const firstErrorCode = results.findIndex(id => id.includes("#kv_"))
    expect(firstErrorCode === -1 || firstErrorCode > results.indexOf("/docs/kv/server-api")).toBe(true)
  })

  it("puts page titles before headings for a single word", () => {
    const results = search("queue", 12)
    expect(results[0]?.id).toBe("/docs/queue")
    const firstHeading = results.findIndex(record => record.level > 1)
    expect(results.slice(0, firstHeading).every(record => record.level === 1)).toBe(true)
    expect(results.slice(0, firstHeading).map(record => record.id)).toEqual(expect.arrayContaining(["/docs/queue/configure", "/docs/queue/server-api"]))
  })

  it("prefers a result whose titles hold every query word", () => {
    const [first] = search("schedule cron", 12)
    expect(first?.id).toBe("/docs/schedule/configure#run-a-schedule-on-another-cron-on-one-host")
    expect(ids("schedule cron")).toContain("/docs/schedule")
  })

  it("ranks the ChatGPT page above the error codes that contain the word", () => {
    const results = ids("chatgpt")
    expect(results[0]).toBe("/docs/connections/chatgpt")
    expect(results.slice(1, 7).every(id => id.startsWith("/docs/connections/limits-and-errors#connections_chatgpt_"))).toBe(true)
  })

  it("ranks Installation pages above Install headings", () => {
    const results = search("install", 12)
    const ids = results.map(record => record.id)
    const firstHeading = results.findIndex(record => record.level > 1)
    expect(firstHeading).toBeGreaterThan(1)
    for (const page of ["/docs/getting-started/installation", "/docs/ui/installation"]) {
      expect(ids.indexOf(page)).toBeGreaterThanOrEqual(0)
      expect(ids.indexOf(page)).toBeLessThan(firstHeading)
    }
  })

  it("tolerates a typo, a swapped pair of letters, and an unfinished word", () => {
    expect(ids("schedle")[0]).toBe("/docs/schedule")
    expect(ids("chatgtp")[0]).toBe("/docs/connections/chatgpt")
    expect(ids("sched")[0]).toBe("/docs/schedule")
  })

  it("finds API names by word boundaries and keeps the original title match", () => {
    expect(ids("min io")[0]).toBe("/docs/blob/hosts#minio-object-storage")
    const records = ["useKVStore", "useKV", "usekvstore", "getKVStoreDriver", "Use KV from a module"].map(title => ({
      id: title, title, titles: [], level: 2, content: "",
    }))
    const local = createDocsSearch(records)
    expect(local("use kv", 5).map(record => record.title)).toEqual(["useKV", "useKVStore", "Use KV from a module"])
    expect(local("useKV", 1)[0]?.title).toBe("useKV")
    expect(local("get kv store driver", 1)[0]?.title).toBe("getKVStoreDriver")
    expect(local("get k v store", 5)).toEqual([])
    expect(local("use kv missing", 5)).toEqual([])
  })

  it("finds a page by its keywords, after the pages that have the word in their title", () => {
    const records: DocsSearchSection[] = [
      { id: "/annotate", title: "Annotate", titles: [], level: 1, content: "Marks on screenshots.", keywords: ["image annotation", "PR evidence"] },
      { id: "/evidence", title: "Evidence", titles: [], level: 1, content: "" },
      { id: "/guide#pr", title: "Open a PR", titles: ["Guide"], level: 2, content: "Write the evidence." },
    ]
    const local = createDocsSearch(records)
    expect(local("annotation", 5).map(record => record.id)).toEqual(["/annotate"])
    expect(local("evidnce", 5).map(record => record.id)).toEqual(["/evidence", "/annotate"])
    expect(local("pr evidence", 5).map(record => record.id)[0]).toBe("/annotate")
  })

  it("lists a panel's Overview and pages, such as error codes, after the section's own pages", async () => {
    const dir = await tempDir("vitehub-docs-panel-search-", {
      "docs/kv/.navigation.yml": "title: KV\n",
      "docs/kv/index.md": "---\ntitle: KV\n---\nKV.\n",
      "docs/kv/server-api.md": "---\ntitle: Server API\n---\nRead and write keys.\n",
      "docs/kv/diagnostics/index.md": "---\ntitle: KV diagnostics\nnavigation.panel: true\n---\nKV codes.\n",
      "docs/kv/diagnostics/kv_disabled.md": "---\ntitle: KV_DISABLED\n---\nKV is off.\n",
    })
    const manifest = await createDocsManifest({ dir, base: "/" })
    const records: DocsSearchSection[] = [
      ...docsManifestPages(manifest).map(page => ({ id: page.path, title: page.sourceTitle, titles: ["KV"], level: 1, content: "" })),
      { id: "/docs/kv/server-api#kv_disabled", title: "KV_DISABLED", titles: ["KV", "Server API"], level: 3, content: "KV is off." },
    ]
    const order = (index: readonly DocsSearchSection[], query = "kv") => createDocsSearch(index)(query, 12).map(record => record.id)
    expect(order(records).indexOf("/docs/kv/server-api")).toBeGreaterThan(order(records).indexOf("/docs/kv/diagnostics/kv_disabled"))
    const marked = docsPanelSearchSections(manifest, records)
    expect(order(marked).filter(id => !id.includes("#"))).toEqual(["/docs/kv", "/docs/kv/server-api", "/docs/kv/diagnostics", "/docs/kv/diagnostics/kv_disabled"])
    expect(order(marked, "KV_DISABLED")[0]).toBe("/docs/kv/diagnostics/kv_disabled")
  })

  it("needs every word and returns nothing for an unknown word", () => {
    expect(ids("kv zzqqxxnotaword")).toEqual([])
    expect(ids("")).toEqual([])
    expect(ids("kv", 3)).toHaveLength(3)
  })

  it("matches 1-char transposition, insertion, deletion, and handles long vocabulary tokens", () => {
    const longToken = `prefix${"a".repeat(270)}suffix`
    const records: DocsSearchSection[] = [
      { id: "/deploy", title: "Deploy", titles: [], level: 1, content: "Ship code." },
      { id: "/cache", title: "Cache", titles: [], level: 1, content: "Fast reads." },
      { id: "/schedule", title: "Schedule", titles: [], level: 1, content: "Cron jobs." },
      { id: "/long", title: longToken, titles: [], level: 1, content: "" },
    ]
    const local = createDocsSearch(records)
    expect(local("delpoy", 5).map(r => r.id)).toEqual(["/deploy"])
    expect(local("deploxy", 5).map(r => r.id)).toEqual(["/deploy"])
    expect(local("deply", 5).map(r => r.id)).toEqual(["/deploy"])
    expect(local("cahce", 5).map(r => r.id)).toEqual(["/cache"])
    expect(local("schedle", 5).map(r => r.id)).toEqual(["/schedule"])
    expect(local(longToken.slice(0, -1), 5).map(r => r.id)).toEqual(["/long"])
    expect(local(`${longToken}x`, 5).map(r => r.id)).toEqual(["/long"])
    expect(local("z".repeat(282), 5)).toEqual([])
  })
})

describe("createDocsSearch scoring and tie-breakers", () => {
  it("ranks exact > prefix > fuzzy > substring and keeps substring below fuzzy even within edit distance", () => {
    const records: DocsSearchSection[] = [
      { id: "/substring", title: "xabcd", titles: [], level: 1, content: "" },
      { id: "/fuzzy", title: "abce", titles: [], level: 1, content: "" },
      { id: "/prefix", title: "abcdef", titles: [], level: 1, content: "" },
      { id: "/exact", title: "abcd", titles: [], level: 1, content: "" },
    ]
    const local = createDocsSearch(records)
    expect(local("abcd", 10).map(record => record.id)).toEqual(["/exact", "/prefix", "/fuzzy", "/substring"])
  })

  it("applies typo thresholds by query length and skips fuzzy matching in body content", () => {
    const records: DocsSearchSection[] = [
      { id: "/short", title: "cat", titles: [], level: 1, content: "" },
      { id: "/mid-del", title: "schedle", titles: [], level: 1, content: "" },
      { id: "/mid-swap", title: "schdeule", titles: [], level: 1, content: "" },
      { id: "/mid-trans", title: "chatgtp", titles: [], level: 1, content: "" },
      { id: "/mid-content", title: "Other", titles: [], level: 1, content: "schedule chatgpt" },
      { id: "/long-two-typos", title: "observability", titles: [], level: 1, content: "" },
      { id: "/body-only", title: "Unrelated", titles: [], level: 1, content: "observability" },
    ]
    const local = createDocsSearch(records)
    expect(local("car", 10)).toEqual([])
    expect(local("at", 10)).toEqual([])
    expect(local("chatgpt", 10).map(record => record.id)).toEqual(["/mid-trans", "/mid-content"])
    expect(local("chatgtq", 10).map(record => record.id)).toEqual(["/mid-trans"])
    expect(local("schedule", 10).map(record => record.id)).toEqual(["/mid-del", "/mid-swap", "/mid-content"])
    expect(local("obsrvablity", 10).map(record => record.id)).toEqual(["/long-two-typos"])
    expect(local("xbzrvqblity", 10)).toEqual([])
  })

  it("matches exact, prefix, substring, and fuzzy across keywords and trail, and keeps tie-breakers deterministic", () => {
    const records: DocsSearchSection[] = [
      { id: "/tie-long", title: "Alpha Beta Gamma", titles: [], level: 1, content: "" },
      { id: "/tie-short-b", title: "Alpha Beta", titles: [], level: 1, content: "" },
      { id: "/tie-short-a", title: "Alpha Delta", titles: [], level: 1, content: "" },
      { id: "/trail-hit", title: "Other", titles: ["Alpha"], level: 2, content: "" },
      { id: "/kw-hit", title: "Other", titles: [], level: 2, content: "", keywords: ["alpha"] },
      { id: "/content-hit", title: "Other", titles: [], level: 1, content: "alpha" },
      { id: "/panel-exact", title: "Alpha", titles: [], level: 1, content: "", panel: true },
      { id: "/panel-nested", title: "Alpha Extra", titles: [], level: 1, content: "", panel: true },
    ]
    const local = createDocsSearch(records)
    expect(local("alpha", 10).map(record => record.id)).toEqual([
      "/panel-exact",
      "/tie-short-b",
      "/tie-short-a",
      "/tie-long",
      "/kw-hit",
      "/trail-hit",
      "/panel-nested",
      "/content-hit",
    ])
    expect(local("alpha alpha", 10).map(record => record.id)).toEqual(local("alpha", 10).map(record => record.id))
    expect(local("   ---!!!   ", 10)).toEqual([])
    expect(local("alpha", 0)).toEqual([])
  })

  it("handles non-ASCII words and multi-word queries across repeated invocations", () => {
    const records: DocsSearchSection[] = [
      { id: "/cafe", title: "Café Résumé", titles: ["Straße"], level: 1, content: "Naïve guide" },
      { id: "/plain", title: "Cafe", titles: [], level: 1, content: "" },
    ]
    const local = createDocsSearch(records)
    expect(local("café résumé", 5).map(record => record.id)).toEqual(["/cafe"])
    expect(local("straße", 5).map(record => record.id)).toEqual(["/cafe"])
    expect(local("naïve", 5).map(record => record.id)).toEqual(["/cafe"])
    expect(local("caf", 5).map(record => record.id)).toEqual(["/plain", "/cafe"])
  })
})
