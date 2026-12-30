import { parseMarkdown } from "comark/parse"
import { files, github } from "@vite-hub/source"
import { describe, expect, it } from "vitest"
import { z } from "zod"

import { draftBases } from "../src/collections-helpers.ts"
import { documents, singleton } from "../src/collections.ts"
import { sourceFileIndex } from "../src/content-source.ts"
import { contentSource } from "../src/index.ts"
import { markdownCopyCode, renderMarkdownCopy } from "../src/sitemap.ts"
import { useGitHubSourceTest } from "./support/github.ts"
import { markdownPage } from "./support/temp.ts"
import { createContent, createHistoryWorkspace } from "./support/workspace.ts"

async function referenceRenderMarkdownCopy(page: { title?: string, description?: string, body: string }, site: string | undefined): Promise<string> {
  const body = page.body.trim()
  const head = [
    page.title && !/^#\s/.test(body) ? `# ${page.title}` : undefined,
    page.description ? `> ${page.description.replace(/\s*\n\s*/g, " ")}` : undefined,
  ].filter(Boolean)
  let rewritten = body
  if (site && (body.includes("](/") || body.includes("]:"))) {
    const codeLines = new Set<number>()
    await parseMarkdown(body, {
      autoClose: false,
      registerDefaultPlugins: false,
      plugins: [markdownCopyCode(codeLines)],
    })
    rewritten = body.split("\n").map((line, index) => {
      if (codeLines.has(index)) return line
      return line
        .replace(/\]\(\/(?!\/)/g, `](${site}/`)
        .replace(/^( {0,3}\[(?:\\.|[^\]\\])+\]:[ \t]*<?)\/(?!\/)/, `$1${site}/`)
    }).join("\n")
  }
  return `${[...head, rewritten].filter(Boolean).join("\n\n")}\n`
}

