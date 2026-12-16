import { expect } from "vitest"

import { selectedMode } from "../templates.ts"

import type { Flow } from "../flows.ts"

export const cms: Record<string, Flow> = {
  async cms(app) {
    const response = await app.fetch("/admin", { redirect: "manual" })
    expect(response.status).toBe(302)
    const editor = selectedMode === "dev" ? "/_vitehub/console/content" : "/_vitehub/content"
    expect(new URL(response.headers.get("location")!, app.origin).href).toBe(app.origin + editor)
  },

  async content(app) {
    const post = await app.fetch("/posts/crossing")
    expect(post.status).toBe(200)
    expect(await post.text()).toContain("The wind had fallen overnight.")
    expect(await (await app.fetch("/rss.xml")).text()).toContain("The crossing")
    expect(await (await app.fetch("/sitemap.xml")).text()).toContain("/pages/about")
  },

  async comments(app) {
    const page = "/posts/crossing"
    const comment = (body: string, field: string) => app.fetch("/_vitehub/comments/threads", {
      method: "POST",
      headers: { "content-type": "application/json", origin: app.origin },
      body: JSON.stringify({ page, body, anchor: { kind: "element", selector: "h1", field, x: 100, y: 200 } }),
    })
    const title = "posts:crossing#title"
    if (selectedMode !== "dev") {
      expect((await comment("Title: Untrusted", title)).status).toBe(403)
      return
    }
    expect(await (await app.fetch(`${page}?vitehub`)).text()).toContain("/_vitehub/page/assets/loader.js")
    const note = await comment("I like this title", title)
    expect(await note.json()).toMatchObject({ data: { messages: [{ body: "I like this title" }] } })
    const mismatch = await comment("Title: Wrong post", "posts:keeper#title")
    expect(await mismatch.json()).toMatchObject({ data: { messages: [{ body: "Title: Wrong post" }] } })
    const edited = await comment("Title: Against the tide", title)
    expect(await edited.json()).toMatchObject({ data: { messages: [
      { body: "Title: Against the tide" },
      { author: { id: "headline" }, body: expect.stringContaining("Draft saved") },
    ] } })
    const published = await app.fetch("/api/content/get/posts/crossing")
    expect(await published.json()).toMatchObject({ data: { title: "The crossing" } })
  },

  async database(app) {
    const journal = await app.fetch("/api/journal")
    expect(journal.status).toBe(200)
    expect(await journal.json()).toMatchObject({
      home: { data: { title: "Notes from the coast" } },
      posts: [{ id: "crossing" }, { id: "islands" }, { id: "keeper" }],
    })
  },

  async workspace(app) {
    const article = await app.fetch("/api/content/get/posts/crossing")
    expect(article.status).toBe(200)
    expect(await article.json()).toMatchObject({ data: { title: "The crossing", cover: "/images/cms/sail.webp" } })
    expect(await (await app.fetch("/api/content/get/settings")).json()).toMatchObject({ data: { title: "Field Notes" } })
  },

  async blob(app) {
    const cover = await app.fetch("/images/cms/sail.webp")
    expect(cover.status).toBe(200)
    expect(cover.headers.get("content-type")).toMatch(/^image\/webp\b/)
    expect((await cover.arrayBuffer()).byteLength).toBeGreaterThan(0)
    expect((await app.fetch("/api/covers/crossing")).status).toBe(404)
  },
}
