import { readFile } from "node:fs/promises"

import { hubComments } from "@vite-hub/comments/vite"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { describeConsoleContributedSections } from "../src/console/contributions.ts"
import { consoleProject, setConsoleProject } from "../src/console/runtime/client/project.ts"
import { loadConsoleNavigation } from "../src/console/runtime/client/sections.ts"
import { consoleVitePlugin, resolveGeneratedConsoleApp } from "../src/console/vite.ts"
import { productionConsole } from "./support/console-authorize.ts"
import { runConfigHook, tempDir } from "./support/temp-dir.ts"

import type { UserConfig } from "vite"

const pageProject = consoleProject()

async function configureCommentsConsole(config: UserConfig, comments = hubComments()) {
  for (const plugin of [comments, consoleVitePlugin({ console: productionConsole, sections: ["comments"] })]) {
    await runConfigHook(plugin, config)
  }
}

describe("Comments activation from the Console", () => {
  it.each([
    "export default defineComments()",
    "export const comments = defineComments(); export default defineComments()",
  ])("keeps the Operations inbox for a default export: %s", async (source) => {
    const root = await tempDir("vitehub-comments-console-", { "package.json": "{}\n", "server/comments.ts": source })
    await configureCommentsConsole({ root, base: "/portal/" })
    const generated = await readFile(resolveGeneratedConsoleApp(root), "utf8")
    expect(generated).toContain('"kind":"operation-view"')
    expect(generated).toContain('"operation":"comments.list"')
    expect(generated).not.toContain("readCommentsConsoleRecords")
  })

  it("keeps the Operations inbox for the comments option without server/comments.ts", async () => {
    const root = await tempDir("vitehub-comments-console-", { "package.json": "{}\n" })
    await configureCommentsConsole({ root }, hubComments({ enabled: true }))
    const generated = await readFile(resolveGeneratedConsoleApp(root), "utf8")
    expect(generated).toContain('"operation":"comments.list"')
    expect(generated).not.toContain("readCommentsConsoleRecords")
  })

  it.each([
    { base: "/", mount: "" },
    { base: "/portal/", nitro: { baseURL: "/", handlers: [], plugins: [] }, mount: "/portal" },
    { base: "https://cdn.example/portal/", mount: "" },
    { base: "/_nuxt/", __vitehubAppBaseURL: "/portal/", mount: "/portal" },
  ])("registers Comments routes and opens no page session from the Console: %j", async ({ mount, ...bases }) => {
    const root = await tempDir("vitehub-comments-console-", {
      "package.json": "{}\n",
      "server/comments.ts": "export const comments = defineComments()\n",
    })
    onTestFinished(() => {
      setConsoleProject(pageProject)
      vi.unstubAllGlobals()
    })
    const config: UserConfig & { nitro?: { handlers: Array<{ route: string }>, plugins: string[] } } = { root, ...bases }
    await configureCommentsConsole(config)
    const route = config.nitro!.handlers.find(handler => handler.route.endsWith("/comments/**"))!.route.slice(0, -3)
    expect(route).toBe(`${mount}/_vitehub/comments`)
    expect(config.nitro!.handlers).toEqual(expect.arrayContaining([expect.objectContaining({ route: `${mount}/_vitehub/page/tools` })]))

    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Response.json({ ok: true, value: { sections: ["comments"], contributions: describeConsoleContributedSections(["comments"]) } })
      return new Response()
    })
    vi.stubGlobal("fetch", fetch)
    setConsoleProject({ origin: "", base: mount })
    await loadConsoleNavigation(`/_vitehub/api/sections?${encodeURIComponent(root)}`)
    expect(fetch.mock.calls.map(([url]) => url)).not.toContain(`${mount}/_vitehub/page/tools`)
  })
})
