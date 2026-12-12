import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { resolveConfig } from "vite"
import { nitro } from "nitro/vite"
import { collectViteHubConfigInspection } from "@vite-hub/internal/inspect"

import type { ConfigEnv, PluginOption } from "vite"
import type { ViteHubOptions } from "../src/index.ts"

import { hasNitroConfigFile, withNitroConfigHost } from "../src/nitro-config-host.ts"
import { vitehub } from "../src/index.ts"

const roots: string[] = []
const build = { command: "build", mode: "production" } satisfies ConfigEnv

async function project(preset?: string) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-nitro-config-"))
  roots.push(root)
  const body = preset ? `preset: ${JSON.stringify(preset)}, ` : ""
  await writeFile(join(root, "nitro.config.mjs"), `export default { ${body}compatibilityDate: "2025-01-01" }\n`)
  return root
}

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  delete process.env.VITEHUB_TEST_NITRO_PRESET
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

function resolveProject(root: string, options: ViteHubOptions = {}, command: ConfigEnv["command"] = "build", mode = "production") {
  return resolveConfig({ configFile: false, logLevel: "silent", mode, plugins: [vitehub(options), nitro()], root }, command)
}

describe("nitro.config preset as the host", () => {
  it.each([
    ["cloudflare-module", "cloudflare"],
    ["cloudflare_module", "cloudflare"],
    ["vercel", "vercel"],
    ["node-server", "node"],
  ])("builds for the host of preset %s when host is not set", async (preset, host) => {
    expect(await withNitroConfigHost({}, await project(preset), build)).toEqual({ host })
  })

  it("accepts a host that matches the preset", async () => {
    expect(await withNitroConfigHost({ host: "cloudflare" }, await project("cloudflare-module"), build)).toEqual({ host: "cloudflare" })
  })

  it("stops when host names another host than the preset", async () => {
    await expect(withNitroConfigHost({ host: "node" }, await project("cloudflare-module"), build)).rejects.toMatchObject({
      code: "VITE_HUB_HOST_PRESET_CONFLICT",
      why: expect.stringContaining("\"node\""),
      fix: expect.stringContaining("cloudflare-module"),
    })
  })

  it("leaves host alone when nitro.config sets no preset or an unknown one", async () => {
    expect(await withNitroConfigHost({}, await project(), build)).toEqual({})
    expect(await withNitroConfigHost({ host: "vercel" }, await project("bun"), build)).toEqual({ host: "vercel" })
  })

  it("finds the config file next to the project", async () => {
    expect(hasNitroConfigFile(await project())).toBe(true)
    expect(hasNitroConfigFile(tmpdir() + "/vitehub-no-such-project")).toBe(false)
  })

  it("applies through vitehub() before nitro()", async () => {
    const root = await project("cloudflare-module")
    const config = await resolveProject(root)
    expect(config.nitro?.preset).toBe("cloudflare-module")
    expect(config.plugins.some(plugin => plugin.name === "vite-hub/deployment-settings")).toBe(true)
    expect(await collectViteHubConfigInspection(config.plugins)).toMatchObject({ options: { host: "cloudflare" } })
    await expect(resolveProject(root, { host: "vercel" })).rejects.toMatchObject({ code: "VITE_HUB_HOST_PRESET_CONFLICT" })
  })

  it.each(["file", "package"])("adds the Cloudflare recovery wake for a %s Events listener", async (kind) => {
    const root = await project("cloudflare-module")
    const plugins: PluginOption[] = [vitehub({ console: false, database: true, schedule: true }), nitro()]
    if (kind === "file") {
      await mkdir(join(root, "server/events"), { recursive: true })
      await writeFile(join(root, "server/events/audit.ts"), 'import { on } from "vite-hub/events"\nexport default on("forms.submit", () => {})\n')
    } else {
      const consumer = { name: "event-consumer", vitehub: { events: true } }
      plugins.unshift(consumer)
    }
    const config = await resolveConfig({ configFile: false, logLevel: "silent", plugins, root }, "build")
    expect(config.nitro?.cloudflare?.wrangler?.triggers?.crons).toContain("*/5 * * * *")
    await expect(readFile(join(root, ".vitehub/nitro/database/events.mjs"), "utf8")).resolves.toContain("installEvents(")
  })

  it("uses the Nitro preset after layering the ViteHub config file and inline options", async () => {
    const root = await project("cloudflare-module")
    vi.spyOn(process, "cwd").mockReturnValue(root)
    const file = join(root, "vitehub.config.mjs")
    await writeFile(file, 'export default { console: false }')
    const inferred = await resolveProject(root)
    expect(inferred.nitro?.preset).toBe("cloudflare-module")
    expect(await collectViteHubConfigInspection(inferred.plugins)).toMatchObject({ file, options: { console: false, host: "cloudflare" } })
    await writeFile(file, 'export default { console: false, host: "node" }')
    await expect(resolveProject(root)).rejects.toMatchObject({ code: "VITE_HUB_HOST_PRESET_CONFLICT" })
    expect((await resolveProject(root, { host: "cloudflare" })).nitro?.preset).toBe("cloudflare-module")
    vi.stubEnv("VITEHUB_HOST_SOURCE", "cli")
    vi.stubEnv("VITEHUB_HOST", "cloudflare")
    expect((await resolveProject(root)).nitro?.preset).toBe("cloudflare-module")
  })

  it("loads the preset from the Vite root, not the working directory", async () => {
    const cwd = await project("vercel")
    const root = join(cwd, "app")
    await mkdir(root)
    await writeFile(join(root, "nitro.config.mjs"), 'export default { preset: "cloudflare-module", compatibilityDate: "2025-01-01" }')
    vi.spyOn(process, "cwd").mockReturnValue(cwd)
    expect((await resolveProject(root)).nitro?.preset).toBe("cloudflare-module")
  })

  it("uses Nitro's development config on serve and production config on build", async () => {
    const root = await project()
    await writeFile(join(root, "nitro.config.mjs"), 'export default { $development: { preset: "cloudflare-module" }, $production: { preset: "vercel" }, compatibilityDate: "2025-01-01" }')
    vi.spyOn(process, "cwd").mockReturnValue(root)
    for (const options of [{}, { host: "cloudflare" }] satisfies ViteHubOptions[]) {
      const config = await resolveProject(root, options, "serve", "development")
      expect(config.plugins.some(plugin => plugin.name === "vite-hub/cloudflare-node-dev")).toBe(true)
    }
    expect((await resolveProject(root)).nitro?.preset).toBe("vercel")
  })

  it("loads the Vite mode's dotenv files before evaluating the preset", async () => {
    const root = await project()
    await writeFile(join(root, "nitro.config.mjs"), 'export default { preset: process.env.VITEHUB_TEST_NITRO_PRESET || "node-server", compatibilityDate: "2025-01-01" }')
    await writeFile(join(root, ".env.staging"), "VITEHUB_TEST_NITRO_PRESET=vercel\n")
    vi.spyOn(process, "cwd").mockReturnValue(root)
    expect((await resolveProject(root, {}, "build", "staging")).nitro?.preset).toBe("vercel")
  })

  it("lets the CLI host override both the configured host and Nitro preset", async () => {
    const root = await project("cloudflare-module")
    vi.spyOn(process, "cwd").mockReturnValue(root)
    vi.stubEnv("VITEHUB_HOST_SOURCE", "cli")
    vi.stubEnv("VITEHUB_HOST", "cloudflare")
    expect((await resolveProject(root, { host: "node" })).nitro?.preset).toBe("cloudflare-module")
    vi.stubEnv("VITEHUB_HOST", "vercel")
    expect((await resolveProject(root, { host: "node" })).nitro?.preset).toBe("vercel")
  })
})
