import frontmatter from "comark/plugins/frontmatter"
import { comarkContent, memory, type ContentPlugin } from "comark-content"
import sqlite from "comark-content/database/sqlite-node"
import json from "comark-content/plugins/json"
import media from "comark-content/plugins/media"
import sqliteFullTextSearch from "comark-content/plugins/sqlite-full-text-search"
import comarkUi from "comark-ui/html"
import { setTimeout as delay } from "node:timers/promises"
import { runInNewContext } from "node:vm"
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest"

import { defineSource, github, useSource } from "@vite-hub/source"
import { clearSources, registerSourceLoaders, registerSources } from "@vite-hub/source/internal/registry"
import type { SourceName } from "@vite-hub/source"
import type { MarkdownDocument } from "comark"

import { contentSource, defineContent, defineContentHandler, renderContentHtml } from "../src/index.ts"
import { createContentClient } from "../src/client.ts"
import type { ContentAuthorize } from "../src/index.ts"

afterEach(clearSources)

it("accepts Web Requests from another realm", async () => {
  const request = runInNewContext(`new Request("https://example.test/content", {
    method: "POST",
    body: "hello",
  })`, { Request }) as Request
  const handler = defineContentHandler({ handler: async input => new Response(await input.text()) })
  const response = await handler.fetch(request)
  expect(response.status).toBe(200)
  await expect(response.text()).resolves.toBe("hello")
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function testPlugin(name: string, setup: ContentPlugin["setup"]): ContentPlugin {
  return { name, setup }
}

describe("contentSource", () => {
  it.each(["index/guide.md", "01.index/guide.md"])("keeps %s root-relative in listing and lookup", async (path) => {
    const source = defineSource({
      name: "docs",
      async getKeys() { return ["guide"] },
      async getItem() { return { content: "# Guide\n", key: "guide", path } },
    })
    const content = defineContent({ sources: { docs: source } })
    try {
      await expect(content.list("docs")).resolves.toEqual([expect.objectContaining({ path: "/guide" })])
      await expect(content.get("/guide")).resolves.toEqual(expect.objectContaining({ path: "/guide" }))
    }
    finally {
      await content.dispose()
    }
  })

  it("returns empty search results without a search plugin", async () => {
    const source = { keys: () => ["guide.md"], getItem: () => "# Guide\n", getItemRaw: () => "# Guide\n" }
    const content = defineContent({ source })
    try {
      await expect(content.search(["default"], "Guide")).resolves.toEqual([])
      const payload = encodeURIComponent(JSON.stringify({ sources: ["default"], query: "Guide" }))
      const response = await content.handler(new Request(`https://example.test/api/content/search/${payload}`))
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual([])
    }
    finally {
      await content.dispose()
    }
  })

  it("gives Comark Content parsed documents, navigation, cache, and runtime handling", async () => {
    const docs = defineSource({
      name: "docs",
      async getKeys() {
        return ["document_1"]
      },
      async getItem() {
        return {
          content: "---\ntitle: Introduction\n---\n# Start\n\nRuntime content.\n",
          key: "document_1",
          path: "guide/index.md",
        }
      },
    })

    const content = defineContent({
      plugins: [sqliteFullTextSearch({ database: sqlite() })],
      sources: { docs },
    })

    await expect(content.list("docs")).resolves.toEqual([
      expect.objectContaining({
        data: { title: "Introduction" },
        path: "/guide",
      }),
    ])
    await expect(content.get("/guide")).resolves.toEqual(
      expect.objectContaining({
        nodes: expect.arrayContaining([expect.any(Array)]),
        path: "/guide",
      }),
    )
    await expect(content.navigation(["docs"])).resolves.toEqual([expect.objectContaining({ path: "/guide", title: "Introduction" })])
    await expect(content.search(["docs"], "Runtime")).resolves.toEqual([
      expect.objectContaining({
        content: "Runtime content.",
        id: "/guide#start",
        source: "docs",
      }),
    ])

    const response = await content.handler(new Request("https://example.test/api/content/get/guide"))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual(expect.objectContaining({ path: "/guide" }))
    await expect(content.cache.keys("docs")).resolves.toEqual(["docs:guide/index.md"])
  })

  it("parses Comark UI blocks by default and lets callers replace a preset plugin", async () => {
    const source = {
      keys: () => ["index.md"],
      getItem: () => "> [!NOTE]\n> Read this.\n",
      getItemRaw: () => "> [!NOTE]\n> Read this.\n",
    }
    const content = defineContent({ sources: { docs: source } })
    expect((await content.get("/"))?.nodes).toEqual(expect.arrayContaining([
      expect.arrayContaining(["github-callout", expect.objectContaining({ type: "note" })]),
    ]))
    const custom = defineContent({
      sources: { docs: source },
      markdown: { plugins: [{ name: "alert", post: state => { state.tree.nodes = [["p", {}, "Custom callout"]] } }] },
    })
    expect((await custom.get("/"))?.nodes).toEqual(expect.arrayContaining([["p", {}, "Custom callout"]]))
  })

  it("renders empty frontmatter after a byte order mark", async () => {
    const markdown = "\uFEFF---\r\n---\r\n\r\n---\r\n\r\n# Rule\r\n"
    const source = { keys: () => ["index.markdown"], getItem: () => markdown, getItemRaw: () => markdown }
    const content = defineContent({ source, markdown: { preset: false }, logger: false })
    try {
      expect((await content.get("/"))?.nodes).toEqual([["hr", {}], ["h1", { id: "rule" }, "Rule"]])
    } finally {
      await content.dispose()
    }
  })

  it("normalizes empty frontmatter with default plugins off only when explicitly registered", async () => {
    const markdown = "---\n---\n\n# Rule\n"
    const source = { keys: () => ["index.md"], getItem: () => markdown, getItemRaw: () => markdown }
    const content = defineContent({ source, markdown: { preset: false, registerDefaultPlugins: false }, logger: false })
    const withFrontmatter = defineContent({ source, markdown: { preset: false, registerDefaultPlugins: false, plugins: [frontmatter()] }, logger: false })
    try {
      expect((await content.get("/"))?.nodes).toEqual([["hr", {}], ["hr", {}], ["h1", { id: "rule" }, "Rule"]])
      expect((await withFrontmatter.get("/"))?.nodes).toEqual([["h1", { id: "rule" }, "Rule"]])
    } finally {
      await content.dispose()
      await withFrontmatter.dispose()
    }
  })

  it("renders empty frontmatter containing a blank line", async () => {
    const markdown = "---\n\n---\n\n# Rule\n"
    const source = { keys: () => ["index.md"], getItem: () => markdown, getItemRaw: () => markdown }
    const content = defineContent({ source, markdown: { preset: false }, logger: false })
    try {
      expect((await content.get("/"))?.nodes).toEqual([["h1", { id: "rule" }, "Rule"]])
    } finally {
      await content.dispose()
    }
  })

  it("gives custom parsers the original text", async () => {
    const text = "---\n---\n\nBody\n"
    const source = { keys: () => ["custom.txt"], getItem: () => text, getItemRaw: () => text }
    const plugin = testPlugin("custom-parser", context => {
      context.addParser([".md", ".txt"], async ({ read }) => ({ data: { text: await read() } }))
    })
    const content = defineContent({ source, plugins: [plugin], logger: false })
    try {
      expect((await content.get("/custom"))?.data).toEqual({ text })
    } finally {
      await content.dispose()
    }
  })

  it("parses with the caller's plugins alone when the preset is off", async () => {
    const markdown = "A [link](https://example.com).\n"
    const source = { keys: () => ["index.md"], getItem: () => markdown, getItemRaw: () => markdown }
    const preset = defineContent({ source })
    const own = defineContent({ source, markdown: { preset: false, plugins: [] } })
    try {
      expect(JSON.stringify((await preset.get("/"))?.nodes)).toContain("chip")
      expect((await own.get("/"))?.nodes).toEqual([["p", {}, "A ", ["a", { href: "https://example.com" }, "link"], "."]])
    } finally {
      await preset.dispose()
      await own.dispose()
    }
  })

  it("leaves HTML-only quiz processing opt-in for a custom renderer", async () => {
    const markdown = "::question\nChoose one.\n\n- [x] Yes\n- [ ] No\n::\n"
    const source = { keys: () => ["index.md"], getItem: () => markdown, getItemRaw: () => markdown }
    const content = defineContent({ source })
    const custom = defineContent({ source, markdown: { plugins: comarkUi().plugins.filter(plugin => plugin.name === "comark-quiz") } })
    try {
      const page = await content.get("/")
      const question = page?.nodes.find(node => Array.isArray(node) && node[0] === "question")
      expect(question?.[1]).not.toHaveProperty("number")
      const customPage = await custom.get("/")
      const customQuestion = customPage?.nodes.find(node => Array.isArray(node) && node[0] === "question")
      expect(customQuestion?.[1]).toHaveProperty("number", "1")
    } finally {
      await content.dispose()
      await custom.dispose()
    }
  })

  it("accepts source name arrays from another JavaScript realm", async () => {
    const content = defineContent({
      sources: {
        docs: {
          keys: () => ["index.md"],
          getItem: () => "# Docs",
          getItemRaw: () => "# Docs",
        },
      },
    })
    const names = runInNewContext("['docs']") as string[]

    await expect(content.list(names)).resolves.toEqual([expect.objectContaining({ path: "/" })])
  })

  it("routes named-source cache and plugin operations across multiple instances", async () => {
    function source(title: string) {
      return {
        keys: () => ["index.md"],
        getItem: () => `# ${title}`,
        getItemRaw: () => title,
      }
    }
    const content = defineContent({
      plugins: [
        media(),
        { name: "custom", setup: () => ({ greeting: () => "hello" }) },
      ],
      sources: {
        first: contentSource(source("First"), { prefix: "/first" }),
        second: contentSource(source("Second"), { prefix: "/second" }),
      },
    })
    await content.init()
    expect(content.greeting()).toBe("hello")
    expect(content.media.get).toBeTypeOf("function")
    expect(content.getSource("second")?.prefix).toBe("/second")
    expect(await content.list("second")).toEqual([expect.objectContaining({ path: "/second" })])
    await content.cache.refresh("second")
    expect(await content.cache.keys()).toEqual(["first:index.md", "second:index.md"])
    expect(await content.cache.get("second:index.md")).toMatchObject({ path: "/second" })
    await content.cache.invalidate("second:index.md")
    expect(await content.cache.get("second:index.md")).toBeNull()
    expect(await content.get("/second")).toMatchObject({ path: "/second" })
    await content.dispose()
  })

  it("preserves plugin methods whose names are inherited by the runtime object", () => {
    const plugin: ContentPlugin<{ constructor: () => string }> = {
      name: "prototype-key",
      setup: () => ({ constructor: () => "plugin-constructor" }),
    }
    const content = defineContent({
      plugins: [plugin],
      source: {
        keys: () => [],
        getItem: () => "",
        getItemRaw: () => "",
      },
    })

    expect((content as unknown as { constructor: () => string }).constructor()).toBe("plugin-constructor")
  })

  it.each(["definition", "name", "factory"] as const)("uses a fresh reader on refresh with a %s", async (input) => {
    let revision = 1
    const prepared: string[] = []
    const docs = defineSource({
      name: "live",
      async resolveRevision() {
        return { id: String(revision), immutable: true }
      },
      async prepare(ctx) {
        prepared.push(ctx.revision!.id)
      },
      async getKeys() {
        return ["index.md"]
      },
      async getItem(_key, ctx) {
        return {
          content: `# Revision ${ctx.revision?.id}`,
          key: "index.md",
        }
      },
    })
    registerSources({ docs })
    const source = input === "definition" ? docs : input === "name" ? "docs" : () => useSource(docs)
    const content = defineContent({ access: "public", sources: { live: source } })
    const initial = await content.get("/", { fresh: true })
    expect(JSON.stringify(initial?.nodes)).toContain("Revision 1")

    revision = 2
    await content.cache.refresh("live")

    const refreshed = await content.get("/")
    expect(JSON.stringify(refreshed?.nodes)).toContain("Revision 2")
    expect(prepared).toContain("1")
    expect(prepared.at(-1)).toBe("2")
  })

  it("loads a Source file of a name on the first read", async () => {
    let loads = 0
    registerSourceLoaders({
      docs: async () => {
        loads++
        return { default: defineSource({ name: "docs", getKeys: async () => ["index.md"], getItem: async key => ({ key, content: "# Lazy docs" }) }) }
      },
    })
    const content = defineContent({ access: "public", sources: { docs: "docs" } })
    expect(loads).toBe(0)

    expect(JSON.stringify((await content.get("/", { fresh: true }))?.nodes)).toContain("Lazy docs")
    await content.cache.refresh("docs")
    expect(loads).toBe(1)
  })

  it("reads one known document on get instead of every Source item", async () => {
    const files = new Map(Array.from({ length: 50 }, (_, index) => [`page-${index}.md`, `# Page ${index}\n`]))
    const reads: string[] = []
    let listings = 0
    const docs = defineSource({
      name: "docs",
      async getKeys() {
        listings++
        return [...files.keys()]
      },
      async getItem(key) {
        reads.push(key)
        const content = files.get(key)
        if (content === undefined) throw new Error(`missing ${key}`)
        return { content, key, path: key }
      },
    })
    const content = defineContent({ sources: { docs } })

    await expect(content.list("docs")).resolves.toHaveLength(50)
    reads.length = 0
    listings = 0
    files.set("page-1.md", "# Edited\n")
    expect((await content.get("/page-1"))?.nodes).toEqual(expect.arrayContaining([expect.arrayContaining(["h1"])]))
    expect(JSON.stringify((await content.get("/page-1"))?.nodes)).toContain("Edited")
    await content.get("/page-2")
    expect(reads).toEqual(["page-1.md", "page-2.md"])
    expect(listings).toBe(0)

    files.set("page-new.md", "# New\n")
    files.delete("page-3.md")
    await content.cache.refresh("docs")
    const paths = (await content.list("docs")).map(document => document.path)
    expect(paths).toContain("/page-new")
    expect(paths).not.toContain("/page-3")
    await expect(content.get("/page-new")).resolves.toEqual(expect.objectContaining({ path: "/page-new" }))
    await content.dispose()
  })

  it("keeps separate Content instances on their own adapted Source loads", async () => {
    let revision = 0
    const source = contentSource(() => ({
      async items() {
        return [{ content: `---\ntitle: Revision ${++revision}\n---\n# Content`, key: "index.md" }]
      },
    }), { prefix: "/docs" })
    const first = defineContent({ access: "public", source })
    const second = defineContent({ access: "public", source })

    await first.init()
    await second.init()
    await expect(first.list()).resolves.toEqual([expect.objectContaining({ data: { title: "Revision 1" } })])
    await expect(second.list()).resolves.toEqual([expect.objectContaining({ data: { title: "Revision 2" } })])

    await first.cache.refresh("default")
    await expect(first.list()).resolves.toEqual([expect.objectContaining({ data: { title: "Revision 3" } })])
    await expect(second.list()).resolves.toEqual([expect.objectContaining({ data: { title: "Revision 2" } })])
    expect(revision).toBe(3)
    await Promise.all([first.dispose(), second.dispose()])
  })

  it("keeps each adapted source on one revision while async init parsers read", async () => {
    const revisions = { first: 0, second: 0 }
    const parsed: string[] = []
    registerSources({
      first: {
        name: "first",
        async resolveRevision() {
          return { id: `first-${++revisions.first}`, immutable: true }
        },
        async getKeys() {
          return ["one.slow", "two.slow"]
        },
        async getItem(key, ctx) {
          return { content: `${ctx.revision?.id}:${key}`, key }
        },
      },
      second: {
        name: "second",
        async resolveRevision() {
          return { id: `second-${++revisions.second}`, immutable: true }
        },
        async getKeys() {
          return ["one.slow", "two.slow"]
        },
        async getItem(key, ctx) {
          return { content: `${ctx.revision?.id}:${key}`, key }
        },
      },
    })

    const content = defineContent({
      access: "public",
      plugins: [testPlugin("async-init", (content) => {
        content.addParser([".slow"], async ({ partial, read }) => {
          await delay(10)
          const text = await read()
          parsed.push(text)
          return { data: { text }, kind: "document", partial }
        })
      })],
      sources: { first: "first" as SourceName, second: "second" as SourceName },
    })

    await content.init()

    expect(revisions).toEqual({ first: 1, second: 1 })
    expect(parsed.sort()).toEqual([
      "first-1:one.slow",
      "first-1:two.slow",
      "second-1:one.slow",
      "second-1:two.slow",
    ])
  })

  it("keeps overlapping refreshes on separate reader revisions", async () => {
    let revision = 0
    registerSources({
      overlap: {
        name: "overlap",
        async resolveRevision() {
          return { id: String(++revision), immutable: true }
        },
        async getKeys() {
          return ["one.slow", "two.slow"]
        },
        async getItem(key, ctx) {
          return { content: `revision ${ctx.revision?.id}`, key }
        },
      },
    })
    let readBarrier: ReturnType<typeof deferred> | undefined
    let blockedParsers = 0
    let expectedBlockedParsers = 2
    let parsersStarted = deferred()
    const content = defineContent({
      access: "public",
      plugins: [testPlugin("overlap", (content) => {
        content.addParser([".slow"], async ({ partial, read }) => {
          const firstText = await read()
          if (readBarrier) {
            blockedParsers++
            if (blockedParsers === expectedBlockedParsers) parsersStarted.resolve()
            await readBarrier.promise
          }
          const texts = [firstText, await read()]
          return { data: { text: texts[0], texts }, kind: "document", partial }
        })
      })],
      sources: { overlap: "overlap" as SourceName },
    })
    await content.init()

    readBarrier = deferred()
    const firstRefresh = content.cache.refresh("overlap")
    await parsersStarted.promise
    expectedBlockedParsers = 4
    parsersStarted = deferred()
    const secondRefresh = content.cache.refresh("overlap")
    await parsersStarted.promise

    expect(revision).toBe(3)
    readBarrier.resolve()
    readBarrier = undefined

    const [firstFiles, secondFiles] = await Promise.all([firstRefresh, secondRefresh])
    expect(firstFiles.map(file => file.data.text)).toEqual(["revision 2", "revision 2"])
    expect(secondFiles.map(file => file.data.text)).toEqual(["revision 3", "revision 3"])
    expect(revision).toBe(3)

    blockedParsers = 0
    expectedBlockedParsers = 2
    parsersStarted = deferred()
    readBarrier = deferred()
    const thirdRefresh = content.cache.refresh("overlap")
    await parsersStarted.promise
    expectedBlockedParsers = 4
    parsersStarted = deferred()
    const snapshot = content.cache.snapshot("overlap", { compress: false })
    await parsersStarted.promise

    expect(revision).toBe(5)
    readBarrier.resolve()
    readBarrier = undefined

    const [, artifact] = await Promise.all([thirdRefresh, snapshot])
    expect(artifact?.data).toContain('"text":"revision 5"')
    expect(revision).toBe(5)

    blockedParsers = 0
    expectedBlockedParsers = 2
    parsersStarted = deferred()
    readBarrier = deferred()
    const fourthRefresh = content.cache.refresh("overlap")
    await parsersStarted.promise
    expectedBlockedParsers = 3
    parsersStarted = deferred()
    const freshGet = content.get("/one", { fresh: true })
    await parsersStarted.promise

    expect(revision).toBe(7)
    readBarrier.resolve()
    readBarrier = undefined

    const [, freshFile] = await Promise.all([fourthRefresh, freshGet])
    expect(freshFile?.data.texts).toEqual(["revision 7", "revision 7"])
    expect(revision).toBe(7)
  })

  it("retains a failed load until its other parsers settle", async () => {
    let revision = 0
    let failLoad = false
    registerSources({
      errors: {
        name: "errors",
        async resolveRevision() {
          return { id: String(++revision), immutable: true }
        },
        async getKeys() {
          return ["fail.test", "late.test"]
        },
        async getItem(key, ctx) {
          return { content: `revision ${ctx.revision?.id}`, key }
        },
      },
    })
    const lateParserStarted = deferred()
    const releaseLateParser = deferred()
    const lateParserFinished = deferred()
    const parsed: string[] = []
    const content = defineContent({
      access: "public",
      logger: false,
      onError: "throw",
      plugins: [testPlugin("load-error", (content) => {
        content.addParser([".test"], async ({ filepath, onError, partial, read }) => {
          if (filepath === "fail.test" && failLoad) {
            if (onError === "throw") throw new Error("expected parse failure")
            return null
          }
          if (filepath === "late.test" && failLoad) {
            lateParserStarted.resolve()
            await releaseLateParser.promise
          }
          const text = await read()
          parsed.push(text)
          if (filepath === "late.test" && failLoad) lateParserFinished.resolve()
          return { data: { text }, kind: "document", partial }
        })
      })],
      sources: { errors: "errors" as SourceName },
    })
    await content.init()

    failLoad = true
    let failedRefreshSettled = false
    const failedRefresh = content.cache.refresh("errors").finally(() => {
      failedRefreshSettled = true
    })
    await lateParserStarted.promise
    await expect(failedRefresh).rejects.toThrow("expected parse failure")
    expect(failedRefreshSettled).toBe(true)
    expect(revision).toBe(2)

    failLoad = false
    const nextRefresh = content.cache.refresh("errors")
    await expect(nextRefresh).resolves.toEqual([
      expect.objectContaining({ data: { text: "revision 3" } }),
      expect.objectContaining({ data: { text: "revision 3" } }),
    ])
    failLoad = true
    releaseLateParser.resolve()
    await lateParserFinished.promise
    expect(parsed).toContain("revision 2")
    expect(revision).toBe(3)
  })

  it("accepts an items-only reader and preserves its selected revision", async () => {
    let revision = 1
    const definition = defineSource({
      name: "explicit",
      async resolveRevision() {
        return { id: String(revision), immutable: true }
      },
      async getKeys() {
        return ["index.md"]
      },
      async getItem(key, ctx) {
        return { content: `revision ${ctx.revision?.id}`, key }
      },
    })
    const reader = useSource(definition)
    const source = contentSource({ items: () => reader.items() })
    await source.keys()
    await expect(source.getItem("index.md")).resolves.toBe("revision 1")

    revision = 2
    await source.keys()
    await expect(source.getItem("index.md")).resolves.toBe("revision 1")
  })

  it("accepts direct structured definitions in the single-source form", async () => {
    const settings = defineSource({
      name: "settings",
      async getKeys() {
        return ["settings.json"]
      },
      async getItem(key) {
        return { key, data: { theme: "dark" as const } }
      },
    })
    const reader = useSource(settings)
    expectTypeOf((await reader.get("settings.json"))[1]).toMatchTypeOf<{ data: { theme: "dark" } } | undefined>()
    const content = defineContent({ plugins: [json()], source: settings })
    await expect(content.get("/settings")).resolves.toEqual(expect.objectContaining({ data: { theme: "dark" } }))
  })

  it("serves media from the latest refreshed reader", async () => {
    let revision = 1
    registerSources({
      media: {
        name: "media",
        async getKeys() {
          return ["logo.png"]
        },
        async getItem() {
          return { content: Uint8Array.of(revision), key: "logo.png" }
        },
      },
    })

    const content = defineContent({
      access: "public",
      plugins: [media()],
      sources: { media: "media" as any },
    })
    await content.init()

    revision = 2
    await content.cache.refresh("media")
    revision = 3
    await content.cache.refresh("media")

    await expect(content.media.get("/logo.png")).resolves.toEqual(Uint8Array.of(3))
  })

  it("serializes structured Source data for Comark parsers", async () => {
    registerSources({
      records: {
        name: "records",
        async getKeys() {
          return ["settings.json"]
        },
        async getItem() {
          return { data: { theme: "dark" }, key: "settings.json" }
        },
      },
    })

    const source = contentSource(useSource("records" as any))
    await expect(source.keys()).resolves.toEqual(["settings.json"])
    await expect(source.getItem("settings.json")).resolves.toBe('{"theme":"dark"}')
    await expect(source.getItemRaw("settings.json")).resolves.toEqual({ theme: "dark" })
  })

  it("decodes binary content from another realm", async () => {
    const binary = runInNewContext("new Uint8Array([72, 105])")
    const source = contentSource({
      async items() {
        return [{ content: binary, key: "hello.txt" }]
      },
    } as never)

    await expect(source.getItem("hello.txt")).resolves.toBe("Hi")
  })

  it("does not decode a tagged non-Uint8Array view", async () => {
    const view = new DataView(Uint8Array.of(72, 105).buffer)
    Object.defineProperty(view, Symbol.toStringTag, { value: "Uint8Array" })
    const source = contentSource({
      async items() {
        return [{ content: view, key: "hello.txt" }]
      },
    } as never)

    await expect(source.getItem("hello.txt")).resolves.toBe(view)
  })

  it("refreshes a direct adapter passed to raw Comark Content", async () => {
    let revision = 0
    const parsed: string[] = []
    registerSources({
      direct: {
        name: "direct",
        async resolveRevision() {
          return { id: String(++revision), immutable: true }
        },
        async getKeys() {
          return ["index.md"]
        },
        async getItem(key, ctx) {
          return { content: `revision ${ctx.revision?.id}`, key }
        },
      },
    })
    const content = comarkContent("direct", {
      plugins: [testPlugin("direct-refresh", (content) => {
        content.addParser([".md"], async ({ partial, read }) => {
          const texts = await Promise.all([read(), read()])
          parsed.push(...texts)
          return { data: { text: texts[0] }, kind: "document", partial }
        })
      })],
      source: contentSource("direct" as SourceName),
    })

    await content.init()
    await content.refresh()
    await content.refresh()

    expect(revision).toBe(3)
    expect(parsed).toEqual([
      "revision 1",
      "revision 1",
      "revision 2",
      "revision 2",
      "revision 3",
      "revision 3",
    ])
  })

  it("keeps the last completed raw enumeration after a direct adapter fails", async () => {
    let fail = false
    registerSources({
      raw: {
        name: "raw",
        async getKeys() {
          if (fail) throw new Error("expected enumeration failure")
          return ["logo.png"]
        },
        async getItem(key) {
          return { content: Uint8Array.of(1), key }
        },
      },
    })
    const source = contentSource("raw" as SourceName)

    await expect(source.keys()).resolves.toEqual(["logo.png"])
    await expect(source.getItemRaw("logo.png")).resolves.toEqual(Uint8Array.of(1))
    fail = true
    await expect(source.keys()).rejects.toThrow("expected enumeration failure")
    await expect(source.getItemRaw("logo.png")).resolves.toEqual(Uint8Array.of(1))
  })

  it.each(["registered", "native"] as const)("preserves adapted source options across fresh load adapters (%s)", async (kind) => {
    registerSources({
      options: {
        name: "options",
        async getKeys() { return ["start.md"] },
        async getItem(key) { return { key, content: "# Start" } },
      },
    })
    const schema = { properties: { title: { type: "string" } }, type: "object" } as const
    const input = kind === "registered" ? "options" as SourceName : {
      keys: () => ["start.md"],
      getItem: () => "# Start",
      getItemRaw: () => "# Start",
    }
    const adapted = contentSource(input, { prefix: "/base", schema, url: "/:id" })
    const source = contentSource(adapted, { prefix: "/docs" })
    const content = defineContent({
      access: "public",
      sources: {
        docs: source,
        overridden: contentSource(adapted, { prefix: "/other", url: ({ id }) => `/custom/${id}` }),
      },
      seo: { sitemap: true },
      route: false,
      logger: false,
    })

    try {
      expect(content.getSource("docs")).toMatchObject({ prefix: "/docs", schema })
      expect(await content.sitemap()).toEqual([
        { collection: "docs", id: "docs/start", loc: "/docs/start" },
        { collection: "overridden", id: "other/start", loc: "/custom/other/start" },
      ])
    } finally {
      await content.dispose()
    }
  })

  it("rejects source and sources together", () => {
    expect(() => defineContent({
      source: "source" as SourceName,
      sources: { docs: "sources" as SourceName },
    })).toThrow()
  })

  it("rejects Comark parse plugins in plugins", () => {
    const knap = { name: "knap", pre() {} }
    expect(() => defineContent({ plugins: [knap], source: "source" as SourceName })).toThrow(expect.objectContaining({
      code: "CONTENT_PLUGINS_PARSE_PLUGIN",
      message: expect.stringContaining("defineContent({ markdown: { plugins } })"),
    }))

    const mixed = { name: "mixed", setup() {}, post() {} }
    expect(() => defineContent({ plugins: [mixed], source: "source" as SourceName })).toThrow(expect.objectContaining({
      code: "CONTENT_PLUGINS_PARSE_PLUGIN",
      message: expect.stringContaining("defineContent({ markdown: { plugins } })"),
    }))
  })

  it("runs Comark parse plugins from markdown.plugins", async () => {
    const content = defineContent({
      markdown: {
        plugins: [{
          name: "checked",
          post(state) {
            state.tree.meta.checked = true
          },
        }],
      },
      source: { keys: () => ["index.md"], getItem: () => "# Docs", getItemRaw: () => "# Docs" },
    })

    await expect(content.get("/")).resolves.toMatchObject({ meta: { checked: true } })
    await content.dispose()
  })

  it("preserves native Comark Content Sources", async () => {
    const source = {
      async keys() {
        return ["index.md"]
      },
      async getItem() {
        return "# Native"
      },
      async getItemRaw() {
        return "# Native"
      },
    }

    const content = defineContent({ source })
    expect(content.getSource("default")).toBe(source)
    await expect(content.get("/")).resolves.toEqual(expect.objectContaining({ path: "/" }))
  })

  it("preserves a native Source named __proto__", () => {
    const source = {
      async keys() {
        return ["index.md"]
      },
      async getItem() {
        return "# Native"
      },
      async getItemRaw() {
        return "# Native"
      },
    }
    const content = defineContent({ sources: Object.fromEntries([["__proto__", source]]) })

    expect(content.getSource("__proto__")).toBe(source)
  })

  it("preserves prototype-backed native Sources when applying options", async () => {
    class PrototypeSource {
      #content = "# Native"
      prefix = "original"

      async keys() {
        return ["index.md"]
      }

      async getItem() {
        return this.#content
      }

      async getItemRaw() {
        return this.#content
      }
    }

    const source = contentSource(new PrototypeSource(), { prefix: "configured" })

    expect(source.prefix).toBe("configured")
    await expect(source.keys()).resolves.toEqual(["index.md"])
    await expect(source.getItem("index.md")).resolves.toBe("# Native")
  })

  it("preserves native Sources with null-parent constructor prototypes", async () => {
    class NullProtoSource extends null {
      constructor() {
        return Object.create(new.target.prototype)
      }

      async keys() {
        return ["index.md"]
      }

      async getItem() {
        return "# Native"
      }

      async getItemRaw() {
        return "# Native"
      }
    }

    const source = contentSource(new NullProtoSource(), { prefix: "configured" })
    expect(source.prefix).toBe("configured")
    await expect(source.keys()).resolves.toEqual(["index.md"])
    await expect(source.getItem("index.md")).resolves.toBe("# Native")
  })

  it("preserves ViteHub Sources inherited from null-parent constructor prototypes", async () => {
    class NullProtoSource extends null {
      constructor() {
        return Object.create(new.target.prototype)
      }

      async getKeys() {
        return ["index.md"]
      }

      async getItem() {
        return { content: "# Native", key: "index.md" }
      }
    }

    class DerivedSource extends NullProtoSource {}

    const source = contentSource(new DerivedSource() as never)
    await expect(source.keys()).resolves.toEqual(["index.md"])
    await expect(source.getItem("index.md")).resolves.toBe("# Native")
  })

  it("reads inherited class accessors with the source instance as this", async () => {
    class AccessorSource {
      #content = "# Native"

      get keys() {
        return async () => ["index.md"]
      }

      get getItem() {
        const content = this.#content
        return async () => content
      }

      get getItemRaw() {
        const content = this.#content
        return async () => content
      }
    }

    const source = contentSource(new AccessorSource() as never)
    await expect(source.keys()).resolves.toEqual(["index.md"])
    await expect(source.getItem("index.md")).resolves.toBe("# Native")
  })

  it("decodes content bytes created in another realm", async () => {
    const foreignBytes = runInNewContext("new Uint8Array([35, 32, 70, 111, 114, 101, 105, 103, 110])")
    const source = contentSource({
      items: async () => [{ key: "index.md", content: foreignBytes }],
    } as never)

    await expect(source.getItem("index.md")).resolves.toBe("# Foreign")
  })

  it("does not treat a reader with inherited Comark methods as a native source", async () => {
    const source = Object.assign(Object.create({
      keys: async () => ["inherited.md"],
      getItem: async () => "# Inherited",
      getItemRaw: async () => "# Inherited",
    }), {
      items: async () => [{ content: "# Reader", key: "reader.md" }],
    })

    const adapted = contentSource(source as never)
    await expect(adapted.keys()).resolves.toEqual(["reader.md"])
    await expect(adapted.getItem("reader.md")).resolves.toBe("# Reader")
  })

  it("does not treat a reader with inherited Source methods as a Source definition", async () => {
    const source = Object.assign(Object.create({
      getKeys: async () => ["inherited.md"],
      getItem: async () => ({ content: "# Inherited", key: "inherited.md" }),
    }), {
      items: async () => [{ content: "# Reader", key: "reader.md" }],
    })

    const adapted = contentSource(source as never)
    await expect(adapted.keys()).resolves.toEqual(["reader.md"])
    await expect(adapted.getItem("reader.md")).resolves.toBe("# Reader")
  })

  it("does not treat a reader from another realm's Object.prototype as a native source", async () => {
    const source = runInNewContext(`
      Object.prototype.keys = async () => ["inherited.md"];
      Object.prototype.getItem = async () => "# Inherited";
      Object.prototype.getItemRaw = async () => "# Inherited";
      ({ items: async () => [{ content: "# Reader", key: "reader.md" }] })
    `)

    const adapted = contentSource(source as never)
    await expect(adapted.keys()).resolves.toEqual(["reader.md"])
    await expect(adapted.getItem("reader.md")).resolves.toBe("# Reader")
  })

  it("rejects duplicate public paths", async () => {
    registerSources({
      duplicate: {
        name: "duplicate",
        async getKeys() {
          return ["one", "two"]
        },
        async getItem(key: "one" | "two") {
          return { content: key, key, path: "same.md" }
        },
      },
    })

    await expect(contentSource(useSource("duplicate" as any)).keys()).rejects.toThrow("duplicate content path")
  })

  it("fails the load when two files get one public path, and keeps non-Latin file names", async () => {
    const pages = (...keys: string[]) => ({ keys: () => keys, getItem: (key: string) => `# ${key}\n`, getItemRaw: (key: string) => `# ${key}\n` })
    const paths = async (...keys: string[]) => {
      const content = defineContent({ sources: { docs: pages(...keys) } })
      try {
        return (await content.list("docs")).map(item => item.path).sort()
      }
      finally {
        await content.dispose()
      }
    }
    await expect(paths("guide.md", "guide/index.md")).rejects.toMatchObject({ code: "CONTENT_R0003", message: expect.stringContaining('"/guide"') })
    await expect(paths("1.intro.md", "2.intro.md")).rejects.toMatchObject({ code: "CONTENT_R0003", message: expect.stringContaining("2.intro.md") })
    await expect(paths("Guide.md", "guide.md")).rejects.toMatchObject({ code: "CONTENT_R0003" })
    await expect(paths("日本語.md", "中文.md")).resolves.toEqual(["/中文", "/日本語"])
    await expect(paths("guide/index.md", "guide/日本語.md", "guide/中文.md", "guide/привет.md")).resolves.toEqual(["/guide", "/guide/privet", "/guide/中文", "/guide/日本語"])
    await expect(paths("guide.md", "guide/setup.md")).resolves.toEqual(["/guide", "/guide/setup"])
    await expect(paths("docs/1.日本語/index.md", "docs/1.日本語/2.設定.md")).resolves.toEqual(["/docs/日本語", "/docs/日本語/設定"])
    await expect(paths("Résumé/index.md", "Résumé/日本語.md", "A&B/日本語.md", "ab/日本語.md")).resolves.toEqual(["/aandb/日本語", "/ab/日本語", "/resume", "/resume/日本語"])
    const content = defineContent({ sources: { docs: pages("日本語.md") } })
    try {
      expect((await content.get("/日本語"))?.nodes).toEqual(expect.arrayContaining([expect.arrayContaining(["h1"])]))
    }
    finally {
      await content.dispose()
    }
  })

  it("round-trips listed Unicode paths through the public client", async () => {
    const content = defineContent({ access: "public", sources: { docs: { items: async () => [{ key: "日本語.md", content: "# Guide" }] } } })
    const fetch = async (url: string, init?: RequestInit) => content.handler(new Request(url, init))
    vi.stubGlobal("fetch", fetch)
    try {
      for (const client of [createContentClient({ baseURL: "https://example.test" }), createContentClient("docs", { baseURL: "https://example.test" })]) {
        const [item] = await client.list()
        expect(item?.path).toBe("/日本語")
        await expect(client.get(item!.path)).resolves.toMatchObject({ path: "/日本語" })
      }
    }
    finally {
      vi.unstubAllGlobals()
      await content.dispose()
    }
  })

  it("preserves app path overrides and checks links to Unicode paths", async () => {
    const content = defineContent({
      route: false,
      sources: { docs: contentSource({ items: async () => [
        { key: "docs/guide.md", content: "[Guide](/docs/日本語)" },
        { key: "docs/日本語.md", content: "# Guide" },
      ] }, { url: "/:id" }) },
      hooks: { "file:parsed": ({ file }) => {
        if (file?.meta.stem === "docs/guide") file.path = "/help"
      } },
    })
    try {
      await expect(content.get("/help")).resolves.toMatchObject({ path: "/help" })
      await expect(content.check()).resolves.toMatchObject({ ok: true })
    }
    finally {
      await content.dispose()
    }
  })

  it("reparses Source paths cached before Unicode recovery", async () => {
    const driver = memory()
    const source = { items: async () => [{ key: "日本語.md", content: "# Guide" }] }
    const legacy = comarkContent("default", { source: contentSource(source), hooks: { "file:parsed": ({ file }) => {
      if (file) file.path = "/"
    } }, cache: { driver: {
      ...driver,
      setItem: (key, value, options) => driver.setItem?.(`vitehub-content-v3:${key}`, value, options),
    } } })
    await legacy.refresh()
    await expect(legacy.list()).resolves.toMatchObject([{ path: "/" }])
    await legacy.dispose()
    const content = defineContent({ route: false, source, cache: { driver } })
    try {
      await expect(content.list()).resolves.toMatchObject([{ path: "/日本語" }])
    }
    finally {
      await content.dispose()
    }
  })

  it("rejects unsafe public paths", async () => {
    registerSources({
      unsafe: {
        name: "unsafe",
        async getKeys() {
          return ["secret"]
        },
        async getItem() {
          return { content: "secret", key: "secret", path: "../secret.md" }
        },
      },
    })

    await expect(contentSource(useSource("unsafe" as any)).keys()).rejects.toThrow("Content Source path escapes the source root")
  })

  it("reports malformed source paths with the content diagnostic", async () => {
    const malformed = contentSource({
      items: async () => [{ key: 42, content: "# Invalid" }],
    } as never)

    await expect(malformed.keys()).rejects.toMatchObject({ code: "CONTENT_R0001" })
  })

  it("reports an explicitly malformed path even when the key is valid", async () => {
    const malformed = contentSource({
      items: async () => [{ key: "valid.md", path: 0, content: "# Invalid" }],
    } as never)

    await expect(malformed.keys()).rejects.toMatchObject({ code: "CONTENT_R0001" })
  })

  it("honors an inherited source path", async () => {
    const prototype = { path: "declared.md" }
    const item = Object.assign(Object.create(prototype), { key: "fallback.md", content: "# Declared" })
    const source = contentSource({ items: async () => [item] } as never)

    await expect(source.keys()).resolves.toEqual(["declared.md"])
  })

  it("falls back to the key when the optional path is undefined", async () => {
    const source = contentSource({
      items: async () => [{ key: "fallback.md", path: undefined, content: "# Fallback" }],
    } as never)

    await expect(source.keys()).resolves.toEqual(["fallback.md"])
  })
})

describe("renderContentHtml", () => {
  it("renders a document with the Comark UI components that Content parses, and app components", async () => {
    const content = defineContent({ route: false, source: { async items() { return [{ key: "guide", path: "guide.md", content: "# Guide\n\nArea $x^2$.\n\n::alert{type=\"info\"}\nNote\n::\n" }] } } })
    const guide = (await content.get("/guide"))!
    const html = await renderContentHtml(guide)
    expect(html).toContain("<h1 id=\"guide\">Guide</h1>")
    expect(html).toMatch(/<math>.*<mi>x<\/mi>/)
    expect(html).not.toMatch(/<(formula|typeset-styles)[\s>]/)
    expect(await renderContentHtml(guide, { components: { alert: () => "<aside>custom</aside>" } })).toContain("<aside>custom</aside>")
    expect(await renderContentHtml(guide, { transformNode: ({ node, renderData }) => {
      if (node[0] === "h1") return { props: { "data-source": renderData.meta.source } }
    } })).toContain('data-source="default"')
  })

  it("removes script elements, event handlers, and javascript: URLs that a Markdown author writes", async () => {
    const markdown = [
      "# Post",
      "",
      "<script>alert(1)</script>",
      "",
      "<img src=x onerror=\"alert(2)\">",
      "",
      "::script",
      "alert(3)",
      "::",
      "",
      "::div{onclick=\"alert(4)\"}",
      "Click",
      "::",
      "",
      ":span[Hover]{onmouseover=\"alert(5)\"}",
      "",
      "::iframe{src=\"https://example.com\"}",
      "::",
      "",
      ":a[Link]{href=\"javascript:alert(6)\"}",
      "",
      ":a[Encoded]{href=\"java&#115;cript:alert(7)\"}",
      "",
      "[Safe](https://vitehub.dev) and $x^2$",
    ].join("\n")
    const content = defineContent({ route: false, source: { async items() { return [{ key: "post", path: "post.md", content: markdown }] } } })
    const html = await renderContentHtml((await content.get("/post"))!)
    expect(html).not.toContain("alert(")
    expect(html).not.toMatch(/<iframe[\s>]/i)
    expect(html).not.toMatch(/\s(onclick|onerror|onmouseover)=/i)
    expect(html).not.toMatch(/javascript:|java&#115;cript/i)
    expect(html).toContain("<div>")
    expect(html).toContain("Hover")
    expect(html).toMatch(/<a [^>]*href="https:\/\/vitehub\.dev"/)
    expect(html).toMatch(/<math>.*<mi>x<\/mi>/)
    expect(await renderContentHtml({ nodes: [["div", { onclick: "alert(4)" }, "Click"]] }, { sanitize: false })).toContain("onclick=\"alert(4)\"")
  })

  it("renders current document nodes without sharing changes from render hooks", async () => {
    const document = { nodes: [["h1", {}, "Original"]] } satisfies Pick<MarkdownDocument, "nodes">
    expect(await renderContentHtml(document, { transformNode: ({ node }) => {
      if (node[0] === "h1") node[2] = "Transformed"
    } })).toContain(">Transformed</h1>")
    expect(await renderContentHtml(document)).toContain(">Original</h1>")
    document.nodes.splice(0, 1, ["h1", {}, "Updated"])
    expect(await renderContentHtml(document)).toContain(">Updated</h1>")
  })

  it("renders the body, not the frontmatter, unless the author writes ::properties", async () => {
    const content = defineContent({ route: false, source: { async items() {
      return [
        { key: "post", path: "post.md", content: "---\ntitle: Launch notes\nauthor: Ada\ndate: 2026-11-01\n---\n\n# Launch\n" },
        { key: "review", path: "review.md", content: "---\nauthor: Ada\n---\n\n# Review\n\n::properties\n::\n" },
      ]
    } } })
    const post = (await content.get("/post"))!
    expect(post.nodes.some(node => Array.isArray(node) && node[0] === "properties")).toBe(false)
    const html = await renderContentHtml(post)
    expect(html).toContain("<h1 id=\"launch\">Launch</h1>")
    expect(html).not.toContain("Ada")
    expect(await renderContentHtml((await content.get("/review"))!)).toContain("Ada")
  })

  it("reparses empty frontmatter cached under the previous parser version", async () => {
    const driver = memory()
    const legacyDriver = {
      getItem: (key: string) => driver.getItem(`vitehub-content-v3:${key}`, {}),
      setItem: (key: string, value: string) => driver.setItem?.(`vitehub-content-v3:${key}`, value, {}),
      async getKeys(base: string) {
        return (await driver.getKeys(`vitehub-content-v3:${base}`, {})).map(key => key.slice("vitehub-content-v3:".length))
      },
    }
    const markdown = "---\n---\n\n# Rule\n"
    const source = { keys: () => ["index.md"], getItem: () => markdown, getItemRaw: () => markdown }
    const legacy = comarkContent("default", { cache: { driver: legacyDriver }, source })
    try {
      expect((await legacy.get("/"))?.nodes).toEqual([["hr", {}], ["hr", {}], ["h1", { id: "rule" }, "Rule"]])
    } finally {
      await legacy.dispose()
    }

    const content = defineContent({ source, cache: { driver }, markdown: { preset: false }, logger: false })
    try {
      expect((await content.get("/"))?.nodes).toEqual([["h1", { id: "rule" }, "Rule"]])
    } finally {
      await content.dispose()
    }
  })

  it("reparses documents cached before the properties box became opt-in", async () => {
    const driver = memory()
    const source = { async items() {
      return [
        { key: "post.md", content: "---\nauthor: Ada\n---\n\n# Launch\n" },
        { key: "review.md", content: "---\nauthor: Ada\n---\n\n# Review\n\n::properties\n::\n" },
      ]
    } }
    const legacy = comarkContent("default", { cache: { driver }, source: contentSource(source), markdown: { plugins: comarkUi().plugins } })
    await legacy.refresh()
    const cached = await legacy.cache.get<{ nodes: unknown[] }>("default:post.md")
    expect(cached?.nodes).toContainEqual(expect.arrayContaining(["properties"]))
    await legacy.dispose()

    const content = defineContent({ route: false, cache: { driver }, source })
    const post = (await content.get("/post"))!
    expect(post.data.author).toBe("Ada")
    expect(post.nodes).not.toContainEqual(expect.arrayContaining(["properties"]))
    expect(await renderContentHtml(post)).not.toContain("Ada")
    expect(await renderContentHtml((await content.get("/review"))!)).toContain("Ada")
    await content.dispose()
  })
})

describe("defineContentHandler", () => {
  it("disables HTTP access while retaining server reads", async () => {
    const content = defineContent({ route: false, source: { async items() { return [{ key: "guide", path: "guide.md", content: "# Guide" }] } } })
    expect(await content.get("/guide")).toMatchObject({ path: "/guide" })
    const response = await defineContentHandler(content).fetch(new Request("https://example.test/api/content/guide"))
    expect(response.status).toBe(404)
    expect(await content.get("/guide")).toMatchObject({ path: "/guide" })
  })

  const guide = { async items() { return [{ key: "guide", path: "guide.md", content: "# Guide" }] } }
  const request = () => new Request("https://example.test/api/content/get/guide")

  it("asks authorize for read before it serves a request", async () => {
    const policy = vi.fn<ContentAuthorize>(({ user, action }) => action === "read" && user?.id === "ana")
    const content = defineContent({ source: guide, authorize: policy })
    expect((await defineContentHandler(content).fetch(request())).status).toBe(401)
    expect((await defineContentHandler(content, { user: () => ({ id: "ben" }) }).fetch(request())).status).toBe(403)
    const allowed = await defineContentHandler(content, { user: () => ({ id: "ana" }) }).fetch(request())
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toMatchObject({ path: "/guide" })
    expect(policy).toHaveBeenLastCalledWith({ user: { id: "ana" }, action: "read", tenant: null })
  })

  it("serves everyone without authorize for read when access is public", async () => {
    const policy = vi.fn<ContentAuthorize>(() => false)
    const content = defineContent({ source: guide, authorize: policy, access: "public" })
    expect((await defineContentHandler(content).fetch(request())).status).toBe(200)
    expect(policy).not.toHaveBeenCalled()
    expect(await content.can({ user: { id: "ana" }, action: "read" })).toBe(false)
    expect(policy).toHaveBeenCalledOnce()
  })

  it("requires a decision before it serves a github() Source", () => {
    const handbook = github({ repo: "acme/private" })
    expect(() => defineContent({ sources: { handbook } })).toThrow(/access: "public"/)
    expect(() => defineContent({ sources: { handbook }, route: true })).toThrow(/authorize/)
    expect(defineContent({ sources: { handbook }, access: "public" })).toMatchObject({ access: "public", route: true })
    expect(defineContent({ sources: { handbook }, route: false }).route).toBe(false)
    expect(defineContent({ sources: { handbook }, authorize: ({ user }) => user !== null }).route).toBe(true)
  })

  it("requires an exposure choice for opaque Source inputs, including adapters", () => {
    const handbook = github({ repo: "acme/private" })
    registerSources({ handbook })
    const inputs = [
      useSource(handbook),
      () => useSource(handbook),
      "handbook" as SourceName,
    ]
    for (const input of inputs) {
      for (const source of [input, contentSource(input), contentSource(contentSource(input), { prefix: "docs" })]) {
        for (const config of [{ source }, { sources: { handbook: source } }]) {
          expect(() => defineContent(config)).toThrow(/access: "public"/)
          expect(() => defineContent({ ...config, route: false, seo: { llms: true } })).toThrow(/authorize/)
          expect(() => defineContent({ ...config, route: false, previews: true })).toThrow(/authorize/)
          expect(() => defineContent({ ...config, route: false, seo: { robots: true } })).not.toThrow()
          expect(() => defineContent({ ...config, route: false })).not.toThrow()
          expect(() => defineContent({ ...config, access: "public" })).not.toThrow()
          expect(() => defineContent({ ...config, authorize: () => false })).not.toThrow()
        }
      }
    }
  })

  it("rejects an unknown route or access value", () => {
    expect(() => defineContent({ source: guide, route: "open" as never })).toThrow(/must be true or false/)
    expect(() => defineContent({ source: guide, access: "open" as never })).toThrow(/must be "public"/)
  })

  it("names access: \"public\" for the old route: \"public\"", () => {
    // @ts-expect-error route is a boolean. Public reading moved to access.
    expect(() => defineContent({ source: guide, route: "public" })).toThrow(expect.objectContaining({ code: "CONTENT_ROUTE_INVALID", message: expect.stringContaining('access: "public"') }))
  })

  it("asks read for the whole route, and read-draft for one collection", async () => {
    const policy = vi.fn<ContentAuthorize>(() => true)
    const content = defineContent({ source: guide, authorize: policy })
    expect(await content.can({ action: "read" })).toBe(true)
    expect(policy).toHaveBeenLastCalledWith({ user: null, action: "read", tenant: null })
    await expect(content.can({ action: "read", collection: "posts" } as never)).rejects.toMatchObject({ code: "CONTENT_CAN_INPUT_INVALID" })
    expect(await defineContent({ source: guide, route: false }).can({ action: "read" })).toBe(false)
  })
})
