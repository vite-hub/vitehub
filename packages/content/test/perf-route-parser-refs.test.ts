import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { github } from "@vite-hub/source"
import { openWorkspaceFiles } from "@vite-hub/workspace/internal/files"

import type { ContentPlugin } from "comark-content"
import { collectionProbeOf } from "../src/collection-probe.ts"
import { documents, optional, reference, singleton } from "../src/collections.ts"
import { createContentCollections } from "../src/collections-runtime.ts"
import { contentUsedIn } from "../src/reference.ts"
import { contentSource, defineContent } from "../src/index.ts"
import { createContentCli } from "./support/cli.ts"
import { useGitHubSourceTest } from "./support/github.ts"
import { markdownPage } from "./support/temp.ts"
import { createContent, createHistoryWorkspace } from "./support/workspace.ts"

import type { ContentAuthorize } from "../src/index.ts"

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("cached route index for routed sources and history", { timeout: 30_000 }, () => {
  it("evaluates Source routes and SEO in the current request", async () => {
    let site = "first"
    const content = createContent({
      route: false,
      sources: {
        docs: contentSource({
          keys: () => ["guide.md"],
          getItem: () => markdownPage("Guide"),
          getItemRaw: () => markdownPage("Guide"),
        }, { url: ({ id }) => `/${site}/${id}`, seo: () => ({ title: site }) }),
      },
      seo: { site: "https://example.com", markdown: true },
    })
    expect(await content.page("/first/guide")).toMatchObject({ title: "first" })
    site = "second"
    expect(await content.page("/first/guide")).toBeNull()
    expect(await content.page("/second/guide")).toMatchObject({ title: "second" })
  })

  it("caches routed source lookups and invalidates on refresh, clear, snapshot, and direct mutations", async () => {
    const pages: Record<string, string> = {
      "guide.md": "---\ntitle: Guide\n---\nRead the [docs](/guide).\n",
      "about.md": "---\ntitle: About\n---\nAbout page.\n",
    }
    const source = {
      keys: async () => Object.keys(pages),
      getItem: async (key: string) => pages[key] ?? "",
      getItemRaw: async (key: string) => pages[key],
    }
    const content = createContent({
      route: false,
      sources: {
        docs: contentSource(source, { url: "/:id" }),
      },
      seo: { site: "https://example.com", markdown: true },
    })

    const docs = content.instances.find(instance => instance.name === "docs")!
    await docs.init()
    const listSpy = vi.spyOn(docs, "list")

    expect(await content.hasMarkdown("/guide.md")).toBe(true)
    expect(await content.hasMarkdown("/about.md")).toBe(true)
    expect(await content.hasMarkdown("/missing.md")).toBe(false)
    expect(await content.markdown("/guide.md")).toContain("# Guide")
    expect(await content.page("/about")).toMatchObject({ title: "About", path: "/about" })
    expect(listSpy).toHaveBeenCalledTimes(1)

    const otherCopy = await content.markdown("/guide.md", { site: "https://other.example" })
    expect(otherCopy).toContain("https://other.example/guide")
    const otherPage = await content.page("/guide", { site: "https://other.example" })
    expect(otherPage?.url).toBe("https://other.example/guide")
    expect(listSpy).toHaveBeenCalledTimes(2)
    expect(await content.markdown("/guide.md")).toContain("https://example.com/guide")
    expect(listSpy).toHaveBeenCalledTimes(2)

    delete pages["about.md"]
    pages["fresh.md"] = "---\ntitle: Fresh\n---\nFresh copy.\n"
    await content.cache.refresh("docs")
    expect(await content.hasMarkdown("/about.md")).toBe(false)
    expect(await content.hasMarkdown("/fresh.md")).toBe(true)
    expect(await content.markdown("/fresh.md")).toContain("# Fresh")
    expect(await content.page("/fresh")).toMatchObject({ title: "Fresh" })

    const callsBeforeClear = listSpy.mock.calls.length
    await content.cache.clear("docs")
    expect(await content.hasMarkdown("/fresh.md")).toBe(true)
    expect(listSpy.mock.calls.length).toBeGreaterThan(callsBeforeClear)

    await docs.remove("docs/fresh.md")
    expect(await content.hasMarkdown("/fresh.md")).toBe(false)
    expect(await content.page("/fresh")).toBeNull()

    listSpy.mockClear()
    expect(await content.history("/guide")).toEqual({ entries: [] })
    expect(await content.history("/guide")).toEqual({ entries: [] })
    expect(await content.history("/missing")).toBeNull()
    expect(listSpy).toHaveBeenCalledTimes(1)

    pages["later.md"] = "---\ntitle: Later\n---\nLater page.\n"
    await content.cache.refresh("docs")
    expect(await content.history("/later")).toEqual({ entries: [] })
  })

  it("invalidates collection and routed source page index on publish and respects collection shadowing", async () => {
    const workspace = await createHistoryWorkspace()
    const content = createContent({
      workspace,
      route: false,
      collections: {
        posts: documents({ path: "posts/*.md", url: "/:id", fields: { title: z.string().min(1) } }),
        data: documents({ path: "data/*.json", url: "/:id", fields: { name: z.string().min(1) } }),
      },
      sources: {
        docs: contentSource({
          keys: async () => ["shared.md", "only-source.md"],
          getItem: async (key: string) => key === "shared.md" ? "---\ntitle: Source Shared\n---\nSource body" : "---\ntitle: Only Source\n---\nOnly source body",
          getItemRaw: async () => "",
        }, { url: "/:id" }),
      },
      seo: { site: "https://example.com", markdown: true },
    })

    expect(await content.page("/only-source")).toMatchObject({ title: "Only Source" })
    expect(await content.page("/shared")).toMatchObject({ title: "Source Shared" })

    await content.collection("data").save("shared", { data: { name: "Shadow" } })
    await content.collection("posts").save("hello", { data: { title: "Hello" }, body: "Hello body" })
    await content.publish()

    expect(await content.page("/hello")).toMatchObject({ title: "Hello" })
    expect(await content.page("/shared")).toBeNull()
    expect(await content.page("/only-source")).toMatchObject({ title: "Only Source" })
  })
})

