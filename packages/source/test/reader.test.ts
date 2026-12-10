import { afterEach, describe, expect, it, vi } from "vitest"

import { defineSource, file, useSource } from "../src/index.ts"
import { clearSources, registerSource } from "../src/internal/registry.ts"
import type { SourceContext } from "../src/index.ts"

afterEach(clearSources)

describe("direct Source readers", () => {
  it("reads a file definition without registration", async () => {
    const reader = useSource(file({ workspacePath: "guide/start.md", content: "# Start" }))

    await expect(reader.keys()).resolves.toEqual([undefined, ["guide/start.md"]])
    await expect(reader.read("guide/start.md")).resolves.toEqual([undefined, "# Start"])
    await expect(reader.read("guide/start.md", { encoding: "binary" })).resolves.toEqual([undefined, new TextEncoder().encode("# Start")])
    await expect(reader.list()).resolves.toEqual([undefined, { items: [{ key: "guide", type: "directory" }], cursor: null }])
    await expect(reader.list("guide")).resolves.toEqual([undefined, { items: [{ key: "guide/start.md", type: "file" }], cursor: null }])
  })

  it("uses typed records and bulk loading directly", async () => {
    const getItem = vi.fn(async (key: "article_1") => ({ key, data: { title: "One" } }))
    const getItems = vi.fn(async () => [{ key: "article_1" as const, data: { title: "One" } }])
    const reader = useSource(defineSource({
      name: "articles",
      async getKeys() { return ["article_1"] },
      getItem,
      getItems,
      async getMeta() { return { revision: "1" } },
    }))

    await expect(reader.items()).resolves.toEqual([undefined, [{ key: "article_1", data: { title: "One" } }]])
    expect(getItems).toHaveBeenCalledOnce()
    expect(getItem).not.toHaveBeenCalled()
    await expect(reader.get("article_1")).resolves.toEqual([undefined, { key: "article_1", data: { title: "One" } }])
    await expect(reader.meta("article_1")).resolves.toEqual([undefined, { revision: "1" }])
  })

  it("lists only immediate children and lets files replace matching directories", async () => {
    const reader = useSource(defineSource({
      name: "docs",
      async getKeys() {
        return [
          "guide/api/deep/nested/example.md",
          "guide/start.md",
          "guide/api/other.md",
          "guide/api",
          "guide/api/later.md",
          "guides/elsewhere.md",
          "reference/api/deep/nested/example.md",
        ]
      },
      async getItem(key: string) { return { key, content: key } },
    }))

    await expect(reader.list()).resolves.toEqual([undefined, { items: [
      { key: "guide", type: "directory" },
      { key: "guides", type: "directory" },
      { key: "reference", type: "directory" },
    ], cursor: null }])
    await expect(reader.list("guide/")).resolves.toEqual([undefined, { items: [
      { key: "guide/api", type: "file" },
      { key: "guide/start.md", type: "file" },
    ], cursor: null }])
    await expect(reader.list("guide\\api")).resolves.toEqual([undefined, { items: [
      { key: "guide/api/deep", type: "directory" },
      { key: "guide/api/later.md", type: "file" },
      { key: "guide/api/other.md", type: "file" },
    ], cursor: null }])
    await expect(reader.list("guide/api/deep/nested")).resolves.toEqual([undefined, { items: [
      { key: "guide/api/deep/nested/example.md", type: "file" },
    ], cursor: null }])
    await expect(reader.list("missing")).resolves.toEqual([undefined, { items: [], cursor: null }])
  })

  it("reconciles normalized file keys with directory entries", async () => {
    const reader = useSource(defineSource({
      name: "docs",
      async getKeys() { return ["guide\\api", "guide/api/deep/example.md"] },
      async getItem(key: string) { return { key, content: key } },
    }))

    await expect(reader.list("guide")).resolves.toEqual([undefined, { items: [
      { key: "guide\\api", type: "file" },
    ], cursor: null }])
  })

  it("normalizes separators when deriving directories from Source keys", async () => {
    const reader = useSource(defineSource({
      name: "docs",
      async getKeys() { return ["guide\\windows\\example.md", "guide//nested///example.md"] },
      async getItem(key: string) { return { key, content: key } },
    }))

    await expect(reader.list("guide")).resolves.toEqual([undefined, { items: [
      { key: "guide/nested", type: "directory" },
      { key: "guide/windows", type: "directory" },
    ], cursor: null }])

    await expect(reader.list("guide/windows")).resolves.toEqual([undefined, { items: [
      { key: "guide\\windows\\example.md", type: "file" },
    ], cursor: null }])
    await expect(reader.list("guide/nested")).resolves.toEqual([undefined, { items: [
      { key: "guide//nested///example.md", type: "file" },
    ], cursor: null }])
    await expect(reader.list("guide//nested///")).resolves.toEqual([undefined, { items: [
      { key: "guide//nested///example.md", type: "file" },
    ], cursor: null }])
  })

  it("reports capabilities and returns SOURCE_OPERATION_UNSUPPORTED for the operations that a Source lacks", async () => {
    const reader = useSource(file({ workspacePath: "guide/start.md", content: "# Start" }))
    expect(reader.capabilities).toEqual({ files: true, meta: false, revision: false })
    await expect(reader.loadCapabilities()).resolves.toEqual([undefined, { files: true, meta: false, revision: false }])
    await expect(reader.meta("guide/start.md")).resolves.toMatchObject([{ code: "SOURCE_OPERATION_UNSUPPORTED", data: { operation: "meta" } }, undefined])
    await expect(reader.revision()).resolves.toMatchObject([{
      code: "SOURCE_OPERATION_UNSUPPORTED",
      data: { driver: "file", operation: "revision", reason: "An inline file has no revision." },
    }, undefined])

    const records = useSource(defineSource({
      name: "records",
      async getKeys() { return ["one"] },
      async getItem(key: string) { return { key, data: 1 } },
    }))
    expect(records.capabilities).toEqual({ files: true, meta: false, revision: false })
    await expect(records.meta("one")).resolves.toMatchObject([{ code: "SOURCE_OPERATION_UNSUPPORTED", data: { driver: "records", operation: "meta" } }, undefined])
  })

  it("lists one page at a time with a cursor", async () => {
    const reader = useSource(defineSource({
      name: "docs",
      async getKeys() { return ["c.md", "a.md", "b.md"] },
      async getItem(key: string) { return { key, content: key } },
    }))

    const [, first] = await reader.list("", { limit: 2 })
    expect(first).toEqual({ items: [{ key: "a.md", type: "file" }, { key: "b.md", type: "file" }], cursor: "b.md" })
    await expect(reader.list("", { cursor: first?.cursor ?? undefined, limit: 2 })).resolves.toEqual([undefined, { items: [{ key: "c.md", type: "file" }], cursor: null }])
    await expect(reader.list("", { limit: 0 })).resolves.toMatchObject([{ code: "SOURCE_FAILED" }, undefined])
  })

  it("pages keys that compare equal in the locale", async () => {
    const keys = ["caf\u00e9.md", "cafe\u0301.md"]
    const reader = useSource(defineSource({
      name: "accents",
      async getKeys() { return keys },
      async getItem(key: string) { return { key, content: key } },
    }))

    const [, first] = await reader.list("", { limit: 1 })
    const [, second] = await reader.list("", { cursor: first?.cursor ?? undefined, limit: 1 })
    expect([...first?.items ?? [], ...second?.items ?? []].map(entry => entry.key).sort()).toEqual([...keys].sort())
    expect(second?.cursor).toBeNull()
  })

  it("pins one revision for concurrent operations and refreshes with another reader", async () => {
    let originRevision = 1
    const prepare = vi.fn(async (context: SourceContext) => {
      expect(context.revision?.id).toBeDefined()
    })
    const resolveRevision = vi.fn(async () => ({ id: String(originRevision), immutable: true }))
    const source = defineSource({
      name: "docs",
      resolveRevision,
      prepare,
      async getKeys() { return ["index.md"] },
      async getItem(key: string, context: SourceContext) {
        return { key, content: `Revision ${context.revision?.id}` }
      },
    })
    const reader = useSource(source)
    await expect(Promise.all([reader.keys(), reader.read("index.md"), reader.items()])).resolves.toEqual([
      [undefined, ["index.md"]], [undefined, "Revision 1"], [undefined, [{ key: "index.md", content: "Revision 1" }]],
    ])
    expect(resolveRevision).toHaveBeenCalledOnce()
    expect(prepare).toHaveBeenCalledOnce()

    originRevision = 2
    await expect(reader.read("index.md")).resolves.toEqual([undefined, "Revision 1"])
    await expect(useSource(source).read("index.md")).resolves.toEqual([undefined, "Revision 2"])
    expect(resolveRevision).toHaveBeenCalledTimes(2)
    expect(prepare).toHaveBeenCalledTimes(2)
  })

  it.each(["revision", "prepare"] as const)("keeps a failed %s attempt local to its reader", async stage => {
    const failure = new Error(stage)
    let fail = true
    const attempt = vi.fn(async () => { if (fail) throw failure })
    const getItem = vi.fn(async (key: string) => ({ key, content: "ready" }))
    const source = defineSource({
      name: "docs",
      async resolveRevision() {
        if (stage === "revision") await attempt()
        return { id: "1", immutable: true }
      },
      async prepare() { if (stage === "prepare") await attempt() },
      async getKeys() { return ["index.md"] },
      getItem,
    })
    const reader = useSource(source)
    await expect(reader.read("index.md")).resolves.toMatchObject([{ cause: failure }, undefined])
    fail = false
    await expect(reader.read("index.md")).resolves.toMatchObject([{ cause: failure }, undefined])
    expect(attempt).toHaveBeenCalledOnce()
    expect(getItem).not.toHaveBeenCalled()
    await expect(useSource(source).read("index.md")).resolves.toEqual([undefined, "ready"])
  })

  it("keeps reader contexts and cancellation separate when definitions are reused", async () => {
    const canceled = new AbortController()
    const active = new AbortController()
    const contexts: SourceContext[] = []
    const source = defineSource({
      name: "docs",
      async getKeys(context: SourceContext) {
        contexts.push(context)
        context.signal?.throwIfAborted()
        return ["index.md"]
      },
      async getItem(key: string) { return { key, content: "ready" } },
    })
    const first = useSource(source, { rootDir: "/first", signal: canceled.signal })
    const second = useSource(source, { rootDir: "/second", signal: active.signal })
    canceled.abort()

    await expect(first.keys()).resolves.toMatchObject([{ cause: { name: "AbortError" } }, undefined])
    await expect(second.keys()).resolves.toEqual([undefined, ["index.md"]])
    expect(contexts.map(context => context.rootDir)).toEqual(["/first", "/second"])
    expect(contexts[0]).not.toBe(contexts[1])
    expect(contexts[1]?.signal).toBe(active.signal)
  })

  it("uses the same lifecycle for registered definitions without mutating caller context", async () => {
    const contexts: SourceContext[] = []
    const source = defineSource({
      name: "provider",
      async prepare(context: SourceContext) { contexts.push(context) },
      async getKeys() { return ["README.md"] },
      async getItem(key: string, context: SourceContext) { return { key, content: context.revision?.id ?? "" } },
    })
    registerSource("readme", source)
    const context = { rootDir: "/docs", revision: { id: "pinned", immutable: true } }
    await expect(useSource(source, context).read("README.md")).resolves.toEqual([undefined, "pinned"])
    await expect(useSource("readme", context).read("README.md")).resolves.toEqual([undefined, "pinned"])
    expect(contexts.map(value => value.source)).toEqual(["provider", "readme"])
    expect(contexts.every(value => value !== context)).toBe(true)
    expect(context).toEqual({ rootDir: "/docs", revision: { id: "pinned", immutable: true } })
  })
})
