import { describe, expect, it } from "vitest"

import { consoleVitePlugin } from "../src/console/vite.ts"
import { hostManagedAuthorize } from "./support/console-authorize.ts"
import { runConfigHook, runPluginHook, tempDir } from "./support/temp-dir.ts"

describe("Console and the prerender crawler", () => {
  it.each([
    { base: "/" },
    { base: "/docs/" },
    { base: "/docs/", nitroBase: "/docs/" },
  ])("leaves the prerender crawler alone now that apps serve no Console page: %j", async ({ base, nitroBase }) => {
    const root = await tempDir("vitehub-console-prerender-", { "package.json": "{}\n" })
    const plugin = consoleVitePlugin({ console: { auth: false, authorize: hostManagedAuthorize }, sections: [] })
    const ignore = ["/private", /^\/drafts/, (path: string) => path === "/preview"]
    const config = {
      base,
      root,
      nitro: { baseURL: nitroBase, prerender: { crawlLinks: true, ignore: [...ignore] } },
      vitehubCliDiscovery: true,
      logger: { warn: () => undefined },
    }
    await runConfigHook(plugin, config)
    expect(config.nitro.prerender).toEqual({ crawlLinks: true, ignore })

    await runPluginHook(plugin, "configResolved", [config])
    await runPluginHook(plugin, "configResolved", [config])
    expect(config.nitro.prerender).toEqual({ crawlLinks: true, ignore })
  })

  it("leaves prerendering alone in the default development Console", async () => {
    const root = await tempDir("vitehub-console-rpc-prerender-", { "package.json": "{}\n" })
    const config: { root: string, nitro?: { prerender?: unknown }, vitehubCliDiscovery: true } = { root, vitehubCliDiscovery: true }
    await runConfigHook(consoleVitePlugin({ sections: [] }), config, { command: "serve", mode: "development" })
    expect(config.nitro?.prerender).toBeUndefined()
  })
})
