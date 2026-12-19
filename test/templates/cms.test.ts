import { registerWorkspace } from "@vite-hub/workspace/test"
import { H3 } from "vite-hub/server"
import { afterEach, expect, it, vi } from "vitest"

import { historyWorkspace } from "../../packages/content/test/history-workspace.ts"
import article from "../../templates/nuxt/cms/server/api/article.get.ts"
import journal from "../../templates/nuxt/cms/server/api/journal.get.ts"
import content from "../../templates/nuxt/cms/server/content.ts"
import draft from "../../templates/nuxt/cms/server/operations/editor/draft.ts"

const draftHeadline = vi.hoisted(() => vi.fn(async () => {}))
vi.mock("../../templates/nuxt/cms/server/lib/headline.ts", () => ({ draftHeadline }))

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => {
  content.dispose()
  vi.unstubAllEnvs()
  for (const dispose of cleanup.reverse()) await dispose()
})

it("shows incomplete drafts last in a signed journal preview and omits invalid dates", async () => {
  vi.stubEnv("VITEHUB_CONTENT_KEY", Buffer.alloc(32, 7).toString("base64"))
  await historyWorkspace(cleanup, { wrap: store => registerWorkspace("content", { store }) })
  const posts = content.collections().find(collection => collection.name === "posts")
  if (posts?.kind !== "documents") throw new Error("Missing posts collection")
  await posts.save("aaa", { data: { title: "Undated" } })
  await posts.save("bbb", { data: { title: "Invalid", date: "2026-02-31" } })
  const app = new H3().get("/journal", journal).get("/article", article)
  const { setCookie } = await content.preview.enable(new Request("https://site.test/"))
  const request = new Request("https://site.test/", { headers: { cookie: setCookie.split(";")[0]! } })
  await content.preview.run(request, async () => {
    const response = await app.request("/journal")
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      posts: [{ id: "crossing" }, { id: "islands" }, { id: "keeper" }, { id: "aaa" }, { id: "bbb" }],
    })
    for (const id of ["aaa", "bbb"]) {
      const page = await app.request(`/article?path=/posts/${id}`)
      expect(page.status).toBe(200)
      expect(await page.json()).not.toHaveProperty("date")
    }
  })
})

it("runs the headline Agent only from the CLI of a development server", async () => {
  const input = { id: "crossing", title: "Against the tide" }
  const app = { access: { mode: "local", sections: "all" }, user: null, development: true, surface: "cli" } as const
  await expect(draft.run(input, { app, caller: "http" } as never)).resolves.toBe("Headline Agent saved “Against the tide” as a draft. Review it in /admin.")
  expect(draftHeadline).toHaveBeenCalledWith("crossing", "Against the tide")
  for (const changed of [{ surface: "console" }, { development: false }]) {
    await expect(draft.run(input, { app: { ...app, ...changed }, caller: "http" } as never)).rejects.toThrow("Run the headline Agent from the local CLI")
  }
})
