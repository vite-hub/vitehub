import { existsSync } from "node:fs"
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { expect, it } from "vitest"

import { hubQuotas } from "../src/vite.ts"
import { tempRoot } from "./support/temp.ts"

import type { UserConfig } from "vite"

async function project(): Promise<string> {
  const root = await tempRoot("vitehub-quotas-vite-")
  await mkdir(join(root, "server"), { recursive: true })
  await writeFile(join(root, "server/quotas.ts"), "export default {}\n")
  return root
}

async function configure(plugin: ReturnType<typeof hubQuotas>, root: string): Promise<UserConfig> {
  const config: UserConfig = { root }
  const hook = plugin.config
  if (typeof hook !== "object") throw new Error("hubQuotas() has no config hook with a handler.")
  await Reflect.apply(hook.handler, plugin, [config, { command: "build", mode: "production" }])
  return config
}

it("installs server/quotas.ts with a Nitro plugin and types its meters", async () => {
  const root = await project()
  const plugin = hubQuotas({ database: true })
  const config = await configure(plugin, root)
  const generated = join(root, ".vitehub/nitro/quotas/plugin.mjs")
  expect(Reflect.get(config, "nitro")).toMatchObject({ plugins: [generated] })
  const source = await readFile(generated, "utf8")
  expect(source).toContain(`import definition from ${JSON.stringify(join(root, "server/quotas.ts"))}`)
  expect(source).toContain("installQuotas(definition, { useDatabase, afterBatchCommit })")
  const contributions = await plugin.vitehub.databases({ projectRoot: root })
  expect(contributions).toEqual([expect.objectContaining({ name: "quotas", dialect: "sqlite", definition: { export: "quotasSchema", module: "@vite-hub/quotas/database" } })])
  expect(await readFile(join(root, ".vitehub/quotas.d.ts"), "utf8")).toBe([
    "import \"@vite-hub/quotas\"",
    "declare module \"@vite-hub/quotas\" {",
    "  interface QuotasRegister {",
    "    dialect: \"sqlite\"",
    "    definition: typeof import(\"../server/quotas\").default",
    "  }",
    "}",
    "",
  ].join("\n"))
})

it("leaves the generated files alone when a second run has the same input", async () => {
  const root = await project()
  const plugin = hubQuotas({ database: true })
  await configure(plugin, root)
  await plugin.vitehub.databases({ projectRoot: root })
  const files = [join(root, ".vitehub/nitro/quotas/plugin.mjs"), join(root, ".vitehub/quotas.d.ts")]
  const before = await Promise.all(files.map(async file => (await stat(file)).mtimeMs))
  await new Promise(resolve => setTimeout(resolve, 20))
  await configure(plugin, root)
  await plugin.vitehub.databases({ projectRoot: root })
  expect(await Promise.all(files.map(async file => (await stat(file)).mtimeMs))).toEqual(before)
})

it("refuses server/quotas.ts without a Database", async () => {
  const root = await project()
  await expect(configure(hubQuotas(), root)).rejects.toMatchObject({ code: "QUOTAS_DATABASE_MISSING" })
  expect(await hubQuotas().vitehub.databases({ projectRoot: root })).toEqual([])
})

it("removes the generated files when the app removes server/quotas.ts", async () => {
  const root = await project()
  const plugin = hubQuotas({ database: true })
  await configure(plugin, root)
  await plugin.vitehub.databases({ projectRoot: root })
  await rm(join(root, "server/quotas.ts"))
  await configure(plugin, root)
  expect(existsSync(join(root, ".vitehub/nitro/quotas"))).toBe(false)
  expect(existsSync(join(root, ".vitehub/quotas.d.ts"))).toBe(false)
  expect(await plugin.vitehub.databases({ projectRoot: root })).toEqual([])
})
