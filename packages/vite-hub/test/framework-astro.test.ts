import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { describe, expect, it, vi } from "vitest"

import { vitehub } from "../src/internal/framework-astro.ts"
import { frameworkHost } from "../src/internal/framework-host.ts"
import { tempDir } from "./support/slice-b/temp-dir.ts"

const config = (root: string, serverEntry = "entry.mjs") => {
  const url = (path: string) => new URL(path, `${pathToFileURL(root).href}/`)
  return { base: "/", root: url("."), build: { client: url("dist/client/"), server: url("dist/server/"), serverEntry }, vite: {} }
}

describe("the Astro adapter of the framework host", () => {
  it("starts phase two with the server entry that Astro builds", async () => {
    const root = await tempDir(".framework-astro-", import.meta.dirname)
    for (const [serverEntry, built] of [["main.mjs", "dist/server/main.mjs"], ["entry.mjs", "dist/server/entry.mjs"]] as const) {
      const host = { ...frameworkHost(), buildServer: vi.fn(async () => {}) }
      const integration = vitehub({}, host)
      integration.hooks["astro:config:setup"]({ command: "build", config: config(root, serverEntry), updateConfig: () => {} })
      integration.hooks["astro:config:done"]({ config: config(root, serverEntry), setAdapter: () => {} })
      await integration.hooks["astro:build:done"]()
      expect(host.buildServer, "Astro names its server entry in `build.serverEntry`.").toHaveBeenLastCalledWith(expect.objectContaining({ entry: join(root, built) }))
    }
  })

  it("keeps the predicate that Astro's file URL plugin already has", () => {
    const integration = vitehub()
    let added: unknown[] = []
    integration.hooks["astro:config:setup"]({ command: "dev", config: config("/unused"), updateConfig: ({ vite }) => { added = vite.plugins } })
    const adapter = added.flat().find((plugin): plugin is { name: string, configResolved: (config: unknown) => void } => typeof plugin === "object" && plugin !== null && "name" in plugin && plugin.name === "vite-hub/astro")!
    const fileUrl = (applyToEnvironment?: (environment: { name: string }) => boolean) => ({ name: "astro:vite-plugin-file-url", applyToEnvironment })
    const decide = (plugin: ReturnType<typeof fileUrl>, name: string) => {
      adapter.configResolved({ plugins: [plugin] })
      return plugin.applyToEnvironment!({ name })
    }

    expect(decide(fileUrl(), "ssr")).toBe(true)
    expect(decide(fileUrl(), "nitro")).toBe(false)
    expect(decide(fileUrl(environment => environment.name === "client"), "client")).toBe(true)
    expect(decide(fileUrl(environment => environment.name === "client"), "ssr"), "A predicate of Astro's own stays in force.").toBe(false)
    expect(decide(fileUrl(() => true), "nitro")).toBe(false)
  })
})
