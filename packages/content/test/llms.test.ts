import { readFile } from "node:fs/promises"
import { H3, HTTPError, HTTPResponse } from "h3"
import { parseMarkdown } from "comark/parse"
import { describe, expect, it } from "vitest"
import { z } from "zod"

import { documents, singleton } from "../src/collections.ts"
import { files } from "@vite-hub/source"

import { acceptsMarkdown, contentSource, defineContent, defineContentLlmsHandler, defineContentMarkdownHandler, renderContentLlms, renderContentMarkdownNotFound, renderContentSitemapMarkdown, seo } from "../src/index.ts"
import { markdownCopyCode } from "../src/sitemap.ts"
import { createLlmsFullCache } from "../src/llms.ts"
import { createContent, createHistoryWorkspace } from "./support/workspace.ts"

import type { ContentPlugin } from "comark-content"
import type { DefineContentSeoOptions } from "../src/index.ts"

const fixture = async (name: string) => await readFile(new URL(`./fixtures/docs-agent-files/${name}`, import.meta.url), "utf8")

async function site(seoOptions: DefineContentSeoOptions = { site: "https://example.com", llms: { title: "Example", description: "Notes about examples." } }, plugins: ContentPlugin[] = []) {
  const content = createContent({
    plugins,
    workspace: await createHistoryWorkspace(),
    collections: {
      settings: singleton({ path: "settings.json", fields: { title: z.string() }, url: "/settings" }),
      home: singleton({ path: "home.md", fields: { title: z.string() }, url: "/" }),
      posts: documents({ path: "posts/*.md", label: "Blog", fields: { title: z.string(), description: z.string().optional(), seo: seo() }, url: "/blog/:id" }),
      articles: documents({ path: "articles/*.md", fields: { title: z.string(), slug: z.string() }, url: "/articles/:slug" }),
      guides: documents({ path: "guides/{locale}/*.md", locales: ["en", "es"], fields: { title: z.string() }, url: "/guides/:id" }),
      notes: documents({ path: "notes/*.md", fields: { title: z.string() } }),
    },
    seo: seoOptions,
  })
  const posts = content.collection("posts")
  await content.collection("settings").save({ data: { title: "Settings" } })
  await content.collection("home").save({ data: { title: "Home" }, body: "Welcome to [the blog](/blog/hello)." })
  await posts.save("hello", { data: { title: "Hello", description: "The first post." }, body: "Hello body." })
  await posts.save("about", { data: { title: "About", seo: { title: "About us", description: "Who we are." } }, body: "About body." })
  await posts.save("hidden", { data: { title: "Hidden", seo: { noindex: true } }, body: "Hidden body." })
  await posts.save("copy", { data: { title: "Copy", seo: { canonical: "/blog/hello" } }, body: "Copy body." })
  await posts.save("draft", { data: { title: "Draft only" }, body: "Draft body." })
  await content.collection("guides").save("start", { data: { title: "Start" }, body: "Start body." })
  await content.collection("guides").save("start", { data: { title: "Empezar" }, body: "Cuerpo." }, { locale: "es" })
  await content.collection("notes").save("private", { data: { title: "Private" }, body: "Private body." })
  await content.publish({ ids: ["hello", "about", "hidden", "copy"], collection: "posts" })
  await content.publish({ collection: "home" })
  await content.publish({ collection: "settings" })
  await content.publish({ collection: "guides" })
  await content.publish({ collection: "notes" })
  return content
}