describe("cached route index with github() head moves", { timeout: 30_000 }, () => {
  const { fake } = useGitHubSourceTest({ prefix: "vitehub-route-index-gh-" })

  it("invalidates cached route index when github() head advances", async () => {
    fake.commit("main", { "guide.md": markdownPage("Guide v1") })
    const content = createContent({
      access: "public",
      sources: {
        docs: contentSource(github({ repo: "acme/docs", ref: "main" }), { url: "/:id" }),
      },
      seo: { site: "https://example.com", markdown: true },
    })

    expect(await content.hasMarkdown("/guide.md")).toBe(true)
    expect(await content.hasMarkdown("/next.md")).toBe(false)
    expect(await content.page("/guide")).toMatchObject({ title: "Guide v1" })

    const docs = content.instances.find(instance => instance.name === "docs")!
    const listSpy = vi.spyOn(docs, "list")
    expect(await content.hasMarkdown("/guide.md")).toBe(true)
    expect(await content.markdown("/guide.md")).toContain("# Guide v1")
    expect(listSpy).toHaveBeenCalledTimes(0)

    fake.commit("main", { "guide.md": markdownPage("Guide v2"), "next.md": markdownPage("Next") })
    await content.sources.advance("docs")

    expect(await content.hasMarkdown("/next.md")).toBe(true)
    expect(await content.page("/guide")).toMatchObject({ title: "Guide v2" })
    expect(await content.page("/next")).toMatchObject({ title: "Next" })
  })
})

