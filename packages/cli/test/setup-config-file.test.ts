import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { resolveDefaultDeployTarget } from "../src/setup/deploy.ts"
import { readSetupProject } from "../src/setup/project.ts"
import { createProject, pnpmManifest, runSetup, viteConfig } from "./setup-helpers.ts"

import type { SetupAddPlan, SetupRemovePlan, SetupStatus } from "../src/setup/index.ts"

const fileConfig = (options: string) => `import { defineVitehubConfig } from "vite-hub"\n\nexport default defineVitehubConfig(${options})\n`

async function project(file: string, inline = "") {
  return createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(inline), "vitehub.config.ts": fileConfig(file) })
}

async function status(root: string) {
  return (await runSetup<SetupStatus>(["status", "--json"], root)).json
}

const enabled = (json: SetupStatus, id: string) => json.features.find(item => item.id === id)?.enabled
const read = (root: string, file: string) => readFile(join(root, file), "utf8")

describe("vitehub.config.ts in the Setup commands", () => {
  it("reads the file as the lowest layer", async () => {
    const root = await project(`{ host: "cloudflare", queue: true, kv: true }`, `{ kv: false }`)
    const json = await status(root)
    expect(json.config).toEqual({ file: "vite.config.ts", form: "vite-call", vitehubConfig: "vitehub.config.ts" })
    expect(json.host).toEqual({ name: "cloudflare", source: "config" })
    expect(enabled(json, "queue")).toBe("on")
    expect(enabled(json, "kv")).toBe("off")
  })

  it("makes the other keys unknown when the file is not static", async () => {
    const root = await project(`options`, `{ host: "node" }`)
    expect(enabled(await status(root), "queue")).toBe("unknown")
  })

  it("keeps the file host for status and deploy when inline host is undefined", async () => {
    const root = await project('{ host: "cloudflare" }', "{ host: undefined }")
    expect((await status(root)).host.name).toBe("cloudflare")
    expect((await resolveDefaultDeployTarget(root, {}, "deploy")).host).toBe("cloudflare")
  })

  it("layers Nuxt options in order at the Nuxt rootDir", async () => {
    const root = await createProject({
      "package.json": pnpmManifest,
      "nuxt.config.ts": 'export default defineNuxtConfig({ rootDir: "app", vitehub: { kv: false }, modules: [["vite-hub/nuxt", { kv: true }]] })',
      "vitehub.config.ts": fileConfig('{ host: "node" }'),
      "app/vitehub.config.ts": fileConfig('{ host: "cloudflare", kv: { driver: "redis" } }'),
    })
    expect((await status(root)).host.name).toBe("cloudflare")
    expect((await readSetupProject(root, {})).config).toMatchObject({ ok: true, site: { keys: { kv: { value: true } } } })
  })

  it("does not read or edit an arbitrary factory argument", async () => {
    const source = 'const build = options => ({ ...options, kv: false })\nexport default build({ kv: true, host: "node" })'
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(""), "vitehub.config.ts": source })
    expect(enabled(await status(root), "kv")).toBe("unknown")
    await runSetup(["add", "kv", "--no-install", "--yes", "--json"], root)
    await runSetup(["remove", "kv", "--yes", "--json"], root)
    expect(await read(root, "vitehub.config.ts")).toBe(source)
    expect(await read(root, "vite.config.ts")).toBe(viteConfig(""))
  })

  it("does not add to a file shadowed by a framework spread", async () => {
    const root = await project('{ host: "node", kv: false }', "{ ...shared, host: 'node' }")
    const before = await read(root, "vitehub.config.ts")
    const { exitCode } = await runSetup(["add", "kv", "--no-install", "--yes", "--json"], root)
    expect(await read(root, "vitehub.config.ts")).toBe(before)
    if (exitCode === 0) expect(enabled(await status(root), "kv")).toBe("on")
  })

  it("leaves a feature that the file turns on unchanged", async () => {
    const root = await project(`{ host: "node", queue: true }`)
    const before = [await read(root, "vite.config.ts"), await read(root, "vitehub.config.ts")]
    const { exitCode, json } = await runSetup<SetupAddPlan>(["add", "queue", "--no-install", "--yes", "--json"], root)
    expect(exitCode).toBe(0)
    expect(json.changes).toEqual([])
    expect([await read(root, "vite.config.ts"), await read(root, "vitehub.config.ts")]).toEqual(before)
  })

  it("edits a key where it lives, and writes a new key to the framework config", async () => {
    const root = await project(`{ host: "node", kv: false }`)
    const { exitCode, json } = await runSetup<SetupAddPlan>(["add", "kv", "cache", "--no-install", "--yes", "--json"], root)
    expect(exitCode).toBe(0)
    expect(json.changes.map(change => change.path)).toEqual(["vite.config.ts", "vitehub.config.ts"])
    expect(await read(root, "vitehub.config.ts")).toBe(fileConfig(`{ host: "node", kv: true }`))
    expect(await read(root, "vite.config.ts")).toBe(viteConfig(`{ cache: true }`))
  })

  it("removes a key from every file that sets it", async () => {
    const root = await project(`{ host: "node", queue: true, kv: true }`, `{ kv: true }`)
    const { exitCode, json } = await runSetup<SetupRemovePlan>(["remove", "queue", "kv", "--yes", "--json"], root)
    expect(exitCode).toBe(0)
    expect(json.changes.map(change => change.path)).toEqual(["vite.config.ts", "vitehub.config.ts"])
    expect(await read(root, "vitehub.config.ts")).toBe(fileConfig(`{ host: "node" }`))
    expect(await read(root, "vite.config.ts")).toBe(viteConfig(""))
    const after = await status(root)
    expect([enabled(after, "queue"), enabled(after, "kv")]).toEqual(["off", "off"])
  })
})