describe("llms files", { timeout: 30_000 }, () => {
  it("lists published, indexable Markdown pages in llms.txt", async () => {
    const content = await site()
    expect(await content.llms()).toBe([
      "# Example",
      "> Notes about examples.",
      "## Overview",
      "- [Example](https://example.com/index.md)",
      "## Documentation Sets",
      "- [Example](https://example.com/llms-full.txt): Notes about examples.\n- [Example (es)](https://example.com/es/llms-full.txt): Notes about examples.",
      "## Blog",
      "Every page below is available as raw markdown.",
      "- [About us](https://example.com/blog/about.md): Who we are.\n- [Hello](https://example.com/blog/hello.md): The first post.",
      "## Guides",
      "Every page below is available as raw markdown.",
      "- [Empezar](https://example.com/es/guides/start.md)\n- [Start](https://example.com/guides/start.md)",
    ].join("\n\n"))
    const text = await content.llms()
    for (const left of ["Draft only", "Hidden", "Copy", "Settings", "Private"]) expect(text).not.toContain(left)
  })

  it("joins every page copy in llms-full.txt, each with its URL, and each translated locale in a file of its own", async () => {
    const content = await site()
    const full = await content.llms({ file: "llms-full.txt" })
    expect(full).toBe(`${[
      "# Example\n\n> Notes about examples.",
      "URL: https://example.com/\n\n# Home\n\nWelcome to [the blog](https://example.com/blog/hello).",
      "URL: https://example.com/blog/about\n\n# About us\n\n> Who we are.\n\nAbout body.",
      "URL: https://example.com/blog/hello\n\n# Hello\n\n> The first post.\n\nHello body.",
      "URL: https://example.com/guides/start\n\n# Start\n\nStart body.",
    ].join("\n\n---\n\n")}\n`)
    expect(full).not.toContain("Draft body")
    expect(full).not.toContain("Private body")
    expect(await content.llms({ file: "llms-full.txt", locale: "es" })).toBe(`${[
      "# Example\n\n> Notes about examples.",
      "URL: https://example.com/es/guides/start\n\n# Empezar\n\nCuerpo.",
    ].join("\n\n---\n\n")}\n`)
    expect(await content.llms({ file: "llms-full.txt", locale: "fr" })).toBe(full)
  })

  it("rewrites links outside code without building Markdown nodes for the full text", async () => {
    const content = await site()
    const body = "[page](/page)\n\n~~~md\n[fenced](/page)\n~~~\n\n    [indented](/page)"
    await content.collection("home").save({ data: { title: "Home" }, body })
    await content.publish({ collection: "home" })
    const parsed = await parseMarkdown(body, { autoClose: false, registerDefaultPlugins: false, plugins: [markdownCopyCode(new Set())] })
    expect(parsed.nodes).toEqual([])
    const full = await content.llms({ file: "llms-full.txt" })
    expect(full).toContain(body.replace("(/page)", "(https://example.com/page)"))
  })

  it("builds llms-full.txt once for each published revision, site, and locale, without parsing a page into nodes", async () => {
    let parsed = 0
    let builds = 0
    const counter: ContentPlugin = {
      name: "count-parses",
      setup(instance) {
        instance.hooks.hook("file:parsed", () => {
          parsed++
        })
      },
    }
    const content = await site({
      site: "https://example.com",
      llms: {
        title: "Example",
        sort: (left, right) => {
          builds++
          return left.path < right.path ? -1 : 1
        },
      },
    }, [counter])
    const full = () => content.llms({ file: "llms-full.txt" })
    const built = async <T>(read: () => Promise<T>) => {
      const before = builds
      const value = await read()
      return { value, built: builds > before }
    }
    const [first, ...others] = await Promise.all(Array.from({ length: 10 }, full))
    const one = builds
    expect(one).toBeGreaterThan(0)
    expect(new Set(others)).toEqual(new Set([first]))
    expect(await built(full)).toEqual({ value: first, built: false })
    expect(parsed).toBe(0)
    expect(await content.collection("posts").get("hello")).toMatchObject({ nodes: expect.any(Array) })
    expect(parsed).toBeGreaterThan(0)
    builds = 0
    await content.llms({ file: "llms-full.txt", site: "https://other.test" })
    expect(builds).toBe(one)

    const other = await built(() => content.llms({ file: "llms-full.txt", site: "https://other.test" }))
    expect(other.built).toBe(false)
    expect(other.value).toContain("URL: https://other.test/blog/hello")
    expect(other.value).not.toContain("https://example.com")
    const spanish = await built(() => content.llms({ file: "llms-full.txt", locale: "es" }))
    expect(spanish).toMatchObject({ built: true, value: expect.stringContaining("Cuerpo.") })
    expect(await built(() => content.llms({ file: "llms-full.txt", locale: "fr" }))).toEqual({ value: first, built: false })

    await content.collection("posts").save("hello", { data: { title: "Hello", description: "The first post." }, body: "Draft of the next body." })
    expect(await built(full)).toEqual({ value: first, built: false })
    await content.publish({ ids: ["hello"], collection: "posts" })
    const next = await built(full)
    expect(next.built).toBe(true)
    expect(next.value).toBe(first!.replace("Hello body.", "Draft of the next body."))
    expect(await built(() => content.llms({ file: "llms-full.txt", locale: "es" }))).toMatchObject({ built: true })
  })

  it("keeps llms-full.txt texts up to a size, and not a text whose state changed during its build", async () => {
    let builds = 0
    const text = (characters: number) => async () => {
      builds++
      return "a".repeat(characters)
    }
    const read = createLlmsFullCache(100)
    expect(await read(async () => "small", text(50))).toHaveLength(50)
    expect(await read(async () => "small", text(50))).toHaveLength(50)
    expect(builds).toBe(1)
    await read(async () => "large", text(51))
    await read(async () => "large", text(51))
    expect(builds).toBe(3)
    await read(async () => "second", text(50))
    await read(async () => "small", text(50))
    expect(builds).toBe(5)

    let revision = 1
    const moving = async () => String(revision)
    expect(await read(moving, async () => {
      revision++
      return "built on 1"
    })).toBe("built on 1")
    expect(await read(async () => "1", async () => "not kept")).toBe("not kept")
    expect(await read(moving, async () => "built on 2")).toBe("built on 2")
    expect(await read(moving, async () => "unused")).toBe("built on 2")

    await expect(read(async () => "failed", async () => {
      throw new Error("no store")
    })).rejects.toThrow("no store")
    expect(await read(async () => "failed", async () => "after the failure")).toBe("after the failure")
    expect(await read(undefined, async () => "one")).toBe("one")
    expect(await read(async () => undefined, async () => "two")).toBe("two")
  })

  it("orders pages, builds sections, sets headers, and heads each locale file as the app says", async () => {
    const order = ["/guides/start", "/blog/hello", "/blog/about"]
    const rank = (path: string) => order.indexOf(path.replace(/^\/es\//, "/"))
    const content = await site({
      site: "https://example.com",
      llms: {
        title: "Example",
        description: "Notes about examples.",
        sort: (left, right) => rank(left.path) - rank(right.path),
        sections: async ({ pages, markdown }) => {
          const links = await Promise.all(pages.map(async page => ({ page, text: await markdown(page) })))
          return [{ title: "Pages that link to the blog", links: links.filter(({ text }) => text?.includes("/blog/")).map(({ page }) => ({ title: page.title ?? page.path, href: `https://example.com${page.path}` })) }]
        },
        headers: { "x-robots-tag": "noindex", "Cache-Control": "public, max-age=300" },
        locales: { es: { description: "Notas sobre ejemplos." } },
      },
    })
    const handler = defineContentLlmsHandler(content)
    const app = new H3().get("/llms.txt", handler).get("/llms-full.txt", handler).get("/:locale/llms-full.txt", handler)

    const index = await app.request("https://example.com/llms.txt")
    expect(index.headers.get("x-robots-tag")).toBe("noindex")
    expect(index.headers.get("cache-control")).toBe("public, max-age=300")
    expect(await index.text()).toBe([
      "# Example",
      "> Notes about examples.",
      "## Overview",
      "- [Example](https://example.com/index.md)",
      "## Documentation Sets",
      "- [Example](https://example.com/llms-full.txt): Notes about examples.\n- [Example (es)](https://example.com/es/llms-full.txt): Notas sobre ejemplos.",
      "## Pages that link to the blog",
      "- [Home](https://example.com/)",
      "## Guides",
      "Every page below is available as raw markdown.",
      "- [Start](https://example.com/guides/start.md)\n- [Empezar](https://example.com/es/guides/start.md)",
      "## Blog",
      "Every page below is available as raw markdown.",
      "- [Hello](https://example.com/blog/hello.md): The first post.\n- [About us](https://example.com/blog/about.md): Who we are.",
    ].join("\n\n"))
    const full = await (await app.request("https://example.com/llms-full.txt")).text()
    expect(full.indexOf("URL: https://example.com/guides/start")).toBeLessThan(full.indexOf("URL: https://example.com/blog/hello"))
    const spanish = await app.request("https://example.com/es/llms-full.txt")
    expect(spanish.headers.get("x-robots-tag")).toBe("noindex")
    expect(await spanish.text()).toBe("# Example\n\n> Notas sobre ejemplos.\n\n---\n\nURL: https://example.com/es/guides/start\n\n# Empezar\n\nCuerpo.\n")
  })

  it("escapes link titles and quotes every line of the description", async () => {
    expect(renderContentLlms({
      title: "Example",
      description: "Line one.\nLine two.",
      details: "Rules for agents.\nRead them.",
      sections: [{ title: "Docs", links: [
        { title: "Array[0] and \\ guide", href: "https://example.com/a.md", description: "Two\n  lines." },
        { title: "[Draft]", href: "https://example.com/b.md" },
      ] }],
    })).toBe([
      "# Example",
      "> Line one.\n> Line two.",
      "Rules for agents.\nRead them.",
      "## Docs",
      "- [Array\\[0\\] and \\\\ guide](https://example.com/a.md): Two lines.\n- [\\[Draft\\]](https://example.com/b.md)",
    ].join("\n\n"))
    const content = await site({ site: "https://example.com", llms: { title: "Ex]ample", description: "First line.\nSecond line." } })
    await content.collection("posts").save("brackets", { data: { title: "Arrays [and] lists" }, body: "Body." })
    await content.publish({ ids: ["brackets"], collection: "posts" })
    const text = await content.llms()
    expect(text).toContain("> First line.\n> Second line.")
    expect(text).toContain("- [Ex\\]ample](https://example.com/llms-full.txt): First line. Second line.")
    expect(text).toContain("- [Arrays \\[and\\] lists](https://example.com/blog/brackets.md)")
  })

  it("groups pages by their first path segment in sitemap.md", async () => {
    const content = await site({ site: "https://example.com", llms: true })
    expect(await content.llms({ file: "sitemap.md" })).toBe([
      "# example.com Sitemap",
      "",
      "> Markdown index of every page on example.com. Follow the links below to read each page as Markdown.",
      "",
      "## Pages",
      "",
      "- [Home](https://example.com/index.md)",
      "",
      "## Blog",
      "",
      "- [About us](https://example.com/blog/about.md)",
      "- [Hello](https://example.com/blog/hello.md)",
      "",
      "## Es",
      "",
      "- [Empezar](https://example.com/es/guides/start.md)",
      "",
      "## Guides",
      "",
      "- [Start](https://example.com/guides/start.md)",
      "",
    ].join("\n"))
  })

  it("serves the three files from the request origin", async () => {
    const content = await site({ llms: true })
    const handler = defineContentLlmsHandler(content)
    const app = new H3().get("/llms.txt", handler).get("/llms-full.txt", handler).get("/sitemap.md", handler)
    const llms = await app.request("https://shop.test/llms.txt")
    expect(llms.headers.get("content-type")).toBe("text/plain; charset=utf-8")
    expect(await llms.text()).toContain("- [Hello](https://shop.test/blog/hello.md): The first post.")
    expect((await app.request("https://shop.test/llms-full.txt")).headers.get("content-type")).toBe("text/plain; charset=utf-8")
    const sitemap = await app.request("https://shop.test/sitemap.md")
    expect(sitemap.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
    expect(await sitemap.text()).toMatch(/^# shop\.test Sitemap\n/)
    expect(content.seo?.markdown).toBe(true)
    expect(await content.markdown("/blog/hello.md")).toBe("# Hello\n\n> The first post.\n\nHello body.\n")
  })

  it("rejects llms without the Markdown copies it links to", () => {
    expect(() => defineContent({ seo: { llms: true, markdown: false }, logger: false })).toThrow(/Remove markdown: false/)
    expect(() => defineContent({ seo: { llms: { title: 1 } as never }, logger: false })).toThrow(/llms.title must be text/)
    expect(() => defineContent({ seo: { llms: { sort: "path" } as never }, logger: false })).toThrow(/llms.sort must be a function/)
    expect(() => defineContent({ seo: { llms: { headers: { "x-robots-tag": false } } as never }, logger: false })).toThrow(/llms.headers must be an object/)
    expect(() => defineContent({ seo: { llms: { locales: { es: { description: 1 } } } as never }, logger: false })).toThrow(/llms.locales.es.description must be text/)
  })

  it.each(["configured", "call", "request"] as const)("keeps absolute self-canonicals with the %s site", async (origin) => {
    const content = await site({ llms: true, ...(origin === "configured" ? { site: "https://example.com" } : {}) })
    const posts = content.collection("posts")
    await posts.save("self", { data: { title: "Self", seo: { canonical: "https://example.com/blog/self" } }, body: "Self body." })
    await posts.save("elsewhere", { data: { title: "Elsewhere", seo: { canonical: "https://other.test/blog/elsewhere" } }, body: "Elsewhere body." })
    await content.publish({ ids: ["self", "elsewhere"], collection: "posts" })
    expect((await content.sitemap({ site: "https://example.com" })).map(entry => entry.loc)).toContain("https://example.com/blog/self")
    const handler = defineContentLlmsHandler(content)
    const app = new H3().all("/**", handler)
    for (const file of ["llms.txt", "llms-full.txt", "sitemap.md"] as const) {
      const text = origin === "request"
        ? await (await app.request(`https://example.com/${file}`)).text()
        : await content.llms({ file, ...(origin === "call" ? { site: "https://example.com" } : {}) })
      expect(text).toContain(file === "llms-full.txt" ? "# Self\n" : "[Self](https://example.com/blog/self.md)")
      expect(text).not.toContain("Elsewhere")
    }
  })
})

describe("Markdown copies of collections", { timeout: 30_000 }, () => {
  const phrases = [["Hello", "สวัสดี"], ["Thank you", "ขอบคุณ"]]
  async function guideSite() {
    const content = createContent({
      workspace: await createHistoryWorkspace(),
      collections: {
        guide: documents({
          path: "guide/{locale}/*.md",
          locales: ["en", "es"],
          fields: { title: z.string(), draft: z.boolean().optional() },
          url: "/:id",
          markdown: ({ id, path, locale, data, body, title, site }) => {
            if (data.draft) return null
            const table = ["| Meaning | Thai |", "| --- | --- |", ...phrases.map(([meaning, thai]) => `| ${meaning} | ${thai} |`)].join("\n")
            const text = body.replace(/^::phrases\n::$/m, table).replace(/^::booking\n::\n?/m, "").replace(/\]\(\//g, `](${site}/`).trim()
            return { markdown: `# ${title}\n\nSource: ${site}${path} (${locale}, ${id})\n\n${text}\n`, footer: "\nIndex: /llms.txt\n" }
          },
        }),
      },
      seo: { site: "https://example.com", markdown: { prefix: "/raw" }, llms: { title: "Guide" }, mcp: true },
    })
    const guide = content.collection("guide")
    await guide.save("thai", { data: { title: "Speak Thai" }, body: "Read [the trip](/trip) first.\n\n::phrases\n::\n\n::booking\n::\n" })
    await guide.save("thai", { data: { title: "Hablar tailandés" }, body: "Lee [el viaje](/es/trip).\n" }, { locale: "es" })
    await guide.save("later", { data: { title: "Later", draft: true }, body: "Not yet." })
    await content.publish({ collection: "guide" })
    return content
  }

  it("serves the copy that the markdown option renders, with its footer only at the .md URL", async () => {
    const content = await guideSite()
    const copy = "# Speak Thai\n\nSource: https://example.com/thai (en, thai)\n\nRead [the trip](https://example.com/trip) first.\n\n| Meaning | Thai |\n| --- | --- |\n| Hello | สวัสดี |\n| Thank you | ขอบคุณ |\n\nIndex: /llms.txt\n"
    expect(await content.markdown("/thai.md")).toBe(copy)
    expect(await content.markdown("/raw/thai.md")).toBe(copy)
    expect(await content.markdown("/raw/es/thai.md")).toBe("# Hablar tailandés\n\nSource: https://example.com/es/thai (es, thai)\n\nLee [el viaje](https://example.com/es/trip).\n\nIndex: /llms.txt\n")
    const response = await new H3().use(defineContentMarkdownHandler(content)).all("/**", () => "page").request("https://example.com/thai", { headers: { accept: "text/markdown" } })
    expect(await response.text()).toBe(copy)
    expect(await content.markdown("/raw/later.md")).toBeNull()
    expect(await content.page("/later")).toBeNull()
  })

  it("joins the rendered copies without footers in llms-full.txt and get-page", async () => {
    const content = await guideSite()
    const full = await content.llms({ file: "llms-full.txt" })
    phrases.push(["Goodbye", "ลาก่อน"])
    expect(await content.llms({ file: "llms-full.txt" })).toMatch(/\| Goodbye \| ลาก่อน \|\n$/)
    phrases.pop()
    expect(full).toContain("URL: https://example.com/thai\n\n# Speak Thai\n\nSource: https://example.com/thai (en, thai)\n\n")
    expect(full).not.toContain("URL: https://example.com/es/thai")
    expect(await content.llms({ file: "llms-full.txt", locale: "es" })).toContain("URL: https://example.com/es/thai\n\n# Hablar tailandés\n\nSource: https://example.com/es/thai (es, thai)\n\nLee [el viaje](https://example.com/es/trip).")
    expect(full).toMatch(/\| Thank you \| ขอบคุณ \|\n$/)
    expect(full).not.toContain("::")
    expect(full).not.toContain("Index: /llms.txt")
    expect(full).not.toContain("Not yet.")
    expect(await content.page("/es/thai")).toMatchObject({ content: "# Hablar tailandés\n\nSource: https://example.com/es/thai (es, thai)\n\nLee [el viaje](https://example.com/es/trip).\n" })
  })

  it("does not discover or advertise a copy suppressed by the collection renderer", async () => {
    const content = await guideSite()
    for (const prefix of ["", "/raw"]) {
      expect(await content.markdown(`${prefix}/later.md`)).toBeNull()
      expect(await content.hasMarkdown(`${prefix}/later.md`)).toBe(false)
      expect(await content.hasMarkdown(`${prefix}/thai.md`)).toBe(true)
    }
    const handler = new H3().use(defineContentMarkdownHandler(content)).all("/**", () => new Response("<p>Later</p>", { headers: { "content-type": "text/html" } }))
    for (const method of ["GET", "HEAD"]) {
      const response = await handler.request("https://example.com/later", { method })
      expect(response.headers.get("link")).toBeNull()
    }
  })

  it("rejects a markdown option that is not a function, or that has no url", () => {
    expect(() => documents({ path: "guide/*.md", fields: { title: z.string() }, markdown: () => "" })).toThrow(/needs a url/)
    expect(() => singleton({ path: "home.md", fields: { title: z.string() }, url: "/", markdown: "copy" as never })).toThrow(/markdown must be a function/)
  })
})

describe("llms files of Sources", { timeout: 30_000 }, () => {
  function docsSite() {
    const pages: Record<string, string> = {
      "index.md": "---\ntitle: Home\n---\nWelcome.\n",
      "guide.md": "---\ntitle: Guide\ndescription: Start here.\n---\n::note\nRead [this](/guide).\n::\n",
      "about.md": "---\ntitle: About\n---\nAbout us.\n",
      "errors/e1.md": "---\ntitle: E1\nindex: false\n---\nAn error.\n",
    }
    return createContent({
      route: false,
      sources: {
        docs: contentSource(files(pages), {
          url: "/:id",
          label: "Docs",
          seo: ({ data }) => data.index === false ? { noindex: true } : undefined,
          markdown: ({ text, path, site }) => ({ markdown: `# Copy of ${path}\n\n${text.replace(/^---[\s\S]*?---\n/, "").replace(/^::.*\n/gm, "")}`, footer: `\nAll pages: ${site}/llms.txt\n` }),
        }),
      },
      seo: {
        site: "https://example.com",
        markdown: { prefix: "/raw" },
        llms: { title: "Example", description: "Notes.", details: "Rules for agents.", sections: [{ title: "Links", links: [{ title: "API", href: "https://example.com/openapi.json" }] }] },
        mcp: true,
      },
    })
  }

  it("lists Source pages under the Source label, with the extra sections and details", async () => {
    const content = docsSite()
    expect(await content.llms()).toBe([
      "# Example",
      "> Notes.\n\nRules for agents.",
      "## Overview",
      "- [Example](https://example.com/raw/index.md)",
      "## Documentation Sets",
      "- [Example](https://example.com/llms-full.txt): Notes.",
      "## Links",
      "- [API](https://example.com/openapi.json)",
      "## Docs",
      "Every page below is available as raw markdown.",
      "- [About](https://example.com/raw/about.md)\n- [Guide](https://example.com/raw/guide.md): Start here.",
    ].join("\n\n"))
    expect(await content.llms({ file: "sitemap.md" })).toContain("- [Guide](https://example.com/raw/guide.md)")
  })

  it("serves the copy with its footer at the page URL and below the prefix, and joins copies without it", async () => {
    const content = docsSite()
    const copy = "# Copy of /guide\n\nRead [this](/guide).\n\nAll pages: https://example.com/llms.txt\n"
    expect(await content.markdown("/guide.md")).toBe(copy)
    expect(await content.markdown("/raw/guide.md")).toBe(copy)
    expect(await content.markdown("/raw/errors/e1.md")).toContain("An error.")
    expect(await content.markdown("/raw/missing.md")).toBeNull()
    const full = await content.llms({ file: "llms-full.txt" })
    expect(full).toBe(`${[
      "# Example\n\n> Notes.\n\nRules for agents.",
      "URL: https://example.com/\n\n# Copy of /\n\nWelcome.",
      "URL: https://example.com/about\n\n# Copy of /about\n\nAbout us.",
      "URL: https://example.com/guide\n\n# Copy of /guide\n\nRead [this](/guide).",
    ].join("\n\n---\n\n")}\n`)
    expect((await content.pages()).map(page => page.path).sort()).toEqual(["/", "/about", "/guide"])
    expect(await content.page("/errors/e1")).toMatchObject({ path: "/errors/e1", content: "# Copy of /errors/e1\n\nAn error.\n" })
  })

  it("keeps the path of a mounted site in every URL, but not in page paths", async () => {
    const content = createContent({
      route: false,
      sources: { docs: contentSource(files({ "guide.md": "---\ntitle: Guide\n---\nBody.\n" }), { url: "/:id" }) },
      seo: { site: "https://example.com/portal/", markdown: { prefix: "/raw" }, llms: true, mcp: true },
    })
    expect(await content.llms({ file: "sitemap.md" })).toContain("- [Guide](https://example.com/portal/raw/guide.md)")
    expect(await content.pages()).toEqual([{ title: "Guide", path: "/guide", url: "https://example.com/portal/guide" }])
    expect(await content.page("/guide")).toMatchObject({ url: "https://example.com/portal/guide" })
  })

  it("keeps existing filename-derived Source paths and Markdown URLs", async () => {
    const content = createContent({
      route: false,
      sources: { docs: contentSource(files({ "guides/über café.md": "Über", "api & cli.md": "API" }), { url: "/:id" }) },
      seo: { site: "https://example.com", markdown: { prefix: "/raw" }, llms: true },
    })

    expect(await content.get("/guides/uber-cafe")).toBeTruthy()
    expect(await content.get("/api-and-cli")).toBeTruthy()
    expect((await content.pages()).map(page => page.path).sort()).toEqual(["/api-and-cli", "/guides/uber-cafe"])
    const sitemap = await content.llms({ file: "sitemap.md" })
    expect(sitemap).toContain("https://example.com/raw/guides/uber-cafe.md")
    expect(sitemap).toContain("https://example.com/raw/api-and-cli.md")
  })

  it("looks up only published Markdown pages through Comark", async () => {
    const pages: Record<string, string> = { "guide.md": "Read the guide.", "hidden.md": "Hidden", "empty.md": "", "logo.svg": "<svg/>" }
    const source = {
      keys: async () => Object.keys(pages),
      getItem: async (key: string) => pages[key] ?? "",
      getItemRaw: async (key: string) => pages[key],
    }
    const plugin: ContentPlugin = {
      name: "published-pages",
      setup(instance) {
        instance.hooks.hook("file:parsed", (context) => {
          if (context.file?.meta.key === "docs/hidden.md") context.file = null
          if (context.file?.meta.key === "docs/guide.md") context.file.data.title = "Published guide"
        })
      },
    }
    const content = createContent({
      route: false,
      sources: { docs: contentSource(source, {
        url: ({ key }) => key === "guide.md" ? "/docs/../guide" : key === "logo.svg" ? "/guide/" : `/${key?.split(".")[0]}`,
      }) },
      plugins: [plugin],
      seo: { site: "https://example.com", markdown: true },
    })
    expect(await content.markdown("/guide.md")).toContain("# Published guide")
    expect(await content.page("/guide")).toMatchObject({ title: "Published guide" })
    expect(await content.hasMarkdown("/guide.md")).toBe(true)
    for (const path of ["/hidden", "/empty"]) {
      expect(await content.hasMarkdown(`${path}.md`)).toBe(false)
      expect(await content.markdown(`${path}.md`)).toBeNull()
      expect(await content.page(path)).toBeNull()
    }
    delete pages["guide.md"]
    pages["new.md"] = "New copy"
    await content.cache.snapshot("docs")
    expect(await content.hasMarkdown("/guide.md")).toBe(false)
    expect(await content.markdown("/new.md")).toContain("New copy")
  })

  it("gives URL and copy callbacks the adapted Source document", async () => {
    const content = createContent({
      route: false,
      sources: { docs: contentSource(files({ "guide.md": "---\nslug: start\n---\nGuide" }, { prefix: "manual" }), {
        url: (document) => {
          try {
            return document.key === "manual/guide.md" ? `/${document.data.slug}` : null
          }
          catch {
            return null
          }
        },
        markdown: (page) => {
          try {
            return `Copy of ${page.id}`
          }
          catch {
            return null
          }
        },
      }) },
      seo: { markdown: true },
    })
    expect(await content.hasMarkdown("/start.md")).toBe(true)
    expect(await content.markdown("/start.md")).toContain("Copy of manual/guide")
  })

  it("uses real frontmatter and IDs even when route callbacks catch errors", async () => {
    const content = createContent({
      route: false,
      sources: {
        routed: contentSource(files({ "guide.md": "---\nslug: start\n---\nGuide" }), {
          url: (document) => {
            try {
              return `/${document.data.slug}`
            }
            catch {
              return null
            }
          },
        }),
        rendered: contentSource(files({ "about.md": "About" }), {
          url: () => "/about",
          seo: (document) => {
            try {
              return { title: `Page ${document.id}` }
            }
            catch {
              return { title: "Unknown" }
            }
          },
          markdown: (page) => {
            try {
              return `${page.title}: ${page.id}`
            }
            catch {
              return null
            }
          },
        }),
      },
    })
    expect(await content.markdown("/start.md")).toContain("Guide")
    expect(await content.markdown("/about.md")).toBe("Page about: about")
  })

  it("rejects page options without a url, and a prefix with a trailing slash", () => {
    expect(() => contentSource(files({}), { label: "Docs" })).toThrow(/needs a url/)
    expect(() => defineContent({ seo: { markdown: { prefix: "/raw/" } }, logger: false })).toThrow(/prefix starts with \//)
  })
})

describe("Markdown negotiation", { timeout: 30_000 }, () => {
  const htmlPage = () => new Response("page", { headers: { "content-type": "text/html; charset=utf-8" } })
  function app(content: Parameters<typeof defineContentMarkdownHandler>[0], page: () => unknown = htmlPage) {
    return new H3().use(defineContentMarkdownHandler(content)).all("/**", page)
  }

  it("preserves downstream and prepared Vary fields, including the wildcard", async () => {
    const content = await site({ markdown: true })
    for (const prepared of ["Cookie", "*"]) {
      for (const vary of ["Accept-Language, Origin", "Accept-Encoding", "*", "accept"]) {
        const headers = { vary, "content-type": "text/html" }
        for (const response of [new Response("page", { headers }), new HTTPResponse("page", { headers })]) {
          const handler = new H3().use((event) => { event.res.headers.set("vary", prepared) })
            .use(defineContentMarkdownHandler(content))
            .all("/**", () => response)
          const result = await handler.request("https://example.com/blog/hello", { headers: { accept: "text/html" } })
          const fields = result.headers.get("vary")!.toLowerCase().split(/,\s*/)
          if (vary === "*" || prepared === "*") expect(fields).toEqual(["*"])
          else expect(new Set(fields)).toEqual(new Set([...vary.toLowerCase().split(/,\s*/), "cookie", "user-agent", "accept"]))
          expect(await result.text()).toBe("page")
        }
      }
    }
  })

  it("negotiates dotted page URLs for GET and HEAD while passing assets through", async () => {
    const content = await site({ markdown: true })
    await content.collection("posts").save("v1.0", { data: { title: "Version 1.0" }, body: "Version body." })
    await content.publish({ ids: ["v1.0"], collection: "posts" })
    await content.collection("articles").save("release", { data: { title: "Version 1.0", slug: "release.v1" }, body: "Version body." })
    await content.publish({ collection: "articles" })
    for (const path of ["/blog/v1.0", "/articles/release.v1"]) {
      for (const method of ["GET", "HEAD"]) {
        const response = await app(content).request(`https://example.com${path}`, { method, headers: { accept: "text/markdown" } })
        expect(response.status).toBe(200)
        expect(response.headers.get("vary")).toBe("User-Agent, Accept")
        expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
        expect(await response.text()).toBe(method === "HEAD" ? "" : "# Version 1.0\n\nVersion body.\n")
      }
      const browser = await app(content).request(`https://example.com${path}`, { headers: { accept: "text/html" } })
      expect(browser.headers.get("vary")).toBe("User-Agent, Accept")
    }
    const missing = app(content, () => new Response("gone", { status: 404 }))
    const response = await missing.request("https://example.com/blog/nope.1", { headers: { accept: "text/markdown" } })
    expect(await response.text()).toContain("# 404 Page Not Found")
    const asset = await app(content, () => new Response("body {}", { headers: { "content-type": "text/css" } }))
      .request("https://example.com/style.css", { headers: { accept: "text/markdown" } })
    expect(asset.headers.get("content-type")).toBe("text/css")
    expect(await asset.text()).toBe("body {}")
  })

  it("converts effective H3 404 responses and respects explicit response statuses", async () => {
    const content = await site({ markdown: true })
    const handlers = [
      (event: { res: { status?: number } }) => { event.res.status = 404; return "gone" },
      () => new HTTPResponse("gone", { status: 404 }),
      () => new HTTPError({ status: 404 }),
      (event: { res: { status?: number } }) => { event.res.status = 404; return new HTTPResponse("gone") },
    ]
    for (const handler of handlers) {
      const server = new H3().use(defineContentMarkdownHandler(content)).all("/**", handler)
      for (const path of ["/nope.md", "/nope"]) {
        for (const method of ["GET", "HEAD"]) {
          const response = await server.request(`https://example.com${path}`, { method, headers: { accept: "text/markdown" } })
          expect(response.status).toBe(404)
          expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
          expect(await response.text()).toBe(method === "HEAD" ? "" : renderContentMarkdownNotFound({ path, site: "https://example.com", links: [] }))
        }
      }
    }
    for (const result of [new Response("ok"), new HTTPResponse("ok", { status: 200 }), new Response("unavailable", { status: 503 })]) {
      const server = new H3().use(defineContentMarkdownHandler(content)).all("/**", (event) => {
        event.res.status = 404
        return result
      })
      const response = await server.request("https://example.com/nope.md")
      expect(response.status).toBe(result.status)
      expect(await response.text()).toBe(result.status === 503 ? "unavailable" : "ok")
    }
  })

  it("serves the copy at the page URL for Accept: text/markdown, and at the .md twin", async () => {
    const content = await site({ site: "https://example.com", markdown: true })
    const negotiated = await app(content).request("https://example.com/blog/hello", { headers: { accept: "text/markdown" } })
    expect(negotiated.status).toBe(200)
    expect(negotiated.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
    expect(negotiated.headers.get("vary")).toBe("User-Agent, Accept")
    expect(await negotiated.text()).toBe("# Hello\n\n> The first post.\n\nHello body.\n")
    const home = await app(content).request("https://example.com/", { headers: { accept: "text/markdown, text/html;q=0.9" } })
    expect(await home.text()).toMatch(/^# Home\n/)
    const twin = await app(content).request("https://example.com/blog/hello.md")
    expect(twin.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
    expect(await twin.text()).toBe("# Hello\n\n> The first post.\n\nHello body.\n")
  })

  it("keeps HTML for browsers and marks page responses with Vary", async () => {
    const content = await site({ site: "https://example.com", markdown: true })
    const browser = await app(content).request("https://example.com/blog/hello", { headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" } })
    expect(await browser.text()).toBe("page")
    expect(browser.headers.get("vary")).toBe("User-Agent, Accept")
    expect(await (await app(content).request("https://example.com/blog/draft", { headers: { accept: "text/markdown" } })).text()).toBe("page")
    expect(await (await app(content).request("https://example.com/logo.png", { headers: { accept: "text/markdown" } })).text()).toBe("page")
  })

  it("answers a missing page with the Markdown 404 body when the request asks for Markdown", async () => {
    const content = await site({ site: "https://example.com", markdown: true, sitemap: true, llms: true })
    const missing = app(content, () => {
      throw new HTTPError({ status: 404 })
    })
    const twin = await missing.request("https://example.com/blog/nope.md")
    expect(twin.status).toBe(404)
    expect(twin.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
    expect(twin.headers.get("cache-control")).toBe("no-cache")
    expect(await twin.text()).toBe(renderContentMarkdownNotFound({
      path: "/blog/nope.md",
      site: "https://example.com",
      links: [
        { title: "Sitemap (Markdown): every page on the site", href: "/sitemap.md" },
        { title: "llms.txt: index of the documentation for LLMs", href: "/llms.txt" },
        { title: "llms-full.txt: the full documentation as a single file", href: "/llms-full.txt" },
        { title: "Sitemap (XML)", href: "/sitemap.xml" },
      ],
    }))
    const negotiated = await missing.request("https://example.com/blog/draft", { headers: { accept: "text/markdown" } })
    expect(negotiated.status).toBe(404)
    expect(negotiated.headers.get("vary")).toBe("User-Agent, Accept")
    expect(await negotiated.text()).toContain("The page `/blog/draft` does not exist on https://example.com.")
    expect((await app(content, () => new Response("gone", { status: 404 })).request("https://example.com/x.md")).headers.get("content-type")).toBe("text/markdown; charset=utf-8")
    expect((await new H3().use(defineContentMarkdownHandler(content)).request("https://example.com/x.md")).headers.get("content-type")).toBe("text/markdown; charset=utf-8")
    const browser = await missing.request("https://example.com/blog/nope", { headers: { accept: "text/html" } })
    expect(browser.status).toBe(404)
    expect(browser.headers.get("content-type")).not.toContain("markdown")
  })

  it("answers a .md URL with the Markdown 404 when only an HTML fallback page matches it", async () => {
    const content = await site({ site: "https://example.com", markdown: true })
    const shells = [
      () => new Response("<!doctype html><div id=__nuxt></div>", { headers: { "content-type": "text/html;charset=utf-8" } }),
      (event: { res: { headers: Headers } }) => {
        event.res.headers.set("content-type", "text/html; charset=utf-8")
        return "<!doctype html><div id=__nuxt></div>"
      },
    ]
    for (const shell of shells) {
      const server = new H3().use(defineContentMarkdownHandler(content)).all("/**", shell)
      const copy = await server.request("https://example.com/docs/nope.md")
      expect(copy.status).toBe(404)
      expect(copy.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
      expect(await copy.text()).toContain("The page `/docs/nope.md` does not exist on https://example.com.")
      expect((await server.request("https://example.com/docs/nope", { headers: { accept: "text/markdown" } })).status).toBe(200)
    }
    const text = await app(content, () => new Response("# Notes", { headers: { "content-type": "text/markdown" } })).request("https://example.com/notes.md")
    expect(await text.text()).toBe("# Notes")
  })

  it("keeps app routes and their cache policy without loading unrouted Sources", async () => {
    let loads = 0
    const server = new H3()
    server.use(defineContentMarkdownHandler(() => {
      loads++
      return { seo: { markdown: true }, markdown: async () => null, hasPolicy: true, can: async ({ user }) => !!user }
    }, {
      routesOnly: true,
      render: request => server.fetch(request),
      user: request => request.headers.has("authorization") ? { id: "reader" } : null,
    }))
    server.get("/guide.md", () => new Response("# Guide", { headers: { "content-type": "text/markdown" } }))
    server.get("/guide", () => new Response("<p>Guide</p>", { headers: { "content-type": "text/html", "cache-control": "private, no-store", vary: "Origin" } }))
    server.get("/health", () => Response.json({ ok: true }))
    for (const path of ["/guide", "/health", "/missing"]) {
      const response = await server.request(path, { headers: { "user-agent": "Browser" } })
      expect(response.status).toBe(path === "/missing" ? 404 : 200)
      expect(response.headers.get("vary")).toContain("User-Agent, Accept")
      expect(response.headers.has("link")).toBe(false)
      if (path === "/guide") {
        expect(response.headers.get("vary")).toContain("Origin")
        expect(response.headers.get("cache-control")).toBe("private, no-store")
        expect(await response.text()).toBe("<p>Guide</p>")
      }
    }
    expect(loads).toBe(0)
    const denied = await server.request("/guide", { headers: { accept: "text/markdown" } })
    expect(denied.status).toBe(401)
    expect(denied.headers.get("cache-control")).toBe("private, no-store")
    const copy = await server.request("/guide", { headers: { "user-agent": "GPTBot", authorization: "reader" } })
    expect(await copy.text()).toBe("# Guide")
    expect(copy.headers.get("cache-control")).toBe("private, no-store")
    expect(loads).toBe(2)
  })

  it("loads Content to check copies for downstream responses", async () => {
    const content = await site({ site: "https://example.com", markdown: true })
    let loads = 0
    const lazy = app(() => {
      loads++
      return content
    }, () => new Response("body {}", { headers: { "content-type": "text/css" } }))
    expect(await (await lazy.request("https://example.com/style.css")).text()).toBe("body {}")
    expect(await (await lazy.request("https://example.com/blog/hello", { headers: { accept: "text/html" } })).text()).toBe("body {}")
    expect(loads).toBe(2)
    expect(await (await lazy.request("https://example.com/blog/hello.md")).text()).toMatch(/^# Hello\n/)
    expect(loads).toBe(3)
    expect((await app(() => {
      loads++
      return content
    }).request("https://example.com/blog/hello")).headers.get("link")).toContain("</blog/hello.md>")
    expect(loads).toBe(4)
  })

  it("links the copy from an HTML page that has one", async () => {
    const content = await site({ site: "https://example.com", markdown: true })
    const html = (body = "<p>page</p>", status = 200) => () => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } })
    const page = await app(content, html()).request("https://example.com/blog/hello", { headers: { accept: "text/html" } })
    expect(page.headers.get("link")).toBe("</blog/hello.md>; rel=\"alternate\"; type=\"text/markdown\"")
    expect(page.headers.get("vary")).toBe("User-Agent, Accept")
    expect((await app(content, html()).request("https://example.com/", { method: "HEAD" })).headers.get("link")).toBe("</index.md>; rel=\"alternate\"; type=\"text/markdown\"")
    const plain = await app(content, html()).request("https://example.com/blog/draft")
    expect(plain.headers.get("link")).toBeNull()
    expect(plain.headers.get("vary")).toBeNull()
    const missing = await app(content, html("<p>gone</p>", 404)).request("https://example.com/blog/nope")
    expect(missing.headers.get("link")).toBeNull()
    expect(missing.headers.get("vary")).toBe("User-Agent, Accept")
    const linked = await app(content, () => new Response("<p>page</p>", { headers: { "content-type": "text/html", link: "</style.css>; rel=preload; as=style" } }))
      .request("https://example.com/blog/hello")
    expect(linked.headers.get("link")).toBe("</style.css>; rel=preload; as=style, </blog/hello.md>; rel=\"alternate\"; type=\"text/markdown\"")
  })

  it("varies every representation at copy-backed URLs, but leaves unrelated responses alone", async () => {
    const content = await site({ site: "https://example.com", markdown: true })
    for (const response of [Response.json({ ok: true }), new Response("body {}", { headers: { "content-type": "text/css" } }), new Response(null, { status: 302, headers: { location: "/blog/hello" } })]) {
      for (const path of ["/blog/hello", "/unrelated"]) {
        const handler = app(content, () => response.clone())
        const result = await handler.request(`https://example.com${path}`, { headers: { accept: "application/json" } })
        expect(result.headers.get("vary")).toBe(path === "/blog/hello" ? "User-Agent, Accept" : null)
        expect(result.headers.get("link")).toBeNull()
        const markdown = await handler.request(`https://example.com${path}`, { headers: { accept: "text/markdown" } })
        expect(markdown.headers.get("vary")).toBe(path === "/blog/hello" ? "User-Agent, Accept" : null)
        if (path === "/blog/hello") expect(await markdown.text()).toMatch(/^# Hello\n/)
        else expect(await markdown.text()).toBe(await response.clone().text())
      }
    }
  })

  it("varies unmatched browser and Markdown 404s", async () => {
    const content = await site({ markdown: true })
    const handler = new H3().use(defineContentMarkdownHandler(content))
    for (const accept of ["text/html", "text/markdown"]) {
      const result = await handler.request("https://example.com/missing", { headers: { accept } })
      expect(result.status).toBe(404)
      expect(result.headers.get("vary")).toBe("User-Agent, Accept")
      expect(result.headers.get("content-type")?.includes("text/markdown")).toBe(accept === "text/markdown")
    }
  })

  it("names the copy and revalidates it with an ETag", async () => {
    const content = await site({ site: "https://example.com", markdown: { prefix: "/raw" } })
    for (const [path, accept, location] of [["/blog/hello.md", "*/*", "/blog/hello.md"], ["/raw/blog/hello.md", "*/*", "/raw/blog/hello.md"], ["/blog/hello", "text/markdown", "/blog/hello.md"], ["/blog/hello.md?v=2", "*/*", "/blog/hello.md?v=2"], ["/blog/hello?v=2", "text/markdown", "/blog/hello.md?v=2"]] as const) {
      const first = await app(content).request(`https://example.com${path}`, { headers: { accept } })
      expect(first.status).toBe(200)
      expect(first.headers.get("content-location")).toBe(location)
      const etag = first.headers.get("etag")
      expect(etag).toMatch(/^"[\w-]+"$/)
      const again = await app(content).request(`https://example.com${path}`, { headers: { accept, "if-none-match": `W/"other", ${etag}` } })
      expect(again.status).toBe(304)
      expect(again.headers.get("etag")).toBe(etag)
      expect(await again.text()).toBe("")
      const changed = await app(content).request(`https://example.com${path}`, { headers: { accept, "if-none-match": "\"other\"" } })
      expect(changed.status).toBe(200)
    }
    const head = await app(content).request("https://example.com/blog/hello.md", { method: "HEAD" })
    expect(head.headers.get("etag")).toBe((await app(content).request("https://example.com/blog/hello.md")).headers.get("etag"))
  })

  describe("app pages with pages: true", () => {
    const layout = (title: string, main: string) => `<!doctype html><html><head><title>${title} &amp; more</title><script>var x = "<main>no</main>"</script></head><body><header><nav><a href="/">Home</a> <a href="/blog">Blog</a></nav></header><main>${main}<div hidden>Hidden text</div><button>Copy</button></main><footer>Footer text</footer></body></html>`
    const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { "content-type": "text/html; charset=utf-8", ...init.headers } })
    let renders = 0
    function pages(content: Parameters<typeof defineContentMarkdownHandler>[0]) {
      const server: H3 = new H3()
      server.use(defineContentMarkdownHandler(content, {
        render: (request) => {
          renders++
          return server.fetch(request)
        },
      }))
      server.get("/about-app", event => html(layout("About the app", `<h1>About the app</h1><p>Read <a href="/blog/hello">the blog</a>.</p><p>Cookie: ${event.req.headers.get("cookie") ?? "none"}</p>`), { headers: { "set-cookie": "seen=1; Path=/", vary: "Cookie, Accept" } }))
      server.get("/untitled", () => html(layout("Untitled page", "<p>No heading here.</p>")))
      server.get("/secret", () => html(layout("Secret", "<h1>Secret</h1>"), { headers: { "x-robots-tag": "noindex" } }))
      server.get("/meta-secret", () => html(`<html><head><meta name="robots" content="noindex, nofollow"></head><body><main><h1>Meta</h1></main></body></html>`))
      server.get("/private", () => new Response(null, { status: 302, headers: { location: "/login" } }))
      server.get("/api/data", () => Response.json({ ok: true }))
      server.get("/blog/hello", () => html(layout("Hello", "<h1>Hello from HTML</h1>")))
      server.get("/sitemap.md", () => new Response("# Real route\n", { headers: { "content-type": "text/markdown" } }))
      server.all("/**", () => html(layout("Not found", "<h1>Not found</h1>"), { status: 404 }))
      return server
    }

    it("converts the HTML of an app page that is not a Content document", async () => {
      const content = await site({ site: "https://example.com", markdown: { pages: true } })
      const app = pages(content)
      const expected = "# About the app\n\nRead [the blog](https://example.com/blog/hello).\n\nCookie: none\n"
      const twin = await app.request("https://example.com/about-app.md")
      expect(twin.status).toBe(200)
      expect(twin.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
      expect(await twin.text()).toBe(expected)
      expect(twin.headers.get("content-location")).toBe("/about-app.md")
      expect(twin.headers.get("link")).toBe("<https://example.com/about-app>; rel=\"canonical\"")
      expect(twin.headers.get("vary")).toBe("Cookie")
      expect(twin.headers.get("cache-control")).toBe("private, no-store")
      expect(twin.headers.getSetCookie()).toEqual(["seen=1; Path=/"])
      expect(twin.headers.get("etag")).toMatch(/^"\w+"$/)
      expect((await app.request("https://example.com/about-app.md", { headers: { "if-none-match": twin.headers.get("etag")! } })).status).toBe(304)
      const negotiated = await app.request("https://example.com/about-app", { headers: { accept: "text/markdown" } })
      expect(await negotiated.text()).toBe(expected)
      expect(negotiated.headers.get("vary")).toBe("Cookie, User-Agent, Accept")
      expect(negotiated.headers.get("content-location")).toBe("/about-app.md")
      const signedIn = await app.request("https://example.com/about-app.md", { headers: { cookie: "session=abc" } })
      expect(await signedIn.text()).toContain("Cookie: session=abc")
      expect(signedIn.headers.get("cache-control")).toBe("private, no-store")
      const linked = new H3().use((event) => { event.res.headers.set("link", "</llms.txt>; rel=\"describedby\"") }).use(app)
      expect((await linked.request("https://example.com/about-app", { headers: { accept: "text/markdown" } })).headers.get("link"))
        .toBe("</llms.txt>; rel=\"describedby\", <https://example.com/about-app>; rel=\"canonical\"")
      renders = 0
      expect(await (await app.request("https://example.com/sitemap.md")).text()).toBe("# Real route\n")
      expect(renders).toBe(0)
      expect(await (await app.request("https://example.com/untitled.md")).text()).toBe("# Untitled page & more\n\nNo heading here.\n")
      const exact = await app.request("https://example.com/blog/hello.md")
      expect(await exact.text()).toBe("# Hello\n\n> The first post.\n\nHello body.\n")
      expect(exact.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate")
      const page = await app.request("https://example.com/about-app", { headers: { accept: "text/html" } })
      expect(page.headers.get("link")).toBe("</about-app.md>; rel=\"alternate\"; type=\"text/markdown\"")
      expect(page.headers.get("vary")).toBe("Cookie, Accept, User-Agent")
    })

    it("resolves links against nested page URLs, including trailing slashes", async () => {
      const content = await site({ site: "https://example.com/portal", markdown: { pages: true } })
      for (const path of ["/guide/start", "/guide/start/"]) {
        const app: H3 = new H3().use(defineContentMarkdownHandler(content, { render: request => app.fetch(request) }))
        app.get(path, () => html('<main><a href="next">Next</a><img src="images/a.png"><a href="/root">Root</a></main>'))
        for (const [url, headers] of [[path, { accept: "text/markdown" }], [`${path}.md`, {}]] as const) {
          const body = await (await app.request(`https://example.com${url}`, { headers })).text()
          const base = path.endsWith("/") ? "/guide/start/" : "/guide/"
          expect(body).toContain(`https://example.com${base}next`)
          expect(body).toContain(`https://example.com${base}images/a.png`)
          expect(body).toContain("https://example.com/root")
        }
      }
    })

    it("converts app pages when a .md URL matches an HTML shell", async () => {
      const content = await site({ site: "https://example.com", markdown: { pages: true } })
      const app: H3 = new H3().use(defineContentMarkdownHandler(content, { render: request => app.fetch(request) }))
      app.get("/about", () => html("<main>About the app</main>"))
      app.all("/**", (event) => {
        event.res.headers.set("content-type", "text/html")
        event.res.headers.set("cache-control", "public, max-age=600")
        return "<!doctype html><div id=__nuxt></div>"
      })
      const response = await app.request("https://example.com/about.md", { headers: { cookie: "session=abc" } })
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
      expect(response.headers.get("cache-control")).toBe("private, no-store")
      expect(await response.text()).toBe("About the app\n")
    })

    it.each([false, true])("discards prepared failed-route headers (throws: %s)", async (throws) => {
      const content = await site({ site: "https://example.com", markdown: { pages: true } })
      const app: H3 = new H3()
        .use((event) => { event.res.headers.set("x-earlier", "preserved") })
        .use(defineContentMarkdownHandler(content, { render: request => app.fetch(request) }))
      app.get("/about", () => html("<main>Personal page</main>"))
      app.all("/**", (event) => {
        event.res.status = 404
        event.res.headers.set("content-type", "text/html")
        event.res.headers.set("cache-control", "public, max-age=600")
        if (throws) throw Object.assign(new Error("Missing"), { status: 404 })
        return "Missing"
      })
      const response = await app.request("https://example.com/about.md", { headers: { cookie: "session=abc" } })
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
      expect(response.headers.get("cache-control")).toBe("private, no-store")
      expect(response.headers.get("x-earlier")).toBe("preserved")
    })

    it("does not convert noindex pages, errors, redirects, or other content", async () => {
      const content = await site({ site: "https://example.com", markdown: { prefix: "/raw", pages: true } })
      const app = pages(content)
      expect(await (await app.request("https://example.com/raw/about-app.md")).text()).toMatch(/^# About the app\n/)
      const meta = await app.request("https://example.com/meta-secret.md")
      expect(meta.headers.get("x-robots-tag")).toBe("noindex, nofollow")
      expect(await meta.text()).toBe("# Meta\n")
      for (const path of ["/secret", "/api/data", "/nope"]) {
        const twin = await app.request(`https://example.com${path}.md`)
        expect(twin.status).toBe(404)
        expect(await twin.text()).toContain("# 404 Page Not Found")
      }
      const secret = await app.request("https://example.com/secret", { headers: { accept: "text/markdown" } })
      expect(secret.headers.get("content-type")).toContain("text/html")
      expect(secret.headers.get("x-robots-tag")).toBe("noindex")
      expect((await app.request("https://example.com/secret")).headers.get("link")).toBeNull()
      expect(await (await app.request("https://example.com/api/data", { headers: { accept: "text/markdown" } })).json()).toEqual({ ok: true })
      for (const path of ["/private.md", "/private"]) {
        const redirect = await app.request(`https://example.com${path}`, { headers: { accept: "text/markdown" }, redirect: "manual" })
        expect(redirect.status).toBe(302)
        expect(redirect.headers.get("location")).toBe("/login")
      }
      const missing = await app.request("https://example.com/nope", { headers: { accept: "text/markdown" } })
      expect(missing.status).toBe(404)
      expect(missing.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
    })

    it.each([
      ["unquoted attributes", "<meta name=robots content=noindex>", "noindex"],
      ["a quoted greater-than sign", `<meta data-note="a > b" name="robots" content="noindex">`, "noindex"],
      ["lookalike data attributes", `<meta data-name="robots" data-content="noindex">`, null],
      ["a comment marker in a script", `<script>const marker = "<!--";</script><meta name=robots content=noindex>`, "noindex"],
      ["a comment marker in another tag", `<link rel="alternate" title="<!--" href="/feed"><meta name=robots content=noindex>`, "noindex"],
      ["a commented-out meta tag", "<!--<meta name=robots content=noindex>-->", null],
      ["a meta tag inside an attribute", `<link title='<meta name="robots" content="noindex">'>`, null],
      ["a slash in an unquoted name", "<meta content=noindex name=robots/>", null],
      ["a slash in unquoted content", "<meta name=robots content=noindex/>", "noindex/"],
      ["duplicate attributes", "<META NAME=ROBOTS name=other CONTENT=noindex content=index>", "noindex"],
      ["an encoded line break in content", '<meta name=robots content="noindex,&#10;follow">', "noindex, follow"],
    ])("copies robots directives with %s", async (_label, head, expected) => {
      const content = await site({ site: "https://example.com", markdown: { pages: true } })
      const app: H3 = new H3().use(defineContentMarkdownHandler(content, { render: request => app.fetch(request) }))
      app.get("/page", () => html(`<html><head>${head}</head><body><main><h1>Page</h1></main></body></html>`))

      const response = await app.request("https://example.com/page.md")
      expect(response.status).toBe(200)
      expect(response.headers.get("x-robots-tag")).toBe(expected)
    })

    it("converts nothing without pages: true", async () => {
      const content = await site({ site: "https://example.com", markdown: true })
      const app = pages(content)
      renders = 0
      expect((await app.request("https://example.com/about-app.md")).status).toBe(404)
      expect(await (await app.request("https://example.com/about-app", { headers: { accept: "text/markdown" } })).text()).toContain("<h1>About the app</h1>")
      expect((await app.request("https://example.com/about-app")).headers.get("link")).toBeNull()
      expect(renders).toBe(1)
      expect(() => defineContent({ seo: { markdown: { pages: "yes" as unknown as boolean } }, logger: false })).toThrow(/pages must be true or false/)
    })
  })

  describe("app routes that serve their own copy", () => {
    const shell = () => new Response("<!doctype html><html><head><title>Launch plan</title></head><body><main><div id=\"viewer\"></div></main></body></html>", { headers: { "content-type": "text/html; charset=utf-8" } })
    let renders = 0
    function docs(content: Parameters<typeof defineContentMarkdownHandler>[0]) {
      const server: H3 = new H3()
      server.use(defineContentMarkdownHandler(content, {
        render: (request) => {
          renders++
          return server.fetch(request)
        },
      }))
      server.get("/d/launch-plan", shell)
      server.get("/blog/hello", shell)
      server.get("/d/launch-plan.md", event => new Response(`# Launch plan\n\nShip on Monday. Reader: ${event.req.headers.get("cookie") ?? "none"}\n`, {
        headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "private, no-store", "vary": "Cookie", "x-robots-tag": "noindex, nofollow", "set-cookie": "seen=1; Path=/" },
      }))
      server.get("/d/old-plan", shell)
      server.get("/d/old-plan.md", () => new Response("<p>Not Markdown</p>", { headers: { "content-type": "text/html" } }))
      server.all("/**", () => new Response("<h1>Not found</h1>", { status: 404, headers: { "content-type": "text/html" } }))
      return server
    }

    it("serves the route's copy for Accept: text/markdown and keeps the .md answer of the route", async () => {
      for (const markdown of [true, { pages: true }] as const) {
        const app = new H3().use((event) => {
          if (event.url.pathname !== "/d/launch-plan") return
          event.res.headers.set("cache-control", "public, max-age=600")
          event.res.headers.set("x-robots-tag", "index, follow")
        }).use(docs(await site({ site: "https://example.com", markdown })))
        renders = 0
        const response = await app.request("https://example.com/d/launch-plan", { headers: { accept: "text/markdown", cookie: "session=abc", "if-none-match": "\"old\"" } })
        expect(response.status).toBe(200)
        expect(await response.text()).toBe("# Launch plan\n\nShip on Monday. Reader: session=abc\n")
        expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
        expect(response.headers.get("content-location")).toBe("/d/launch-plan.md")
        expect(response.headers.get("cache-control")).toBe("private, no-store")
        expect(response.headers.get("vary")).toBe("Cookie, User-Agent, Accept")
        expect(response.headers.get("x-robots-tag")).toBe("index, follow, noindex, nofollow")
        expect(response.headers.getSetCookie()).toEqual(["seen=1; Path=/"])
        expect(response.headers.get("link")).toBe("<https://example.com/d/launch-plan>; rel=\"canonical\"")
        expect(renders).toBe(1)
        const etag = response.headers.get("etag")!
        const fresh = await app.request("https://example.com/d/launch-plan", { headers: { accept: "text/markdown", cookie: "session=abc", "if-none-match": etag } })
        expect(fresh.status).toBe(304)
        expect(fresh.headers.get("cache-control")).toBe("private, no-store")
        expect(fresh.headers.get("vary")).toBe("Cookie, User-Agent, Accept")
        const direct = await app.request("https://example.com/d/launch-plan.md")
        expect(await direct.text()).toBe("# Launch plan\n\nShip on Monday. Reader: none\n")
        expect(direct.headers.get("x-robots-tag")).toBe("noindex, nofollow")
      }
    })

    it("keeps the page when the .md route answers with something other than Markdown", async () => {
      const app = docs(await site({ site: "https://example.com", markdown: true }))
      const response = await app.request("https://example.com/d/old-plan", { headers: { accept: "text/markdown" } })
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8")
      expect(response.headers.get("vary")).toBe("User-Agent, Accept")
    })

    it("gives AI fetchers the copy by User-Agent", async () => {
      const app = docs(await site({ site: "https://example.com", markdown: true }))
      const claude = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)"
      renders = 0
      for (const path of ["/d/launch-plan", "/blog/hello", "/d/nope"]) {
        const browser = await app.request(`https://example.com${path}`, { headers: { accept: "text/html", "user-agent": "Mozilla/5.0" } })
        expect(browser.headers.get("content-type")).toMatch(/^text\/html/)
        expect(browser.headers.get("vary")).toBe("User-Agent, Accept")
      }
      expect(renders).toBe(0)
      const fetched = await app.request("https://example.com/d/launch-plan", { headers: { accept: "text/html, */*", "user-agent": claude } })
      expect(await fetched.text()).toMatch(/^# Launch plan/)
      expect(fetched.headers.get("vary")).toBe("Cookie, User-Agent, Accept")
      expect(await (await app.request("https://example.com/blog/hello", { headers: { "user-agent": "GPTBot/1.2" } })).text()).toBe("# Hello\n\n> The first post.\n\nHello body.\n")
      const missing = await app.request("https://example.com/d/nope", { headers: { "user-agent": "PerplexityBot/1.0" } })
      expect(missing.status).toBe(404)
      expect(missing.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
    })

    it("converts pages for AI fetchers without asking itself again", async () => {
      const content = await site({ site: "https://example.com", markdown: { pages: true } })
      const app: H3 = new H3().use(defineContentMarkdownHandler(content, { render: request => app.fetch(request) }))
      app.get("/pricing", () => new Response("<main><h1>Pricing</h1><p>Free for one team.</p></main>", { headers: { "content-type": "text/html" } }))
      const response = await app.request("https://example.com/pricing", { headers: { "user-agent": "ChatGPT-User/1.0" } })
      expect(await response.text()).toBe("# Pricing\n\nFree for one team.\n")
    })

    it("reads the User-Agent list from userAgents", async () => {
      const off = docs(await site({ site: "https://example.com", markdown: { userAgents: [] } }))
      const page = await off.request("https://example.com/d/launch-plan", { headers: { "user-agent": "ClaudeBot/1.0" } })
      expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8")
      expect(page.headers.get("vary")).toBe("Accept")
      const copy = await off.request("https://example.com/d/launch-plan", { headers: { accept: "text/markdown" } })
      expect(copy.headers.get("vary")).toBe("Cookie, Accept")
      const own = docs(await site({ site: "https://example.com", markdown: { userAgents: ["ReadingAgent"] } }))
      expect(await (await own.request("https://example.com/d/launch-plan", { headers: { "user-agent": "readingagent/2" } })).text()).toMatch(/^# Launch plan/)
      expect((await own.request("https://example.com/d/launch-plan", { headers: { "user-agent": "ClaudeBot/1.0" } })).headers.get("content-type")).toBe("text/html; charset=utf-8")
      expect(() => defineContent({ seo: { markdown: { userAgents: "ClaudeBot" as unknown as string[] } }, logger: false })).toThrow(/userAgents must be a list/)
    })

    it("ignores the render header without the server's value", async () => {
      const app = docs(await site({ site: "https://example.com", markdown: true }))
      const response = await app.request("https://example.com/d/launch-plan", { headers: { accept: "text/markdown", "x-vitehub-markdown-render": "guess" } })
      expect(await response.text()).toMatch(/^# Launch plan/)
    })
  })

  it("reads Accept quality values", () => {
    expect(acceptsMarkdown("text/markdown")).toBe(true)
    expect(acceptsMarkdown("text/markdown;q=0.5, text/html")).toBe(false)
    expect(acceptsMarkdown("text/html;q=0.5, text/markdown")).toBe(true)
    expect(acceptsMarkdown("text/*")).toBe(false)
    expect(acceptsMarkdown("text/plain, text/markdown;q=0.1")).toBe(true)
    expect(acceptsMarkdown("*/*")).toBe(false)
    expect(acceptsMarkdown(null)).toBe(false)
  })

  it("lets the first listed type win when Markdown and HTML have the same quality", () => {
    expect(acceptsMarkdown("text/html, text/markdown")).toBe(false)
    expect(acceptsMarkdown("text/html;q=0.8, text/markdown;q=0.8")).toBe(false)
    expect(acceptsMarkdown("text/markdown;q=0.8, text/html;q=0.8")).toBe(true)
    expect(acceptsMarkdown("text/*, text/markdown")).toBe(true)
    expect(acceptsMarkdown("text/html, text/*, text/markdown")).toBe(false)
    expect(acceptsMarkdown("text/html;q=0, text/markdown;q=0, text/*")).toBe(false)
  })

  it("skips a range whose parameters the UTF-8 page and copy do not have", async () => {
    expect(acceptsMarkdown("text/html; charset=iso-8859-1, text/markdown")).toBe(true)
    expect(acceptsMarkdown("text/html; charset=utf-8;q=0, text/html, text/markdown")).toBe(true)
    expect(acceptsMarkdown("text/html; charset=UTF-8, text/markdown")).toBe(false)
    expect(acceptsMarkdown("text/markdown; charset=iso-8859-1, text/html")).toBe(false)
    expect(acceptsMarkdown("text/markdown, text/html; charset=utf-8")).toBe(true)
    const content = await site({ site: "https://example.com", markdown: true })
    for (const [accept, markdown] of [["text/html; charset=iso-8859-1, text/markdown", true], ["text/html; charset=utf-8;q=0, text/html, text/markdown", true], ["text/html, text/markdown", false]] as const) {
      const response = await app(content).request("https://example.com/blog/hello", { headers: { accept } })
      expect(response.headers.get("content-type")?.startsWith("text/markdown"), accept).toBe(markdown)
    }
  })
})

describe("parity with @vite-hub/docs", () => {
  it("renders the Markdown 404 body byte for byte", async () => {
    const links = [
      ["API catalog: every service document this site publishes", "/.well-known/api-catalog"],
      ["Sitemap (Markdown): every page on the site", "/sitemap.md"],
      ["MCP server card: MCP endpoint at https://vitehub.dev/mcp", "/.well-known/mcp/server-card.json"],
      ["MCP endpoint (streamable HTTP)", "/mcp"],
      ["llms.txt: index of the documentation for LLMs", "/llms.txt"],
      ["llms-full.txt: the full documentation as a single file", "/llms-full.txt"],
      ["Agent skills index: every skill published by this site", "/.well-known/skills/index.json"],
      ["Agent skill: code-review", "/.well-known/skills/code-review/SKILL.md"],
      ["Agent skill: resolving-merge-conflicts", "/.well-known/skills/resolving-merge-conflicts/SKILL.md"],
      ["Agent skill: vitehub", "/.well-known/skills/vitehub/SKILL.md"],
      ["OpenAPI document: every route this site serves to agents", "/openapi.json"],
      ["Sitemap (XML)", "/sitemap.xml"],
    ].map(([title, href]) => ({ title: title!, href: href! }))
    expect(renderContentMarkdownNotFound({ path: "/raw/docs/nope.md", site: "https://vitehub.dev", links })).toBe(await fixture("not-found.md"))
  })

  it("renders the sitemap.md head and sections byte for byte", async () => {
    const page = (path: string, title: string) => ({ path, title, href: `https://vitehub.dev/raw${path}.md` })
    expect(renderContentSitemapMarkdown({
      title: "ViteHub",
      host: "vitehub.dev",
      pages: [
        page("/docs", "ViteHub documentation"),
        page("/about", "About ViteHub"),
        page("/contact", "Contact ViteHub"),
        page("/privacy", "ViteHub privacy"),
        page("/docs/agents", "Agents"),
        page("/docs/agents/actors", "Agent Actors"),
        page("/docs/agents/agent-definitions", "Agent Definitions"),
        page("/docs/agents/agent-drivers", "Agent Drivers"),
        page("/docs/agents/agent-presets", "Reuse Agent Definitions"),
      ],
    })).toBe(await fixture("sitemap-head.md"))
  })

  it("renders llms.txt sections and links byte for byte", async () => {
    const expected = (await fixture("llms-head.txt")).replace(/\n$/, "")
    const blocks = expected.split("\n\n")
    const [description, ...details] = blocks.slice(1, blocks.indexOf("## Overview"))
    const sectionText = blocks[blocks.indexOf("## When to use ViteHub") + 1]!
    const links = blocks.at(-1)!.split("\n").map((line) => {
      const [, title, href, linkDescription] = /^- \[(.+?)\]\((.+?)\): (.+)$/.exec(line)!
      return { title: title!, href: href!, description: linkDescription! }
    })
    expect(renderContentLlms({
      title: "ViteHub",
      description: description!.replace(/^> /, ""),
      details: details.join("\n\n"),
      sections: [
        { title: "Overview", links: [{ title: "ViteHub", href: "https://vitehub.dev/raw/index.md" }] },
        { title: "Documentation Sets", links: [{ title: "ViteHub", href: "https://vitehub.dev/llms-full.txt", description: "Portable Agents for Vite, built on Server Primitives." }] },
        { title: "When to use ViteHub", description: sectionText, links },
      ],
    })).toBe(expected)
  })
})
