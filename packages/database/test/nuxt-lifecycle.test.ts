import { execFile } from "node:child_process"
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { expect, it } from "vitest"

import { packageRoot, tempDir, writeProjectFile } from "./support/temp.ts"

const execFileAsync = promisify(execFile)
const nuxtPackage = createRequire(new URL("../../../docs/package.json", import.meta.url)).resolve("nuxt/package.json")
const nuxtCli = createRequire(nuxtPackage).resolve("@nuxt/cli/cli")

it.each(["default", "orders"])("preserves the %s Database alias through Nuxt prepare cleanup", async (name) => {
  const root = await tempDir(".vitest-nuxt-lifecycle-", packageRoot)
  const buildDir = join(root, ".nuxt")
  const aliasFile = join(root, "database-alias.json")
  await mkdir(join(root, "node_modules"), { recursive: true })
  await symlink(dirname(nuxtPackage), join(root, "node_modules/nuxt"), "dir")
  await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}')
  await writeProjectFile(join(root, "server/databases", name, "index.ts"), `export default defineDatabase({ name: ${JSON.stringify(name)}, schema: {} })\n`)
  await writeFile(join(root, "nuxt.config.ts"), [
    'import { writeFile } from "node:fs/promises"',
    `import { hubDatabase } from ${JSON.stringify(pathToFileURL(join(packageRoot, "src/nuxt.ts")).href)}`,
    "export default defineNuxtConfig({",
    `  buildDir: ${JSON.stringify(buildDir)},`,
    "  dev: false, devtools: { enabled: false }, telemetry: false,",
    "  modules: [hubDatabase()], nitro: { preset: 'node-server' },",
    "  hooks: {",
    "    'nitro:init': async (nitro) => {",
    `      await writeFile(${JSON.stringify(aliasFile)}, JSON.stringify(nitro.options.alias['@vite-hub/database/runtime/registry']))`,
    "    },",
    "  },",
    "})",
  ].join("\n"))

  await execFileAsync(process.execPath, [nuxtCli, "prepare", root], {
    cwd: root,
    env: { ...process.env, NODE_ENV: "production", NUXT_TELEMETRY_DISABLED: "1" },
    timeout: 30_000,
  })
  const runtime: string = JSON.parse(await readFile(aliasFile, "utf8"))
  const source = await readFile(runtime, "utf8")
  expect(source).toContain(`[${JSON.stringify(name)}]: {`)
  expect(source).toContain("export function useDatabase(name) {")
  expect(source).toContain("lookupDatabase ??= createUseDatabase(databases, Object.keys(configured()))")
  expect(source).toContain("return lookupDatabase(name)")
  await expect(readFile(join(buildDir, "nuxt.d.ts"), "utf8")).resolves.toContain("reference")
}, 40_000)
