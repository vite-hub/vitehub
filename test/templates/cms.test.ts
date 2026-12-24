import { registerWorkspace } from "@vite-hub/workspace/test"
import { H3 } from "vite-hub/server"
import { afterEach, expect, it, vi } from "vitest"

import { historyWorkspace } from "../../packages/content/test/history-workspace.ts"
import article from "../../templates/nuxt/cms/server/api/article.get.ts"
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

it("serves the home page and a draft page without a cover in a signed preview", async () => {
  vi.stubEnv("VITEHUB_CONTENT_KEY", Buffer.alloc(32, 7).toString("base64"))
  await historyWorkspace(cleanup, { wrap: store => registerWorkspace("content", { store }) })
  const pages = content.collections().find(collection => collection.name === "pages")
  if (pages?.kind !== "documents") throw new Error("Missing pages collection")
  await pages.save("status", { data: { title: "Status" } })
  const app = new H3().get("/article", article)
  expect((await app.request("/article?path=/status")).status).toBe(404)
  const { setCookie } = await content.preview.enable(new Request("https://site.test/"))
  const request = new Request("https://site.test/", { headers: { cookie: setCookie.split(";")[0]! } })
  await content.preview.run(request, async () => {
    const home = await app.request("/article?path=/")
    expect(await home.json()).toMatchObject({ collection: "home", cover: "/images/cms/coast.webp", data: { title: "Know when your site goes down" } })
    const draft = await app.request("/article?path=/status")
    expect(draft.status).toBe(200)
    const page = await draft.json()
    expect(page).toMatchObject({ collection: "pages", id: "status", data: { title: "Status" } })
    expect(page).not.toHaveProperty("cover")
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