describe("contentMarkdownCopy() routing fast-path", { timeout: 30_000 }, () => {
  it("skips documents collections and non-matching static singletons on 404 and Source hits, while preserving singleton and collision lookups", async () => {
    const workspace = await createHistoryWorkspace()
    const content = createContent({
      workspace,
      sources: {
        docs: contentSource(files({ "intro.md": "---\ntitle: Intro\n---\nSource intro [link](/docs/intro).\n" }), { url: "/docs/:id" }),
      },
      collections: {
        jsonPages: documents({ path: "json/*.json", fields: { title: z.string() }, url: "/shared/:id" }),
        home: singleton({ path: "home.md", fields: { title: z.string() }, url: "/" }),
        about: singleton({ path: "about.md", fields: { title: z.string() }, url: "/about" }),
        unpublished: singleton({ path: "unpublished.md", fields: { title: z.string() }, url: "/unpublished" }),
        dynamicSingle: singleton({ path: "dynamic.md", fields: { title: z.string(), slug: z.string() }, url: ({ data }) => `/${data.slug}` }),
        posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url: "/blog/:id" }),
        sharedMd: documents({ path: "shared/*.md", fields: { title: z.string() }, url: "/shared/:id" }),
      },
      seo: { site: "https://example.com", markdown: true },
    })

    await content.collection("jsonPages").save("overlap", { data: { title: "JSON Overlap" } })
    await content.collection("sharedMd").save("overlap", { data: { title: "MD Overlap" }, body: "Markdown wins on .md" })
    await content.collection("home").save({ data: { title: "Home" }, body: "Home body." })
    await content.collection("about").save({ data: { title: "About" }, body: "About [home](/)." })
    await content.collection("dynamicSingle").save({ data: { title: "Dynamic", slug: "custom-single" }, body: "Dynamic singleton body." })
    await content.collection("posts").save("hello", { data: { title: "Hello" }, body: "Post body." })
    await content.publish()

    expect(await content.markdown("/blog/hello.md")).toContain("Post body.")

    const listCounts = new Map<string, number>()
    for (const col of content.collections()) {
      const orig = col.list.bind(col)
      listCounts.set(col.name, 0)
      ;(col as { list: typeof col.list }).list = (async (...args: Parameters<typeof col.list>) => {
        listCounts.set(col.name, (listCounts.get(col.name) ?? 0) + 1)
        return await orig(...args)
      }) as typeof col.list
    }

    expect(await content.markdown("/does-not-exist.md")).toBeNull()
    expect(await content.hasMarkdown("/does-not-exist.md")).toBe(false)
    expect(listCounts.get("posts")).toBe(0)
    expect(listCounts.get("sharedMd")).toBe(0)
    expect(listCounts.get("home")).toBe(0)
    expect(listCounts.get("about")).toBe(0)
    expect(listCounts.get("unpublished")).toBe(0)
    expect(listCounts.get("dynamicSingle")).toBe(2)

    listCounts.forEach((_, key) => listCounts.set(key, 0))
    const sourceCopy = await content.markdown("/docs/intro.md")
    expect(sourceCopy).toContain("Source intro [link](https://example.com/docs/intro).")
    expect(await content.hasMarkdown("/docs/intro.md")).toBe(true)
    expect(listCounts.get("posts")).toBe(0)
    expect(listCounts.get("sharedMd")).toBe(0)
    expect(listCounts.get("home")).toBe(0)
    expect(listCounts.get("about")).toBe(0)

    listCounts.forEach((_, key) => listCounts.set(key, 0))
    expect(await content.markdown("/about.md")).toBe("# About\n\nAbout [home](https://example.com/).\n")
    expect(await content.hasMarkdown("/about.md")).toBe(true)
    expect(listCounts.get("home")).toBe(0)
    expect(listCounts.get("about")).toBe(2)
    expect(await content.markdown("/unpublished.md")).toBeNull()
    expect(await content.hasMarkdown("/unpublished.md")).toBe(false)

    expect(await content.markdown("/custom-single.md")).toBe("# Dynamic\n\nDynamic singleton body.\n")
    expect(await content.hasMarkdown("/custom-single.md")).toBe(true)

    expect(await content.markdown("/shared/overlap.md")).toBe("# MD Overlap\n\nMarkdown wins on .md\n")
    expect(await content.hasMarkdown("/shared/overlap.md")).toBe(true)
  })
})

