import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"

import { afterEach, expect, it } from "vitest"

const execFileAsync = promisify(execFile)
const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url))
const workspaces: string[] = []

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => rm(workspace, { force: true, recursive: true })))
})

async function createApp() {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-cli-help-"))
  workspaces.push(workspace)
  const cwd = join(workspace, "app")
  await mkdir(cwd)
  await symlink(join(import.meta.dirname, "../node_modules"), join(cwd, "node_modules"), "junction")
  await writeFile(join(cwd, "package.json"), '{"name":"reports-app","type":"module"}\n')
  return {
    cache: join(cwd, ".vitehub/cli/help.json"),
    cwd,
    help: () => execFileAsync(process.execPath, [bin, "reports", "--help"], { cwd, timeout: 20_000 }),
    shared: join(workspace, "shared.ts"),
  }
}

const operation = `
import { defineOperation } from '@vite-hub/runtime/operations'
import { object } from 'valibot'
import { description } from '../shared'
export default defineOperation({ description, input: object({}), kind: 'read', mcp: { catalog: true }, name: 'reports.list', run: () => [], section: 'reports' })
`

const viteConfig = (modules: string[]) => `
import { fileURLToPath } from 'node:url'
const operations = ${JSON.stringify(modules)}.map(path => ({ module: fileURLToPath(new URL(path, import.meta.url)) }))
export default { plugins: [{ name: 'reports', vitehub: { operations } }] }
`

it("keeps Vite help cacheable and invalidates it when a sibling Operation input changes", async () => {
  const app = await createApp()
  await writeFile(join(app.cwd, "vite.config.ts"), viteConfig(["./reports.ts"]))
  await writeFile(join(app.cwd, "reports.ts"), operation)
  await writeFile(app.shared, "export const description = 'List reports.'\n")

  expect(await app.help()).toMatchObject({ stdout: expect.stringContaining("List reports.") })
  await expect(readFile(app.cache, "utf8")).resolves.toContain("List reports.")
  await writeFile(app.shared, "export const description = 'List new reports.'\n")
  expect((await app.help()).stdout).toContain("List new reports.")
}, 60_000)

it("keeps Nuxt help cacheable and refreshes it after a jiti-loaded sibling changes", async () => {
  const app = await createApp()
  await writeFile(join(app.cwd, "nuxt.config.ts"), `
import { description } from '../shared'
export default { vite: { plugins: [{ name: 'reports', vitehub: { cli: { namespaces: [{
  name: 'reports', description, features: [{ name: 'list', run: () => 0 }],
}] } } }] } }
`)
  await writeFile(app.shared, "export const description = 'List reports.'\n")

  expect(await app.help()).toMatchObject({ stdout: expect.stringContaining("List reports.") })
  await expect(readFile(app.cache, "utf8")).resolves.toContain("List reports.")
  await writeFile(app.shared, "export const description = 'List new reports.'\n")
  expect((await app.help()).stdout).toContain("List new reports.")
  await expect(readFile(app.cache, "utf8")).resolves.toContain("List new reports.")
}, 60_000)

it("reports failed Operation discovery every time it prints partial help", async () => {
  const app = await createApp()
  await writeFile(join(app.cwd, "vite.config.ts"), viteConfig(["./reports.ts", "./broken.ts"]))
  await writeFile(join(app.cwd, "reports.ts"), operation)
  await writeFile(join(app.cwd, "broken.ts"), "export { default } from './missing'\n")
  await writeFile(app.shared, "export const description = 'List reports.'\n")

  const first = await app.help()
  const second = await app.help()
  expect(first.stdout).toContain("List reports.")
  expect(second.stdout).toBe(first.stdout)
  expect(first.stderr).toContain("CLI_OPERATIONS_LOAD_FAILED")
  expect(second.stderr).toContain("CLI_OPERATIONS_LOAD_FAILED")
}, 60_000)
