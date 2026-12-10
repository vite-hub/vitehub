import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { describe, expect, it } from "vitest"

import viteHubNuxt from "vite-hub/nuxt"
import { resolveGeneratedConsoleApp } from "../src/console/vite.ts"
import { buildNitro, createNuxt, nuxtFixture } from "./support/nuxt-nitro-build.ts"

describe("Vite imports in Nuxt with a separate Nitro build", () => {
  it("includes the Channels cursor operation in the generated Console catalog", async () => {
    const { app, root } = await nuxtFixture()
    try {
      await mkdir(join(app, "server/channels"), { recursive: true })
      await writeFile(join(app, "server/channels/ticks.ts"), `
        import { defineChannel } from "vite-hub/channels"
        export default defineChannel({ adapter: { kind: "fixture", pull: () => ({ events: [], cursor: "1" }) } })
      `)
      const { nitroConfig, nuxt } = createNuxt(app, true)
      await viteHubNuxt({ agent: false, channels: true, console: true, database: false, env: false, host: "node" }, nuxt)
      await nitroConfig()
      expect(await readFile(resolveGeneratedConsoleApp(app, true), "utf8")).toContain("vite-hub/channels/operations")
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("replays a keyed Channel send through the implicit Database in dev", { timeout: 120_000 }, async () => {
    const { app, root } = await nuxtFixture()
    try {
      await mkdir(join(app, "server/channels"), { recursive: true })
      await mkdir(join(app, "server/routes"), { recursive: true })
      await writeFile(join(app, "server/channels/alerts.ts"), `
        import { defineChannel } from "vite-hub/channels"
        let sends = 0
        export default defineChannel({ adapter: { kind: "fixture", send: () => ({ id: String(++sends) }) } })
      `)
      await writeFile(join(app, "server/routes/alerts.post.ts"), `
        import { defineHandler } from "nitro/h3"
        import { useChannel } from "vite-hub/channels/server"
        import { withIdempotency } from "vite-hub/database"
        export default defineHandler(async () => {
          const [error, receipt] = await useChannel("alerts").send("Hello", { idempotencyKey: "hello" })
          if (error) throw error
          const [storeError, stored] = await withIdempotency('channel:["alerts","hello"]', () => {
            throw new Error("Channels did not store the receipt in the Database.")
          })
          if (storeError) throw storeError
          return { receipt, stored }
        })
      `)
      const { nitroConfig, nuxt } = createNuxt(app, true)
      await viteHubNuxt({ agent: false, channels: true, console: false, database: true, env: false, host: "node" }, nuxt)
      await buildNitro({ ...await nitroConfig(), dev: false })

      const entry = pathToFileURL(join(app, ".output/server/index.mjs")).href
      const { default: server } = await import(entry) as { default: { fetch(request: Request): Promise<Response> } }
      const send = async () => {
        const response = await server.fetch(new Request("http://localhost/alerts", { method: "POST" }))
        expect(response.status, await response.clone().text()).toBe(200)
        return response.json()
      }
      const first = await send()
      expect(first).toMatchObject({ receipt: { channel: "alerts", id: "1" }, stored: { channel: "alerts", id: "1" } })
      expect(await send()).toEqual(first)
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("bundles import.meta.glob() and ?raw imports in the built Node server", { timeout: 240_000 }, async () => {
    const { app, root } = await nuxtFixture()
    try {
      await mkdir(join(app, "server/pages"), { recursive: true })
      await mkdir(join(app, "server/routes"), { recursive: true })
      await writeFile(join(app, "server/notice.txt"), "Read me first.\n")
      await writeFile(join(app, "server/pages/intro.md"), "# Intro\n")
      await writeFile(join(app, "server/pages/usage.md"), "# Usage\n")
      await writeFile(join(app, "server/routes/files.get.ts"), `
import { defineHandler } from "nitro/h3"
import notice from "../notice.txt?raw"

const pages = import.meta.glob("../pages/*.md", { eager: true, import: "default", query: "?raw" })

export default defineHandler(() => ({ notice, pages }))
`)
      const { nitroConfig, nuxt } = createNuxt(app, false)
      await viteHubNuxt({ env: false, host: "node" }, nuxt)
      await buildNitro(await nitroConfig())

      const entry = pathToFileURL(join(app, ".output/server/index.mjs")).href
      const { default: server } = await import(entry) as { default: { fetch(request: Request): Promise<Response> } }
      const response = await server.fetch(new Request("http://127.0.0.1/files"))
      expect(response.status, await response.clone().text()).toBe(200)
      expect(await response.json()).toEqual({
        notice: "Read me first.\n",
        pages: { "../pages/intro.md": "# Intro\n", "../pages/usage.md": "# Usage\n" },
      })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })
})