describe("renderMarkdownCopy() fast-path and pooled parser", () => {
  const site = "https://example.com"
  const cases: Array<{ name: string, page: { title?: string, description?: string, body: string } }> = [
    {
      name: "plain prose with relative, root, protocol-relative, external, and reference links",
      page: {
        title: "Plain",
        description: "Desc",
        body: "See [a](/a), [root](/), [proto](//cdn.test/x), [ext](https://other.test/y), and [r][r1].\n\n[r1]: /ref\n[r2]: </angle-ref>\n[r3]: //proto-ref",
      },
    },
    {
      name: "inline backticks without code blocks",
      page: { title: "Inline", body: "Use `[x](/x)` and [real](/real)." },
    },
    {
      name: "backtick and tilde fences",
      page: {
        title: "Fences",
        body: "Before [a](/a).\n\n```md\n[in-fence](/stay)\n[r]: /stay-ref\n```\n\n~~~ts\n[in-tilde](/stay2)\n~~~\n\nAfter [b](/b).\n\n[r]: /go",
      },
    },
    {
      name: "4-space, tab, and space+tab indented code blocks",
      page: {
        title: "Indented",
        body: "Before [a](/a).\n\n    [four](/stay1)\n\n\t[tab](/stay2)\n\n \t[spacetab](/stay3)\n\nAfter [b](/b).",
      },
    },
    {
      name: "fenced and indented code blocks inside blockquotes and lists",
      page: {
        title: "Nested",
        body: [
          "> [bq-link](/go1)",
          "> ```md",
          "> [bq-fence](/stay1)",
          "> ```",
          ">     [bq-indent](/stay2)",
          "",
          "- ```md",
          "  [list-fence](/stay3)",
          "  ```",
          "",
          "1. ```md",
          "   [ordered-fence](/stay4)",
          "   ```",
          "",
          "[outside](/go2)",
        ].join("\n"),
      },
    },
    {
      name: "multiline bracket text does not falsely match reference link regex",
      page: {
        title: "Multiline",
        body: "[not a\nref]: /should-stay\n\n[real]: /should-rewrite",
      },
    },
    {
      name: "Unicode separators do not start reference definitions",
      page: { title: "Separators", body: "text\u2028[one]: /keep\u2029[two]: /keep\n[real]: /rewrite" },
    },
    {
      name: "CRLF line endings with links and reference definitions",
      page: {
        title: "CRLF",
        body: "First [a](/a)\r\n\r\n[ref]: /ref\r\n[other]: /other",
      },
    },
  ]

  it("matches parseMarkdown + markdownCopyCode byte-for-byte across all CommonMark constructs", async () => {
    for (const { name, page } of cases) {
      const actual = await renderMarkdownCopy(page, site)
      const expected = await referenceRenderMarkdownCopy(page, site)
      expect(actual, name).toBe(expected)
    }
  })

  it("is concurrency-safe across bursts exceeding the parser pool size", async () => {
    const batch = Array.from({ length: 24 }, (_, index) => cases[index % cases.length]!.page)
    const [actual, expected] = await Promise.all([
      Promise.all(batch.map(page => renderMarkdownCopy(page, site))),
      Promise.all(batch.map(page => referenceRenderMarkdownCopy(page, site))),
    ])
    expect(actual).toEqual(expected)
  })
})

