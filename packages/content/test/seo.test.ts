import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { H3 } from "h3"
import { afterEach, describe, expect, expectTypeOf, it } from "vitest"
import { z } from "zod"

import { setServedBlobRoute } from "@vite-hub/blob/served"
import { createBlobDatabaseWorkspaceStore } from "@vite-hub/workspace/blob-database"
import { registerWorkspace } from "@vite-hub/workspace/test"

import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"
import { image } from "../../blob/src/reference.ts"
import { contentHead as clientContentHead } from "../src/client.ts"
import { createContentConsoleActions } from "../src/runtime/console.ts"
import { documents, singleton } from "../src/collections.ts"
import { contentHead, contentSource, defineContent, defineContentMarkdownHandler, defineContentRobotsHandler, defineContentSitemapHandler, renderContentSitemap, seo } from "../src/index.ts"

import type { ContentSeo, DefineContentSeoOptions } from "../src/index.ts"

const migration = await readFile(new URL("../../workspace/test/fixtures/history.sql", import.meta.url), "utf8")
const cleanup: Array<() => Promise<void> | void> = []
let workspaces = 0

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function historyWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-content-seo-"))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const client = createClient({ url: `file:${join(root, "history.sqlite")}` })
  cleanup.push(() => client.close())
  const database = drizzle({ client: client })
  for (const statement of migration.split(";").filter(statement => statement.trim())) await database.run(sql.raw(statement))
  const blob = createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") }))
  const name = `seo-${++workspaces}`
  registerWorkspace(name, { store: createBlobDatabaseWorkspaceStore({ blob, database, workspace: name }) })
  return name
}

async function validate(schema: { "~standard": { validate: (value: unknown) => unknown } }, value: unknown): Promise<any> {
  return await schema["~standard"].validate(value)
}

describe("seo()", () => {
  it("validates per-document SEO and keeps the whole field optional", async () => {
    const field = seo()
    expect(await validate(field, undefined)).toEqual({ value: undefined })
    expect(await validate(field, { title: "Hello", description: "", image: "/og/hello.png", canonical: "https://example.com/hello", noindex: false })).toEqual({
      value: { title: "Hello", image: "/og/hello.png", canonical: "https://example.com/hello" },
    })
    expect(await validate(field, { title: 1, image: "og.png", canonical: "//evil.test", noindex: "yes", keywords: [] })).toEqual({
      issues: [
        expect.objectContaining({ path: ["keywords"] }),
        expect.objectContaining({ path: ["title"] }),
        expect.objectContaining({ path: ["canonical"] }),
        expect.objectContaining({ path: ["noindex"] }),
        expect.objectContaining({ path: ["image"], message: expect.stringContaining("absolute URL") }),
      ],
    })
    expect(await validate(field, { title: "x".repeat(200) })).toEqual({ value: { title: "x".repeat(200) } })
  })

  it("reports invalid SEO fields and falls back to the document without coercing objects", async () => {
    const value = { toString: "publisher" }
    const fields = { title: value, canonical: value, image: value }
    expect(await validate(seo(), fields)).toMatchObject({
      issues: [{ path: ["title"] }, { path: ["canonical"] }, { path: ["image"] }],
    })
    const post = { url: "/post", data: { title: "Post", seo: fields } }
    const options = { defaults: { image: "/fallback.png" } }
    expect(contentHead(post, options)).toEqual(contentHead({ url: "/post", data: { title: "Post" } }, options))
  })

  it("holds a Blob image() and reports its issues under image", async () => {
    const field = seo({ image: image() })
    const cover = { pathname: "og/hello.png", contentType: "image/png", size: 1024 }
    expect(await validate(field, { image: cover })).toEqual({ value: { image: cover } })
    expect(await validate(field, { image: { pathname: "doc.pdf", contentType: "application/pdf" } })).toMatchObject({
      issues: [{ path: ["image", "contentType"] }],
    })
    expectTypeOf<NonNullable<typeof field["~standard"]["types"]>["output"]>().toEqualTypeOf<ContentSeo<{ pathname: string, contentType?: string, size?: number }> | undefined>()
  })

  it("projects a JSON Schema with length hints and the nested image", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({
      workspace,
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string(), seo: seo({ image: image({ store: "media" }) }) } }) },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const posts = content.collection("posts")
    expect(posts.seo).toBe("seo")
    expect(posts.schema).toMatchObject({
      required: ["title"],
      properties: {
        seo: {
          type: "object",
          additionalProperties: false,
          "x-vitehub-seo": { title: { recommended: 60 }, description: { min: 50, recommended: 160 } },
          properties: {
            title: { type: "string" },
            image: { type: "object", "x-vitehub-blob": { kind: "image", store: "media" } },
            noindex: { type: "boolean" },
          },
        },
      },
    })
    const saved = await posts.save("hello", { data: { title: "Hello", seo: { title: "Hello, SEO", image: { pathname: "og/hello.png", contentType: "image/png" } } } })
    expect(saved.data.seo).toEqual({ title: "Hello, SEO", image: { pathname: "og/hello.png", contentType: "image/png" } })
    expect((await posts.raw("hello", { ref: "draft" }))?.text).toBe("---\ntitle: Hello\nseo:\n  title: Hello, SEO\n  image:\n    pathname: og/hello.png\n    contentType: image/png\n---\n")
    expectTypeOf(saved.data.seo).toEqualTypeOf<ContentSeo<{ pathname: string, contentType?: string, size?: number }> | undefined>()
    await expect(posts.save("bad", { data: { title: "Bad", seo: { image: { pathname: "/abs.png", contentType: "image/png" } } } })).resolves.toMatchObject({
      issues: [{ field: "seo", path: ["image", "pathname"] }],
    })
  })
})

