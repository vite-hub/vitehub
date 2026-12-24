import { H3 } from "h3"
import { parseMarkdown } from "comark"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { contentBlockMarks, contentSourcePathAttribute } from "../src/block-marks.ts"
import { documents } from "../src/collections.ts"
import { contentPreviewFrameParameter, defineContent, defineContentPreviewPlugin, renderContentHtml } from "../src/index.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function pathsOf(markdown: string): Promise<Array<[string, string | undefined]>> {
  const found: Array<[string, string | undefined]> = []
  const walk = (nodes: readonly unknown[]) => {
    for (const node of nodes) {
      if (!Array.isArray(node) || typeof node[0] !== "string") continue
      const path = Reflect.get(node[1], contentSourcePathAttribute)
      if (path !== undefined) found.push([node[0], String(path)])
      walk(node.slice(2))
    }
  }
  walk((await parseMarkdown(markdown, { plugins: [contentBlockMarks] })).nodes)
  return found
}

describe("content block marks", () => {
  it("names each block by its index among the blocks of its parent", async () => {
    const markdown = [
      "# Title",
      "Intro with **bold** words.",
      "- one\n- two\n  - nested\n- three",
      "> A quote.\n>\n> Second line.",
      "```ts\nconst a = 1\n```",
      "1. first\n\n   Loose item.\n2. second",
    ].join("\n\n")
    expect(await pathsOf(markdown)).toEqual([
      ["h1", "0"],
      ["p", "1"],
      ["ul", "2"],
      ["li", "2.0"],
      ["li", "2.1"],
      ["ul", "2.1.1"],
      ["li", "2.1.1.0"],
      ["li", "2.2"],
      ["blockquote", "3"],
      ["p", "3.0"],
      ["p", "3.1"],
      ["pre", "4"],
      ["ol", "5"],
      ["li", "5.0"],
      ["p", "5.0.0"],
      ["p", "5.0.1"],
      ["li", "5.1"],
    ])
  })

  it("leaves a document that no plugin marked as it was", async () => {
    expect(await pathsOf("# Title")).toEqual([["h1", "0"]])
    expect(JSON.stringify((await parseMarkdown("# Title\n\nBody.")).nodes)).not.toContain(contentSourcePathAttribute)
  })
})

describe("content block marks in a preview frame", { timeout: 30_000 }, () => {
  it("marks the rendered body of a preview frame, and only there", async () => {
    vi.stubEnv("VITEHUB_CONTENT_KEY", Buffer.alloc(32, 7).toString("base64"))
    const content = defineContent({
      workspace: await historyWorkspace(cleanup),
      collections: { posts: documents({ path: "posts/**/*.md", fields: { title: z.string() } }) },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const posts = content.collection("posts")
    await posts.save("hello", { data: { title: "Hello" }, body: "# Published\n\nOne paragraph." })
    await content.publish()
    await posts.save("hello", { data: { title: "Hello" }, body: "# Stored draft\n\n- stored item" })

    const app = new H3().get("/blog/hello", async () => {
      const post = await posts.get("hello")
      return new Response(post ? await renderContentHtml(post) : "", { headers: { "content-type": "text/html" } })
    })
    const nitroApp = { fetch: (request: Request) => app.fetch(request) }
    defineContentPreviewPlugin(content)(nitroApp)
    const { token } = await content.preview.sign({ collection: "posts", id: "hello", maxAge: 120 })
    const frame = (document?: { body: string }) => nitroApp.fetch(new Request(`https://site.test/blog/hello?${contentPreviewFrameParameter}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin", origin: "https://site.test" },
      body: new URLSearchParams({ [contentPreviewFrameParameter]: JSON.stringify({ token, ...document && { document: { collection: "posts", id: "hello", data: { title: "Hello" }, ...document } } }) }),
    }))

    const typed = await (await frame({ body: "# Typed\n\nFirst.\n\n- a\n- b" })).text()
    expect(typed).toContain('<h1 id="typed" data-source-path="0"')
    expect(typed).toContain('<p data-source-path="1"')
    expect(typed).toContain('<ul data-source-path="2"')
    expect(typed).toContain('<li data-source-path="2.1"')
    expect(await (await frame()).text()).toContain('<li data-source-path="1.0"')

    const published = await nitroApp.fetch(new Request("https://site.test/blog/hello"))
    expect(await published.text()).not.toContain(contentSourcePathAttribute)
    const cookie = (await content.preview.enable(new Request("https://site.test/_vitehub"))).setCookie.split(";", 1)[0]!
    const draft = await (await nitroApp.fetch(new Request("https://site.test/blog/hello", { headers: { cookie } }))).text()
    expect(draft).toContain("Stored draft")
    expect(draft).not.toContain(contentSourcePathAttribute)
  })
})