describe("collection.status(id) single-document fast-path", { timeout: 30_000 }, () => {
  it("recovers draft bases when an unrelated digest is malformed", () => {
    const revision = { id: "draft", ref: "draft", parentId: "parent", createdAt: new Date(), metadata: { content: { bases: { other: 42 } } } }
    expect(draftBases(revision, "posts/one.md")).toBeUndefined()
    expect(draftBases(revision)).toBeUndefined()
  })

  it("skips unrelated publish receipts on a fork-backed draft", async () => {
    let calls = 0
    const workspace = await createHistoryWorkspace({
      wrap({ history }) {
        history.forksFrom = async ref => ref === "draft" ? "published" : undefined
        const list = history.list.bind(history)
        history.list = async (...args) => {
          calls++
          return await list(...args)
        }
      },
    })
    const content = createContent({ workspace, collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) } })
    const posts = content.collection("posts")
    await posts.save("one", { data: { title: "One" }, body: "Before" })
    await posts.save("two", { data: { title: "Two" }, body: "Same" })
    await content.publish()
    await posts.save("one", { data: { title: "One" }, body: "After" })
    await posts.save("three", { data: { title: "Three" }, body: "New" })
    await content.publish({ collection: "posts", ids: ["three"] })
    const all = await posts.status()
    calls = 0
    for (const id of ["one", "two", "three", "missing"]) {
      expect(await posts.status(id)).toEqual(all.find(entry => entry.id === id) ?? null)
    }
    expect(calls).toBe(0)
  })

  it("avoids retained.list() for documents on both refs or neither, and matches collection.status() across all states, renames, issues, and locales", async () => {
    let retainedListCalls = 0
    const workspace = await createHistoryWorkspace({
      wrap(store) {
        const origHistory = store.history
        if (origHistory) {
          const origList = origHistory.list.bind(origHistory)
          origHistory.list = async (...args) => {
            retainedListCalls++
            return await origList(...args)
          }
        }
      },
    })
    const content = createContent({
      workspace,
      collections: {
        posts: documents({ path: "posts/*.md", fields: { title: z.string().min(3) }, url: "/blog/:id" }),
        docs: documents({ path: "docs/{locale}/*.md", locales: ["en", "es"], fields: { title: z.string() }, url: "/docs/:id" }),
      },
    })
    const posts = content.collection("posts")
    const docs = content.collection("docs")

    await posts.save("published-doc", { data: { title: "Published" }, body: "Same" })
    await posts.save("changed-doc", { data: { title: "Changed" }, body: "Before" })
    await posts.save("deleted-doc", { data: { title: "Deleted" }, body: "Gone" })
    await posts.save("chain-a", { data: { title: "Chain A" }, body: "A" })
    await posts.save("chain-b", { data: { title: "Chain B" }, body: "B" })
    await posts.save("rename-old", { data: { title: "Rename Old" }, body: "Old" })
    await docs.save("guide", { data: { title: "Guide" }, body: "EN" })
    await docs.save("guide", { data: { title: "Guía" }, body: "ES" }, { locale: "es" })
    await content.publish()

    await posts.save("changed-doc", { data: { title: "Changed v2" }, body: "After" })
    await posts.save("invalid-draft", { data: { title: "No" }, body: "Short title triggers issue" })
    await posts.save("draft-only", { data: { title: "Draft Only" }, body: "New" })
    await posts.remove("deleted-doc")
    await posts.rename("rename-old", "rename-new")
    await posts.remove("chain-b")
    await posts.rename("chain-a", "chain-b")
    await posts.rename("chain-b", "chain-c")
    await docs.save("guide", { data: { title: "Guide v2" }, body: "EN v2" })

    const allPostStatuses = new Map((await posts.status()).map(entry => [entry.id, entry]))
    const testIds = ["published-doc", "changed-doc", "invalid-draft", "draft-only", "deleted-doc", "rename-old", "rename-new", "chain-a", "chain-b", "chain-c", "missing-doc"]

    retainedListCalls = 0
    for (const id of ["published-doc", "changed-doc", "missing-doc"]) {
      expect(await posts.status(id)).toEqual(allPostStatuses.get(id) ?? null)
    }
    expect(retainedListCalls).toBe(0)

    for (const id of testIds) {
      expect(await posts.status(id), id).toEqual(allPostStatuses.get(id) ?? null)
    }
    expect((await posts.status("rename-new"))?.renamedFrom).toBe("rename-old")
    expect((await posts.status("rename-old"))?.renamedTo).toBe("rename-new")
    expect((await posts.status("chain-c"))?.renamedFrom).toBe("chain-b")
    expect((await posts.status("chain-b"))?.renamedTo).toBe("chain-c")
    expect((await posts.status("chain-a"))?.renamedTo).toBeUndefined()
    expect((await posts.status("invalid-draft"))?.issues).toBe(1)

    retainedListCalls = 0
    const allEnDocs = new Map((await docs.status()).map(entry => [entry.id, entry]))
    const allEsDocs = new Map((await docs.status({ locale: "es" })).map(entry => [entry.id, entry]))
    retainedListCalls = 0
    expect(await docs.status("guide")).toEqual(allEnDocs.get("guide"))
    expect(await docs.status("guide", { locale: "es" })).toEqual(allEsDocs.get("guide"))
    expect(retainedListCalls).toBe(0)
  })

  it("matches collection.status() for tenant override collections including hidden base documents", async () => {
    const workspace = await createHistoryWorkspace()
    const content = createContent({
      workspace,
      tenants: true,
      collections: {
        posts: documents({ path: "posts/*.md", tenants: "override", fields: { title: z.string() }, url: "/blog/:id" }),
      },
    })
    await content.base.collection("posts").save("base-keep", { data: { title: "Keep" }, body: "Base" })
    await content.base.collection("posts").save("base-hide", { data: { title: "Hide" }, body: "Base" })
    await content.base.collection("posts").save("base-override", { data: { title: "Override" }, body: "Base" })
    await content.base.publish()

    const tenant = content.tenant("acme")
    const tenantPosts = tenant.collection("posts")
    await tenantPosts.save("own-doc", { data: { title: "Own" }, body: "Tenant" })
    await tenantPosts.save("base-override", { data: { title: "Overridden" }, body: "Tenant" })
    await tenantPosts.remove("base-hide")
    await tenant.publish()
    await tenantPosts.save("base-override", { data: { title: "Overridden v2" }, body: "Tenant v2" })

    const allStatuses = new Map((await tenantPosts.status()).map(entry => [entry.id, entry]))
    for (const id of ["base-keep", "base-hide", "base-override", "own-doc", "nonexistent"]) {
      expect(await tenantPosts.status(id), id).toEqual(allStatuses.get(id) ?? null)
      expect(await tenantPosts.status(id, { ref: "published" }), `${id} published`).toEqual(
        (await tenantPosts.status({ ref: "published" })).find(entry => entry.id === id) ?? null,
      )
    }
    expect(await tenantPosts.status("base-hide")).toMatchObject({ hidden: true, origin: "base" })
  })
})