describe("reused parseMarkdown parser", { timeout: 30_000 }, () => {
  it("isolates plugin state across tenants, drafts and published documents", async () => {
    const plugin: ContentPlugin = {
      name: "first-title",
      setup(instance) {
        let first: string | undefined
        instance.hooks.hook("file:parsed", ({ file }) => {
          if (!file || file.meta.partial) return
          first ??= String(file.data.title)
          file.nodes.push(["p", {}, first])
        })
      },
    }
    const content = createContent({
      workspace: await createHistoryWorkspace(),
      tenants: true,
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
      plugins: [plugin],
    })
    for (const title of ["base", "a", "b"]) {
      const scope = title === "base" ? content.base : content.tenant(title)
      const posts = scope.collection("posts")
      await posts.save("one", { data: { title }, body: "Body" })
      await scope.publish()
      await posts.save("draft", { data: { title: "Private" }, body: "Draft" })
      expect((await posts.get("draft", { ref: "draft" }))?.nodes).toContainEqual(["p", {}, "Private"])
      expect((await posts.get("one"))?.nodes).toContainEqual(["p", {}, title])
    }
  })

  it("keeps draft dependencies out of unchanged published Markdown", async () => {
    let related: (() => Promise<string>) | undefined
    const plugin: ContentPlugin = {
      name: "related-title",
      setup(instance) {
        instance.hooks.hook("file:parsed", async ({ file }) => {
          if (related && file?.meta.key.endsWith("/one.md")) file.nodes.push(["p", {}, await related()])
        })
      },
    }
    const content = createContent({
      workspace: await createHistoryWorkspace(),
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
      plugins: [plugin],
    })
    const posts = content.collection("posts")
    await posts.save("one", { data: { title: "One" }, body: "Body" })
    await posts.save("two", { data: { title: "Public" }, body: "Body" })
    await content.publish()
    await posts.save("two", { data: { title: "Private" }, body: "Body" })
    related = async () => (await posts.get("two"))?.data.title ?? ""
    expect((await posts.get("one", { ref: "draft" }))?.nodes).toContainEqual(["p", {}, "Public"])
    await content.publish()
    expect((await posts.get("one", { ref: "draft" }))?.nodes).toContainEqual(["p", {}, "Private"])
    await posts.save("two", { data: { title: "Another draft" }, body: "Body" })
    for (const ref of ["draft", "published"] as const) {
      related = async () => (await posts.get("two", { ref }))?.data.title ?? ""
      expect((await posts.get("one", { ref }))?.nodes).toContainEqual(["p", {}, ref === "draft" ? "Another draft" : "Private"])
    }
  })

  it("rejects cached and cold Markdown reads after disposal", async () => {
    const content = defineContent({
      workspace: await createHistoryWorkspace(),
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
    })
    const posts = content.collection("posts")
    for (const id of ["warm", "cold"]) await posts.save(id, { data: { title: id }, body: "Body" })
    await content.publish()
    await posts.get("warm")
    await content.dispose()
    for (const id of ["warm", "cold"]) await expect(posts.get(id)).rejects.toMatchObject({ code: "CONTENT_PARSER_DISPOSED" })
  })

  it("reuses direct parser safely across cold documents and strips unsafe tags", async () => {
    const workspace = await createHistoryWorkspace()
    const content = createContent({
      workspace,
      collections: {
        posts: documents({ path: "posts/*.md", fields: { title: z.string().min(1) } }),
      },
    })
    const posts = content.collection("posts")
    await posts.save("a", { data: { title: "A" }, body: "# Alpha\n\n<script>alert(1)</script>\n\nSafe." })
    await posts.save("b", { data: { title: "B" }, body: "# Beta\n\nSecond **doc**." })
    await posts.save("empty", { data: { title: "Empty" }, body: "" })
    await content.publish()

    const [a, b, empty] = await Promise.all([
      posts.get("a"),
      posts.get("b"),
      posts.get("empty"),
    ])
    expect(JSON.stringify(a?.nodes)).toContain("Alpha")
    expect(JSON.stringify(a?.nodes)).not.toContain("script")
    expect(JSON.stringify(b?.nodes)).toContain("Beta")
    expect(empty?.nodes?.filter(node => Array.isArray(node) && node[0] !== "typeset-styles")).toEqual([])
  })

  it.each(["cold", "cached", "concurrent", "cycle"])("lets a parsed hook read another document (%s)", async (mode) => {
    let relatedParses = 0
    let readRelated: (() => Promise<void>) | undefined
    const plugin: ContentPlugin = {
      name: "related-post",
      setup(instance) {
        instance.hooks.hook("file:parsed", async ({ file }) => {
          if (file?.meta.key.endsWith("/two.md")) relatedParses++
          if (file?.meta.key.endsWith("/one.md")) await readRelated?.()
        })
      },
    }
    const content = createContent({
      workspace: await createHistoryWorkspace(),
      collections: {
        posts: documents({ path: "posts/*.md", fields: { title: z.string() } }),
      },
      plugins: [plugin],
    })
    const posts = content.collection("posts")
    await posts.save("one", { data: { title: "One" }, body: "First" })
    await posts.save("two", { data: { title: "Two" }, body: "Second" })
    await content.publish()
    const seen: string[] = []
    relatedParses = 0
    readRelated = async () => {
      if (mode === "cycle") {
        await expect(posts.get("one")).rejects.toMatchObject({ code: "CONTENT_PARSER_CYCLE" })
      }
      const related = await posts.get("two")
      if (related) seen.push(related.data.title)
    }
    if (mode === "cached") {
      await posts.get("two")
      relatedParses = 0
    }
    await Promise.all([posts.get("one"), mode === "concurrent" && posts.get("two")])
    expect(seen).toContain("Two")
    expect(relatedParses).toBe(mode === "cached" ? 0 : 1)
  })

  it("isolates plugin instances for concurrent and rejected parses", async () => {
    const workspace = await createHistoryWorkspace()
    let setupCalls = 0
    const seenKeys: string[] = []
    const plugin: ContentPlugin = {
      name: "test-parser-plugin",
      setup(instance) {
        setupCalls++
        instance.hooks.hook("file:parsed", (ctx) => {
          if (!ctx.file || ctx.file.meta.partial) return
          seenKeys.push(ctx.file.meta.key)
          if (ctx.file.meta.key.endsWith("rejected.md")) {
            ctx.file = null
            return
          }
          ctx.file.nodes.push(["p", {}, `parsed:${ctx.file.meta.key}`])
        })
      },
    }
    const content = defineContent({
      workspace,
      logger: false,
      collections: {
        posts: documents({ path: "posts/*.md", fields: { title: z.string().min(1) } }),
      },
      plugins: [plugin],
    })
    try {
      const posts = content.collection("posts")
      await posts.save("one", { data: { title: "One" }, body: "Body one" })
      await posts.save("two", { data: { title: "Two" }, body: "Body two" })
      await posts.save("rejected", { data: { title: "Rejected" }, body: "Body rejected" })
      await posts.save("three", { data: { title: "Three" }, body: "Body three" })
      await content.publish()

      const setupsBefore = setupCalls
      const [one, two] = await Promise.all([posts.get("one"), posts.get("two")])
      expect(one?.nodes).toContainEqual(["p", {}, "parsed:posts/posts/one.md"])
      expect(two?.nodes).toContainEqual(["p", {}, "parsed:posts/posts/two.md"])
      expect(setupCalls - setupsBefore).toBe(2)

      const rejected = await posts.get("rejected")
      expect(rejected?.nodes).toEqual([])
      const three = await posts.get("three")
      expect(three?.nodes).toContainEqual(["p", {}, "parsed:posts/posts/three.md"])
      expect(seenKeys).toContain("posts/posts/one.md")
      expect(seenKeys).toContain("posts/posts/two.md")
      expect(seenKeys).toContain("posts/posts/three.md")
    }
    finally {
      await content.dispose()
    }
  })
})

