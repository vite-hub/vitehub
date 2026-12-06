import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { Plugin } from "vite"

import { hasNitroConfigFile, withNitroConfigHost } from "../src/nitro-config-host.ts"
import { vitehub } from "../src/index.ts"

const roots: string[] = []

async function flatten(value: unknown): Promise<Plugin[]> {
  const resolved = await value
  if (Array.isArray(resolved)) return (await Promise.all(resolved.map(flatten))).flat()
  return resolved && typeof resolved === "object" && "name" in resolved ? [resolved as Plugin] : []
}

async function project(preset?: string) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-nitro-config-"))
  roots.push(root)
  const body = preset ? `preset: ${JSON.stringify(preset)}, ` : ""
  await writeFile(join(root, "nitro.config.mjs"), `export default { ${body}compatibilityDate: "2025-01-01" }\n`)
  return root
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

describe("nitro.config preset as the host", () => {
  it.each([
    ["cloudflare-module", "cloudflare"],
    ["cloudflare_module", "cloudflare"],
    ["vercel", "vercel"],
    ["node-server", "node"],
  ])("builds for the host of preset %s when host is not set", async (preset, host) => {
    expect(await withNitroConfigHost({}, await project(preset))).toEqual({ host })
  })

  it("accepts a host that matches the preset", async () => {
    expect(await withNitroConfigHost({ host: "cloudflare" }, await project("cloudflare-module"))).toEqual({ host: "cloudflare" })
  })

  it("stops when host names another host than the preset", async () => {
    await expect(withNitroConfigHost({ host: "node" }, await project("cloudflare-module"))).rejects.toMatchObject({
      code: "VITE_HUB_HOST_PRESET_CONFLICT",
      why: expect.stringContaining("\"node\""),
      fix: expect.stringContaining("cloudflare-module"),
    })
  })

  it("leaves host alone when nitro.config sets no preset or an unknown one", async () => {
    expect(await withNitroConfigHost({}, await project())).toEqual({})
    expect(await withNitroConfigHost({ host: "vercel" }, await project("bun"))).toEqual({ host: "vercel" })
  })

  it("finds the config file next to the project", async () => {
    expect(hasNitroConfigFile(await project())).toBe(true)
    expect(hasNitroConfigFile(tmpdir() + "/vitehub-no-such-project")).toBe(false)
  })

  it("applies through vitehub() before nitro()", async () => {
    const root = await project("cloudflare-module")
    vi.spyOn(process, "cwd").mockReturnValue(root)
    const settings = (await flatten(vitehub())).find(plugin => plugin.name === "vite-hub/deployment-settings")
    const hook = settings?.config
    const handler = typeof hook === "object" && hook !== null && "handler" in hook ? hook.handler : hook
    const config: { nitro?: { preset?: string } } = {}
    await (handler as (config: object, env: object) => unknown).call({}, config, { command: "build", mode: "production" })
    expect(config.nitro?.preset).toBe("cloudflare-module")
    await expect(Promise.all(vitehub({ host: "vercel" }))).rejects.toMatchObject({ code: "VITE_HUB_HOST_PRESET_CONFLICT" })
  })
})