describe("sourceFileIndex() first-match precedence and caching", () => {
  it("matches Array.prototype.find(f => f.key === k || f.path === k) exactly and reuses the cached Map per array", () => {
    const first = { key: "a", path: "b", content: "first" }
    const second = { key: "b", path: "c", content: "second" }
    const noPath = { key: "only-key", content: "third" }
    const duplicateKey = { key: "a", path: "d", content: "fourth" }
    const emptyPath = { key: "empty", path: "", content: "fifth" }
    const items: Array<{ key: string, path?: string, content: string }> = [first, second, noPath, duplicateKey, emptyPath]

    const index = sourceFileIndex(items)
    expect(sourceFileIndex(items)).toBe(index)
    expect(sourceFileIndex([...items])).not.toBe(index)

    for (const probe of ["a", "b", "c", "d", "only-key", "empty", "", "missing"]) {
      const expected = items.find(file => file.key === probe || file.path === probe)
      expect(index.get(probe), probe).toBe(expected)
    }
  })
})

describe("sourceText() WeakMap index on github() Sources", { timeout: 30_000 }, () => {
  const { fake } = useGitHubSourceTest({ prefix: "vitehub-content-source-text-idx-" })

  it("reads every file accurately across llms-full.txt and .md copies and refreshes on head advance", async () => {
    const firstFiles: Record<string, string> = {}
    for (let i = 0; i < 60; i++) {
      firstFiles[`page-${String(i).padStart(2, "0")}.md`] = markdownPage(`Page ${i}`, `Body ${i} with [link](/docs/page-${String(i).padStart(2, "0")}).`)
    }
    fake.commit("main", firstFiles)

    const content = createContent({
      access: "public",
      sources: {
        docs: contentSource(github({ repo: "acme/docs", ref: "main" }), { url: "/docs/:id" }),
      },
      seo: { site: "https://example.com", llms: { title: "Docs" } },
    })

    const full = await content.llms({ file: "llms-full.txt" })
    for (let i = 0; i < 60; i++) {
      const slug = `page-${String(i).padStart(2, "0")}`
      expect(full).toContain(`Body ${i} with [link](https://example.com/docs/${slug}).`)
      expect(await content.markdown(`/docs/${slug}.md`)).toContain(`Body ${i} with [link](https://example.com/docs/${slug}).`)
    }

    fake.commit("main", {
      ...firstFiles,
      "page-00.md": markdownPage("Page 0 Updated", "Updated body 0."),
      "page-60.md": markdownPage("Page 60", "Brand new page 60."),
    })
    await content.sources.advance("docs")

    expect(await content.markdown("/docs/page-00.md")).toContain("Updated body 0.")
    expect(await content.markdown("/docs/page-60.md")).toContain("Brand new page 60.")
    expect(await content.llms({ file: "llms-full.txt" })).toContain("Updated body 0.")
  })
})