describe("single-document reference parity without full collection scans", { timeout: 30_000 }, () => {
  async function setupRefs(options: { authorize?: ContentAuthorize, draftFiles?: Record<string, string>, localized?: boolean } = {}) {
    const workspace = await createHistoryWorkspace({ sessions: true })
    if (options.draftFiles) {
      await openWorkspaceFiles(workspace as never, { mode: "write" }).history.commit({
        ref: "draft",
        ifHead: null,
        changes: { put: options.draftFiles },
      })
    }
    const content = createContent({
      workspace,
      ...options.authorize ? { authorize: options.authorize } : {},
      collections: {
        settings: singleton({ path: "settings.json", fields: { site: z.string().min(1) } }),
        authors: documents({ path: "authors/*.json", fields: { name: z.string().min(1) } }),
        posts: options.localized
          ? documents({
              path: "posts/{locale}/*.md",
              locales: ["en", "es", "fr"],
              fields: {
                title: z.string().min(1),
                author: reference("authors"),
                related: optional(reference("posts", { many: true })),
                config: optional(reference("settings")),
              },
            })
          : documents({
              path: "posts/*.md",
              fields: {
                title: z.string().min(1),
                author: reference("authors"),
                related: optional(reference("posts", { many: true })),
                config: optional(reference("settings")),
              },
            }),
      },
    })
    return { content, authors: content.collection("authors"), posts: content.collection("posts"), settings: content.collection("settings") }
  }

  function cli(content: unknown, surface: "cli" | "http" = "cli") {
    vi.stubEnv("NODE_ENV", "development")
    return createContentCli(content, { surface }).run
  }

  it("keeps the configured order of incoming references", async () => {
    const content = createContent({
      workspace: await createHistoryWorkspace(),
      collections: {
        posts: documents({
          path: "posts/*.md",
          fields: { title: z.string(), related: optional(reference("posts")) },
          sort: { field: "title", direction: "desc" },
        }),
      },
    })
    const posts = content.collection("posts")
    await posts.save("one", { data: { title: "Alpha", related: "target" } })
    await posts.save("two", { data: { title: "Beta", related: "target" } })
    expect((await content.usedIn("posts", "target", { ref: "draft" })).map(entry => entry.id)).toEqual(["two", "one"])
  })

  it("sorts incoming references with the posted preview title", async () => {
    const runtime = createContentCollections({
      workspace: await createHistoryWorkspace(),
      defaultRef: () => "draft",
      previewFrame: () => ({ collection: "posts", id: "two", document: { data: { title: "Zulu", related: "target" } } }),
      collections: {
        posts: documents({
          path: "posts/*.md",
          fields: { title: z.string(), related: optional(reference("posts")) },
          sort: { field: "title", direction: "desc" },
        }),
      },
    })
    try {
      const posts = runtime.collection("posts")
      await posts.save("one", { data: { title: "Beta", related: "target" } })
      await posts.save("two", { data: { title: "Alpha", related: "target" } })
      expect((await contentUsedIn([posts], "posts", "target")).map(entry => entry.id)).toEqual(["two", "one"])
    }
    finally {
      runtime.dispose()
    }
  })

  it("probes every target when one post references more than 20 IDs", async () => {
    const { content, posts } = await setupRefs({})
    const related = Array.from({ length: 21 }, (_, index) => `post-${index}`)
    await posts.save("one", { data: { title: "One", author: "ada", config: "settings", related } })
    const exists = vi.spyOn(collectionProbeOf(posts)!, "exists")
    await content.references("posts", "one", { ref: "draft" })
    expect(exists).toHaveBeenCalledTimes(related.length)
  })

  it("avoids list() calls on single-doc references, status, and show, and handles invalid/malformed/singleton targets", async () => {
    const { authors, content, posts, settings } = await setupRefs({
      draftFiles: { "authors/malformed.json": "{not valid json" },
    })
    await settings.save({ data: { site: "Acme" } })
    await authors.save("ada", { data: { name: "Ada" } })
    await posts.save("p1", {
      data: {
        title: "P1",
        author: "ada",
        related: ["../escape", "nested/outside", "missing-post"],
        config: "settings",
      },
    })
    await posts.save("p2", {
      data: {
        title: "P2",
        author: "malformed",
        config: "wrong-singleton",
      },
    })

    const listSpies = content.collections().map(col => vi.spyOn(col, "list"))

    expect(await content.references("posts", "p1", { ref: "draft" })).toEqual([
      { field: "author", collection: "authors", id: "ada", missing: false },
      { field: "related", collection: "posts", id: "../escape", missing: true },
      { field: "related", collection: "posts", id: "nested/outside", missing: true },
      { field: "related", collection: "posts", id: "missing-post", missing: true },
      { field: "config", collection: "settings", id: "settings", missing: false },
    ])
    expect(await content.references("posts", "p2", { ref: "draft" })).toEqual([
      { field: "author", collection: "authors", id: "malformed", missing: true },
      { field: "config", collection: "settings", id: "wrong-singleton", missing: true },
    ])

    const run = cli(content)
    expect(JSON.parse((await run("get", "authors", "ada", "--json")).stdout).usedIn).toEqual([{ collection: "posts", id: "p1", field: "author" }])
    const statusP1 = JSON.parse((await run("status", "posts", "p1", "--json")).stdout)
    expect(statusP1.warnings).toEqual([
      { collection: "posts", id: "p1", field: "related", target: { collection: "posts", id: "../escape" } },
      { collection: "posts", id: "p1", field: "related", target: { collection: "posts", id: "nested/outside" } },
      { collection: "posts", id: "p1", field: "related", target: { collection: "posts", id: "missing-post" } },
    ])
    const statusP2 = JSON.parse((await run("status", "posts", "p2", "--json")).stdout)
    expect(statusP2.warnings).toEqual([
      { collection: "posts", id: "p2", field: "author", target: { collection: "authors", id: "malformed" } },
      { collection: "posts", id: "p2", field: "config", target: { collection: "settings", id: "wrong-singleton" } },
    ])

    for (const spy of listSpies) expect(spy).toHaveBeenCalledTimes(0)

    const allMissing = await content.missingReferences({ ref: "draft" })
    expect(allMissing.filter(w => w.id === "p1")).toEqual(statusP1.warnings)
    expect(allMissing.filter(w => w.id === "p2")).toEqual(statusP2.warnings)
  })

  it("matches full status warnings for localized documents and unauthorized targets", async () => {
    const { authors, content, posts } = await setupRefs({
      localized: true,
      authorize: ({ collection, id }) => !(collection === "authors" && id === "secret"),
    })
    await authors.save("ada", { data: { name: "Ada" } })
    await authors.save("secret", { data: { name: "Secret" } })
    await posts.save("only-es", { data: { title: "Solo", author: "ada" } }, { locale: "es" })
    await posts.save("multi", { data: { title: "Multi EN", author: "ada", related: ["only-es", "gone"] } })
    await posts.save("multi", { data: { title: "Multi ES", author: "secret", related: ["ghost-es"] } }, { locale: "es" })

    const run = cli(content, "http")
    const singleStatus = JSON.parse((await run("status", "posts", "multi", "--json")).stdout)
    const fullStatus = JSON.parse((await run("status", "posts", "--json")).stdout)
    expect(singleStatus.warnings).toEqual([
      { collection: "posts", id: "multi", locale: "en", field: "related", target: { collection: "posts", id: "gone" } },
      { collection: "posts", id: "multi", locale: "es", field: "related", target: { collection: "posts", id: "ghost-es" } },
    ])
    expect(singleStatus.warnings).toEqual(fullStatus.warnings.filter((w: { id: string }) => w.id === "multi"))

    await authors.remove("secret")
    const afterRemove = JSON.parse((await run("status", "posts", "multi", "--json")).stdout)
    expect(afterRemove.warnings).toEqual(singleStatus.warnings)
  })
})
