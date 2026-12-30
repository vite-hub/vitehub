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
    const page = await app.fetch("/pricing")
    expect(page.status).toBe(200)
    expect(await page.text()).toContain("Paid plans bill monthly.")
    expect(await (await app.fetch("/")).text()).toContain("Know when your site goes down")
    expect(await (await app.fetch("/sitemap.xml")).text()).toContain("/changelog")
  },

  async comments(app) {
    const page = "/pricing"
    const comment = (body: string, field: string) => app.fetch("/_vitehub/comments/threads", {
      method: "POST",
      headers: { "content-type": "application/json", origin: app.origin },
      body: JSON.stringify({ page, body, anchor: { kind: "element", selector: "h1", field, x: 100, y: 200 } }),
    })
    const title = "pages:pricing#title"
    if (selectedMode !== "dev") {
      expect((await comment("Title: Untrusted", title)).status).toBe(403)
      return
    }
    expect(await (await app.fetch(`${page}?vitehub`)).text()).toContain("/_vitehub/page/assets/loader.js")
    const note = await comment("I like this title", title)
    expect(await note.json()).toMatchObject({ data: { messages: [{ body: "I like this title" }] } })
    const mismatch = await comment("Title: Wrong page", "pages:changelog#title")
    expect(await mismatch.json()).toMatchObject({ data: { messages: [{ body: "Title: Wrong page" }] } })
    const edited = await comment("Title: Pricing for small teams", title)
    expect(await edited.json()).toMatchObject({ data: { messages: [
      { body: "Title: Pricing for small teams" },
      { author: { id: "headline" }, body: expect.stringContaining("Draft saved") },
    ] } })
    const published = await app.fetch("/api/content/get/pages/pricing")
    expect(await published.json()).toMatchObject({ data: { title: "Plans and pricing" } })
  },

  async database(app) {
    const home = await app.fetch("/api/article?path=/")
    expect(home.status).toBe(200)
    expect(await home.json()).toMatchObject({ collection: "home", data: { title: "Know when your site goes down" } })
    expect(await (await app.fetch("/api/site")).json()).toMatchObject({
      pages: [{ url: "/changelog" }, { url: "/pricing" }],
    })
  },

  async workspace(app) {
    const article = await app.fetch("/api/content/get/pages/pricing")
    expect(article.status).toBe(200)
    expect(await article.json()).toMatchObject({ data: { title: "Plans and pricing", cover: "/images/cms/sail.webp" } })
    expect(await (await app.fetch("/api/content/get/settings")).json()).toMatchObject({ data: { title: "Northping" } })
  },

  async blob(app) {
    const cover = await app.fetch("/images/cms/sail.webp")
    expect(cover.status).toBe(200)
    expect(cover.headers.get("content-type")).toMatch(/^image\/webp\b/)
    expect((await cover.arrayBuffer()).byteLength).toBeGreaterThan(0)
    expect((await app.fetch("/api/covers/pricing")).status).toBe(404)
  },
}
