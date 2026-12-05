import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { layerViteHubOptions } from "../src/config-file.ts"
import { loadVitehubConfig, vitehub } from "../src/index.ts"

import type { Plugin } from "vite"

let root: string

beforeEach(async () => {
  const cache = resolve(import.meta.dirname, "../../../.cache")
  await mkdir(cache, { recursive: true })
  root = await mkdtemp(join(cache, "config-file-"))
  await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { force: true, recursive: true })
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

it("turns features on from the file in vitehub() and lets inline options turn them off", async () => {
  await writeFile(join(root, "vitehub.config.ts"), "export default { kv: true, console: false }\n")
  vi.spyOn(process, "cwd").mockReturnValue(root)
  const inspect = (plugins: ReturnType<typeof vitehub>) => {
    const plugin = plugins.flat().find((candidate): candidate is Plugin & { vitehub: { inspect: { config: unknown } } } => Boolean(candidate && typeof candidate === "object" && "name" in candidate && candidate.name === "vite-hub/config-file"))
    return { config: plugin?.vitehub.inspect.config, kv: plugins.flat().some(candidate => Boolean(candidate && typeof candidate === "object" && "name" in candidate && candidate.name === "@vite-hub/kv/vite")) }
  }

  const fromFile = inspect(vitehub({ host: "node" }))
  expect(fromFile.kv).toBe(true)
  expect(fromFile.config).toEqual({ file: join(root, "vitehub.config.ts"), options: { kv: true, console: false, host: "node" }, sources: { kv: "file", console: "file", host: "inline" } })

  const off = inspect(vitehub({ kv: false }))
  expect(off.kv).toBe(false)
  expect(off.config).toMatchObject({ options: { kv: false, host: "node" }, sources: { kv: "inline", host: "default" } })
})