describe("document urls", () => {
  it("maps documents to public URLs with a pattern or a function", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({
      workspace,
      collections: {
        posts: documents({ path: "posts/**/*.md", fields: { title: z.string(), category: z.string().optional() }, url: "/blog/:category/:id" }),
        pages: documents({ path: "pages/*.md", fields: { title: z.string() }, url: ({ id }) => id === "index" ? "/" : `/${id}` }),
        home: singleton({ path: "home.md", fields: { title: z.string() }, url: "/" }),
        notes: documents({ path: "notes/*.md", fields: { title: z.string() } }),
      },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    expect(await content.collection("posts").save("2026/hello world", { data: { title: "Hi", category: "news" } })).toMatchObject({ url: "/blog/news/2026/hello%20world" })
    expect(await content.collection("posts").save("draft", { data: { title: "No category" } })).toMatchObject({ url: null })
    expect(await content.collection("pages").save("index", { data: { title: "Home" } })).toMatchObject({ url: "/" })
    expect(await content.collection("home").save({ data: { title: "Home" } })).toMatchObject({ url: "/" })
    expect(await content.collection("notes").save("a", { data: { title: "A" } })).not.toHaveProperty("url")
    expect((await content.collection("posts").list({ ref: "draft" })).items.map(item => item.url)).toEqual(["/blog/news/2026/hello%20world", null])
    expect(content.collections().map(collection => [collection.name, collection.routable])).toEqual([["posts", true], ["pages", true], ["home", true], ["notes", false]])
    const actions = createContentConsoleActions({ default: { ...content, can: async () => true } })
    expect(await actions.get({ collection: "home", id: "home" }, { user: null })).toMatchObject({ url: "/" })
    expect(await actions.get({ collection: "notes", id: "a" }, { user: null })).not.toHaveProperty("url")
  })

  it("rejects patterns that name unknown fields", () => {
    expect(() => documents({ path: "posts/*.md", fields: {}, url: "/blog/:slug" })).toThrow(/:slug, which is neither :id nor a field/)
    expect(() => documents({ path: "posts/*.md", fields: {}, url: "blog/:id" })).toThrow(/starts with \//)
  })
})

describe("contentHead()", () => {
  const site = { url: "https://vitehub.dev", name: "ViteHub", locale: "en_US" }
  const defaults = { title: "ViteHub", description: "Server primitives for any host.", image: { pathname: "og/default.png" } }

  it("merges per-document SEO, document fields, and site defaults", () => {
    const post = { url: "/blog/hello", updatedAt: "2026-10-14T00:00:00.000Z", data: { title: "Hello", summary: "A first post.", seo: { title: "Hello, world", image: "/og/hello.png" } } }
    const head = contentHead(post, { site, defaults })
    expectTypeOf(head.link).toMatchTypeOf<Array<{ rel: "canonical", href: string } | { rel: "alternate", href: string }>>()
    expectTypeOf(head.meta).toMatchTypeOf<Array<{ name: string, content: string } | { property: string, content: string }>>()
    expect(head).toEqual({
      title: "Hello, world · ViteHub",
      meta: [
        { name: "description", content: "A first post." },
        { property: "og:title", content: "Hello, world" },
        { property: "og:description", content: "A first post." },
        { property: "og:type", content: "article" },
        { property: "og:url", content: "https://vitehub.dev/blog/hello" },
        { property: "og:image", content: "https://vitehub.dev/og/hello.png" },
        { property: "og:site_name", content: "ViteHub" },
        { property: "og:locale", content: "en_US" },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: "Hello, world" },
        { name: "twitter:description", content: "A first post." },
        { name: "twitter:image", content: "https://vitehub.dev/og/hello.png" },
      ],
      link: [{ rel: "canonical", href: "https://vitehub.dev/blog/hello" }],
    })
  })

  it("keeps dollar signs in the page title at every template placeholder", () => {
    const title = "Using $$ and $&"
    expect(contentHead({ data: { title } }, { site }).title).toBe("Using $$ and $& · ViteHub")
    expect(contentHead({ data: { title } }, { titleTemplate: "%s | %s" }).title).toBe("Using $$ and $& | Using $$ and $&")
  })

  it("falls back to defaults, honors canonical and noindex, and renders JSON-LD safely", () => {
    const head = contentHead({ data: { title: "</script><script>alert(1)</script>", seo: { canonical: "/original", noindex: true } } }, { site, defaults, titleTemplate: "%s | Docs", jsonLd: true })
    expect(head.title).toBe("</script><script>alert(1)</script> | Docs")
    expect(head.meta).toContainEqual({ name: "robots", content: "noindex" })
    expect(head.meta).toContainEqual({ name: "description", content: "Server primitives for any host." })
    expect(head.link).toEqual([{ rel: "canonical", href: "https://vitehub.dev/original" }])
    expect(head.script?.[0]?.innerHTML).not.toContain("</script>")
    expect(JSON.parse(head.script![0]!.innerHTML)).toMatchObject({ "@type": "WebPage", name: "</script><script>alert(1)</script>", url: "https://vitehub.dev/original" })
    expect(contentHead(null, { site, defaults }).title).toBe("ViteHub")
    expect(contentHead({ data: { title: "Docs" } }, { titleTemplate: null }).title).toBe("Docs")
    expect(contentHead({ data: { seo: { image: { pathname: "x.png" } } } }, { resolveImage: value => `https://cdn.test/${(value as { pathname: string }).pathname}` }).meta).toContainEqual({ property: "og:image", content: "https://cdn.test/x.png" })
  })

  it("serves Blob images from the route of the generated Blob config, and only from it", () => {
    const blobImage = { data: { seo: { image: { pathname: "og/a b.png" } } } }
    const ogImage = (options: Parameters<typeof contentHead>[1] = {}) => contentHead(blobImage, options).meta.find(tag => tag.property === "og:image")?.content
    cleanup.push(() => setServedBlobRoute(undefined))
    setServedBlobRoute(undefined)
    expect(ogImage()).toBeUndefined()
    setServedBlobRoute({ route: "/_vitehub/blob", store: "default" })
    expect(ogImage({ site })).toBe("https://vitehub.dev/_vitehub/blob/og/a%20b.png")
    setServedBlobRoute({ route: "/assets/", store: "default", publicBaseUrl: "https://cdn.vitehub.dev/" })
    expect(ogImage()).toBe("https://cdn.vitehub.dev/assets/og/a%20b.png")
    setServedBlobRoute({ route: "/media", store: "media" })
    expect(ogImage()).toBeUndefined()
  })

  it("finds the seo() field by its marker and names the page with the title field", async () => {
    const post = { data: { headline: "Launch", meta: { title: "Launch day", description: "Everything that shipped." } } }
    expect(contentHead(post).title).toBeUndefined()
    const collection = { seo: "meta", titleField: "headline" }
    expect(contentHead(post, { collection })).toMatchObject({ title: "Launch day", meta: expect.arrayContaining([{ name: "description", content: "Everything that shipped." }]) })
    expect(contentHead({ data: { headline: "Launch" } }, { collection }).title).toBe("Launch")
    const workspace = await historyWorkspace()
    const content = defineContent({ workspace, collections: { posts: documents({ path: "posts/*.md", titleField: "headline", fields: { headline: z.string(), meta: seo() } }) }, logger: false })
    cleanup.push(() => content.dispose())
    const posts = content.collection("posts")
    expect(posts).toMatchObject({ seo: "meta", titleField: "headline" })
    expect(contentHead(post, { collection: posts }).title).toBe("Launch day")
    expect(contentHead(post, { collection: JSON.parse(JSON.stringify({ schema: posts.schema })) }).title).toBe("Launch day")
    expect(contentHead({ data: { social: { title: "Social" } } }, { collection, field: "social" }).title).toBe("Social")
  })

  it("links the Markdown copy of a document with a URL", () => {
    const post = { url: "/blog/hello", data: { title: "Hello" } }
    const markdown = { rel: "alternate", type: "text/markdown", href: "https://vitehub.dev/blog/hello.md" }
    expect(contentHead(post, { site, markdown: true }).link).toContainEqual(markdown)
    expect(contentHead({ url: "/", data: {} }, { site, markdown: true }).link).toContainEqual({ ...markdown, href: "https://vitehub.dev/index.md" })
    expect(contentHead(post, { site, markdown: { prefix: "/raw" } }).link).toContainEqual({ ...markdown, href: "https://vitehub.dev/raw/blog/hello.md" })
    expect(contentHead(post, { markdown: true }).link).toContainEqual({ ...markdown, href: "/blog/hello.md" })
    expect(contentHead({ data: { title: "Hello" } }, { site, markdown: true }).link).not.toContainEqual(expect.objectContaining({ type: "text/markdown" }))
    expect(contentHead(post, { site }).link).not.toContainEqual(expect.objectContaining({ type: "text/markdown" }))
  })

  it("is available from the client entry without the server runtime", () => {
    expect(clientContentHead).toBe(contentHead)
  })
})

describe("sitemap and robots", { timeout: 30_000 }, () => {
  async function site(seoOptions: DefineContentSeoOptions = { site: "https://example.com", sitemap: true, robots: true }) {
    const workspace = await historyWorkspace()
    const content = defineContent({
      workspace,
      collections: {
        settings: singleton({ path: "settings.json", fields: { title: z.string() } }),
        home: singleton({ path: "home.md", fields: { title: z.string() }, url: "/" }),
        posts: documents({ path: "posts/*.md", fields: { title: z.string(), seo: seo() }, url: "/blog/:id" }),
      },
      seo: seoOptions,
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const posts = content.collection("posts")
    await content.collection("settings").save({ data: { title: "Site" } })
    await content.collection("home").save({ data: { title: "Home" } })
    await posts.save("hello", { data: { title: "Hello" } })
    await posts.save("hidden", { data: { title: "Hidden", seo: { noindex: true } } })
    await posts.save("copy", { data: { title: "Copy", seo: { canonical: "/blog/hello" } } })
    await posts.save("self", { data: { title: "Self", seo: { canonical: "https://example.com/blog/self" } } })
    await posts.save("<draft&>", { data: { title: "Unpublished" } })
    await content.publish({ ids: ["hello", "hidden", "copy", "self"], collection: "posts" })
    await content.publish({ collection: "home" })
    return content
  }

  it("lists published, indexable documents with a URL and their last change", async () => {
    const content = await site()
    const entries = await content.sitemap()
    expect(entries).toEqual([
      { collection: "home", id: "home", loc: "https://example.com/", lastmod: expect.stringMatching(/^\d{4}-/) },
      { collection: "posts", id: "hello", loc: "https://example.com/blog/hello", lastmod: expect.any(String) },
      { collection: "posts", id: "self", loc: "https://example.com/blog/self", lastmod: expect.any(String) },
    ])
    expect(renderContentSitemap([{ collection: "posts", id: "x", loc: "https://example.com/a?b=1&c=<2>" }])).toBe(
      "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n  <url>\n    <loc>https://example.com/a?b=1&amp;c=&lt;2&gt;</loc>\n  </url>\n</urlset>\n",
    )
    expect(content.robots()).toBe("User-agent: *\nAllow: /\n\nSitemap: https://example.com/sitemap.xml\n")
  })

  it("lists the documents of read-only Sources with a url", async () => {
    const reader = (items: Array<{ path: string, content: string }>) => ({ async items() { return items.map(item => ({ key: item.path, ...item })) } })
    const content = defineContent({
      access: "public",
      route: false,
      logger: false,
      sources: {
        guides: contentSource(reader([
          { path: "guides/start.md", content: "---\ntitle: Start\n---\n# Start\n" },
          { path: "guides/hidden.md", content: "---\ntitle: Hidden\nunlisted: true\n---\n" },
        ]), { url: ({ id, data }) => data.unlisted ? null : `/${id}` }),
        reference: contentSource(reader([{ path: "api.md", content: "# API" }]), { url: "/docs/:id" }),
        notes: reader([{ path: "note.md", content: "# Note" }]),
      },
      seo: { site: "https://example.com", sitemap: true },
    })
    cleanup.push(() => content.dispose())
    expect(await content.sitemap()).toEqual([
      { collection: "guides", id: "guides/start", loc: "https://example.com/guides/start" },
      { collection: "reference", id: "api", loc: "https://example.com/docs/api" },
    ])
    expect(() => contentSource(reader([]), { url: "docs/:id" })).toThrow(/must be a path that starts with \//)
  })

  it("serves /sitemap.xml and /robots.txt from the request origin without a site", async () => {
    const content = await site({ sitemap: true, robots: { disallow: ["/admin", "/_vitehub"] } })
    const app = new H3().get("/sitemap.xml", defineContentSitemapHandler(content)).get("/robots.txt", defineContentRobotsHandler(content))
    const sitemap = await app.request("https://shop.test/sitemap.xml")
    expect(sitemap.headers.get("content-type")).toBe("application/xml; charset=utf-8")
    const xml = await sitemap.text()
    expect(xml).toContain("<loc>https://shop.test/blog/hello</loc>")
    expect(xml).not.toContain("hidden")
    expect(xml).not.toContain("draft")
    expect(await (await app.request("https://shop.test/robots.txt")).text()).toBe("User-agent: *\nDisallow: /admin\nDisallow: /_vitehub\n\nSitemap: https://shop.test/sitemap.xml\n")
  })

  it("serves each published Markdown document at its URL plus .md", async () => {
    const content = await site({ site: "https://example.com", markdown: true })
    const posts = content.collection("posts")
    await posts.save("guide", {
      data: { title: "Guide", seo: { title: "Start here", description: "How to start." } },
      body: "Read [the API](/api) and [hello](https://other.test/x).\n\n```md\n[kept](/api)\n```\n",
    })
    await posts.save("headed", { data: { title: "Headed" }, body: "# Own heading\n\nText." })
    await content.publish({ ids: ["guide", "headed"], collection: "posts" })

    expect(await content.markdown("/blog/guide.md")).toBe(
      "# Start here\n\n> How to start.\n\nRead [the API](https://example.com/api) and [hello](https://other.test/x).\n\n```md\n[kept](/api)\n```\n",
    )
    expect(await content.markdown("/blog/headed.md")).toBe("# Own heading\n\nText.\n")
    expect(await content.markdown("/index.md")).toBe("# Home\n")
    expect(await content.markdown("/blog/<draft&>.md")).toBeNull()
    expect(await content.markdown("/blog/missing.md")).toBeNull()
    expect(await content.markdown("/blog/guide")).toBeNull()

    const app = new H3().use(defineContentMarkdownHandler(content)).all("/**", () => "page")
    const copy = await app.request("https://example.com/blog/guide.md")
    expect(copy.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
    expect(await copy.text()).toContain("# Start here")
    expect(await (await app.request("https://example.com/blog/guide")).text()).toBe("page")
    expect(await (await app.request("https://example.com/blog/missing.md")).text()).toBe("page")
    expect(await (await app.request("https://example.com/blog/guide.md", { method: "POST" })).text()).toBe("page")
  })

  it("preserves explicit document URLs ending in /index", async () => {
    const content = await site({ markdown: true })
    await content.collection("posts").save("index", { data: { title: "Blog index" }, body: "Posts." })
    await content.publish({ ids: ["index"], collection: "posts" })

    expect(await content.markdown("/blog/index.md")).toBe("# Blog index\n\nPosts.\n")
    expect(await content.markdown("/index.md")).toBe("# Home\n")
  })

  it("does not expose Markdown collections without a public URL", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(),
      collections: { notes: documents({ path: "notes/*.md", fields: { title: z.string() } }) },
      seo: { markdown: true },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    await content.collection("notes").save("a", { data: { title: "Private note" }, body: "Unrouted." })
    await content.publish({ ids: ["a"], collection: "notes" })

    expect(await content.resolve("/a", { ref: "published" })).toMatchObject({ collection: "notes", id: "a" })
    expect(await content.markdown("/a.md")).toBeNull()
    const app = new H3().use(defineContentMarkdownHandler(content)).all("/**", () => "page")
    expect(await (await app.request("https://example.com/a.md")).text()).toBe("page")
  })

  it.each([
    ["```", "```not-a-close"],
    ["~~~", "~~~not-a-close"],
    ["```", "    ```"],
    ["~~~", "\t~~~"],
    ["````", "```"],
    ["```", "~~~"],
  ])("keeps links inside a %s fence after an invalid closer %j", async (fence, invalidCloser) => {
    const content = await site({ site: "https://example.com", markdown: true })
    const body = `Before [link](/before).\n\n${fence}md\n${invalidCloser}\n[code](/inside)\n   ${fence} \t\n\nAfter [link](/after).`
    await content.collection("posts").save("fenced", { data: { title: "Fenced" }, body })
    await content.publish({ ids: ["fenced"], collection: "posts" })

    expect(await content.markdown("/blog/fenced.md")).toBe(`# Fenced\n\n${body.replace("](/before)", "](https://example.com/before)").replace("](/after)", "](https://example.com/after)")}\n`)
  })

  it("finds public Markdown copies past unroutable resolve collisions", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(),
      collections: {
        notes: documents({ path: "notes/*.md", fields: { title: z.string() } }),
        posts: documents({ path: "posts/*.md", url: "/:id", fields: { title: z.string() } }),
      },
      seo: { markdown: true },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    for (const collection of ["notes", "posts"] as const) {
      await content.collection(collection).save("hello", { data: { title: collection }, body: collection })
      await content.publish({ ids: ["hello"], collection })
    }

    expect(await content.resolve("/hello", { ref: "published" })).toMatchObject({ collection: "notes", id: "hello" })
    expect(await content.markdown("/hello.md")).toBe("# posts\n\nposts\n")
  })

  it.each(["``` bad`", "```` bad`"])("rewrites links after an invalid backtick opener %j", async (opening) => {
    const content = await site({ site: "https://example.com", markdown: true })
    await content.collection("posts").save("invalid", { data: { title: "Invalid" }, body: `${opening}\n\n[link](/api)` })
    await content.publish({ ids: ["invalid"], collection: "posts" })

    expect(await content.markdown("/blog/invalid.md")).toBe(`# Invalid\n\n${opening}\n\n[link](https://example.com/api)\n`)
  })

  it.each([
    ["> ", "> "],
    ["- ", "  "],
    ["1. ", "   "],
    ["> - ", ">   "],
  ])("preserves links in fences inside %j containers", async (openingPrefix, prefix) => {
    const content = await site({ site: "https://example.com", markdown: true })
    const body = `${openingPrefix}\`\`\`md\n${prefix}[code](/inside)\n${prefix}\`\`\`\n\nAfter [link](/after).`
    await content.collection("posts").save("nested", { data: { title: "Nested" }, body })
    await content.publish({ ids: ["nested"], collection: "posts" })

    expect(await content.markdown("/blog/nested.md")).toBe(`# Nested\n\n${body.replace("](/after)", "](https://example.com/after)")}\n`)
  })

  it("makes reference-style links and images absolute outside code", async () => {
    const content = await site({ site: "https://example.com", markdown: true })
    const body = '[API][api] and ![Image][image].\n\n[api]: /api "API"\n[image]: </image.png>\n[cdn]: //cdn.test/image.png\n\n```md\n[code]: /inside\n```'
    await content.collection("posts").save("references", { data: { title: "References" }, body })
    await content.publish({ ids: ["references"], collection: "posts" })

    expect(await content.markdown("/blog/references.md")).toBe(`# References\n\n${body.replace("/api", "https://example.com/api").replace("</image.png>", "<https://example.com/image.png>")}\n`)
  })

  it("answers 404 for routes that seo does not turn on and rejects invalid options", async () => {
    const content = await site({ site: "https://example.com" })
    const app = new H3().get("/sitemap.xml", defineContentSitemapHandler(content)).get("/robots.txt", defineContentRobotsHandler(content))
    expect((await app.request("/sitemap.xml")).status).toBe(404)
    expect((await app.request("/robots.txt")).status).toBe(404)
    const markdown = new H3().use(defineContentMarkdownHandler(content)).all("/**", () => "page")
    expect(await (await markdown.request("/blog/hello.md")).text()).toBe("page")
    expect(() => defineContent({ source: { async items() { return [] } }, seo: { markdown: "yes" as unknown as boolean } })).toThrow(/markdown must be true, false, or \{ prefix/)
    expect(() => defineContent({ source: { async items() { return [] } }, seo: { site: "example.com" } })).toThrow(/absolute http\(s\) URL/)
    expect(() => defineContent({ source: { async items() { return [] } }, seo: { robots: { disallow: ["admin"] } } })).toThrow(/disallow/)
  })
})
