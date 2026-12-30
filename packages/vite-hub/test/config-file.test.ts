import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { collectViteHubConfigInspection } from "@vite-hub/internal/inspect"
import { resolveConfig } from "vite"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { layerViteHubOptions } from "../src/config-file.ts"
import { loadVitehubConfig, vitehub } from "../src/index.ts"
import { tempDir } from "./support/temp-dir.ts"

let root: string

beforeEach(async () => {
  root = await tempDir("config-file-", { "package.json": JSON.stringify({ private: true, type: "module" }) }, { parent: resolve(import.meta.dirname, "../../../.cache") })
})

afterEach(() => {
  vi.restoreAllMocks()
})

it("returns no file and no options when the project has no config file", () => {
  expect(loadVitehubConfig(root)).toEqual({ file: undefined, options: {} })
})

it("loads the default export of vitehub.config.ts", async () => {
  await writeFile(join(root, "vitehub.config.ts"), "const options: { kv: { driver: string } } = { kv: { driver: \"memory\" } }\nexport default options\n")
  expect(loadVitehubConfig(root)).toEqual({ file: join(root, "vitehub.config.ts"), options: { kv: { driver: "memory" } } })
})

it("gives the file defineVitehubConfig from vite-hub", async () => {
  await writeFile(join(root, "vitehub.config.ts"), "import { defineVitehubConfig } from \"vite-hub\"\nexport default defineVitehubConfig({ kv: true })\n")
  expect(loadVitehubConfig(root).options).toEqual({ kv: true })
})

it.each(["ts", "mts", "js", "mjs"])("supports default imports and requires a real default export in .%s files", async (extension) => {
  const file = join(root, `vitehub.config.${extension}`)
  await writeFile(file, 'import path from "node:path"; export default { dataDir: path.join("a", "b") }\n')
  expect(loadVitehubConfig(root).options).toEqual({ dataDir: join("a", "b") })
  await writeFile(file, 'export const kv = true\n')
  expect(() => loadVitehubConfig(root)).toThrow("it has no default export.")
})

it("reads a change to the file on the next load", async () => {
  await writeFile(join(root, "vitehub.config.mjs"), "export default { kv: true }\n")
  expect(loadVitehubConfig(root).options).toEqual({ kv: true })
  await writeFile(join(root, "vitehub.config.mjs"), "export default { kv: false }\n")
  expect(loadVitehubConfig(root).options).toEqual({ kv: false })
})

it.each([
  ["throw new Error(\"boom\")\n", "it throws when it loads: boom"],
  ["export const kv = true\n", "it has no default export."],
  ["export default [\"kv\"]\n", "its default export is not an object."],
])("stops with VITE_HUB_CONFIG_FILE_INVALID for %j", async (source, why) => {
  await writeFile(join(root, "vitehub.config.ts"), source)
  expect(() => loadVitehubConfig(root)).toThrow(expect.objectContaining({ code: "VITE_HUB_CONFIG_FILE_INVALID", message: expect.stringContaining(why) }))
})

it("checks the options of the file like inline options", async () => {
  await writeFile(join(root, "vitehub.config.ts"), "export default { kvv: true }\n")
  expect(() => loadVitehubConfig(root)).toThrow(expect.objectContaining({ code: "VITE_HUB_UNKNOWN_OPTION" }))
})

it("puts nuxt.config over the file and inline options over both, and records the source of each key", () => {
  const layered = layerViteHubOptions("/app/vitehub.config.ts", [
    ["file", { kv: { driver: "memory" }, queue: true, name: "from-file", deploy: { check: ["/a", "/b"] } }],
    ["nuxt.config", { kv: true, name: "from-nuxt" }],
    ["inline", { queue: false, deploy: { check: ["/c"] }, blob: undefined }],
  ])
  expect(layered.options).toEqual({ kv: { driver: "memory" }, queue: false, name: "from-nuxt", deploy: { check: ["/c"] } })
  expect(layered.sources).toEqual({ kv: "nuxt.config", queue: "inline", name: "nuxt.config", deploy: "inline" })
})

it("uses the selected Vite root, not the workspace, and lets inline options turn off features", async () => {
  const app = join(root, "app")
  await mkdir(app)
  await writeFile(join(root, "vitehub.config.ts"), "throw new Error('must not load the workspace config')\n")
  const file = join(app, "vitehub.config.ts")
  await writeFile(file, "export default { kv: true, console: false }\n")
  vi.spyOn(process, "cwd").mockReturnValue(root)
  const inspect = async (plugins: ReturnType<typeof vitehub>) => {
    const resolved = await resolveConfig({ configFile: false, logLevel: "silent", plugins, root: app }, "serve", undefined, undefined, true)
    return { config: await collectViteHubConfigInspection(resolved.plugins), kv: resolved.plugins.some(plugin => plugin.name === "@vite-hub/kv/vite") }
  }

  const fromFile = await inspect(vitehub({ host: "node" }))
  expect(fromFile.kv).toBe(true)
  expect(fromFile.config).toEqual({ file, options: { kv: true, console: false, host: "node" }, sources: { kv: "file", console: "file", host: "inline" } })

  const off = await inspect(vitehub({ kv: false }))
  expect(off.kv).toBe(false)
  expect(off.config).toMatchObject({ options: { kv: false, host: "node" }, sources: { kv: "inline", host: "default" } })

  const bareApp = join(root, "bare-app")
  await mkdir(bareApp)
  const resolvedBare = await resolveConfig({ configFile: false, logLevel: "silent", plugins: vitehub({ host: "node", kv: true }), root: bareApp }, "serve", undefined, undefined, true)
  expect(resolvedBare.plugins.some(plugin => plugin.name === "@vite-hub/kv/vite")).toBe(true)
  expect(await collectViteHubConfigInspection(resolvedBare.plugins)).toEqual({
    file: undefined,
    options: { host: "node", kv: true },
    sources: { host: "inline", kv: "inline" },
  })
})
