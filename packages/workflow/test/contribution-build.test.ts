import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { createDefaultCloudflareOutputRoot } from "@vite-hub/internal/build/deployment-output"
import { afterEach, expect, it } from "vitest"
import { build } from "vite"

import { getCloudflareWorkflowBindingName, getCloudflareWorkflowClassName } from "../src/integrations/cloudflare.ts"
import { workflowDevGeneratedDirectory } from "../src/internal/dev-registry.ts"
import { hubWorkflow } from "../src/vite.ts"

import type { Plugin } from "vite"
import type { WorkflowOptions } from "../src/types.ts"

const playgroundDir = resolve(import.meta.dirname, "../../../playground/vite")
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function createProject() {
  const baseDir = join(playgroundDir, ".vitest-tmp")
  await mkdir(baseDir, { recursive: true })
  if (!existsSync(join(baseDir, "packages"))) await symlink(resolve(playgroundDir, "../../packages"), join(baseDir, "packages"), "dir")
  const root = await mkdtemp(join(baseDir, "vitehub-workflow-contribution-build-"))
  tempDirs.push(root)
  await writeFile(join(root, "pnpm-workspace.yaml"), "packages: []\n")
  const app = join(root, "app")
  const packageDir = join(root, "fixture-package")
  await mkdir(join(app, "server", "workflows"), { recursive: true })
  await mkdir(join(app, "src"), { recursive: true })
  await mkdir(join(packageDir, "dist"), { recursive: true })
  await writeFile(join(app, "package.json"), JSON.stringify({ name: "contribution-app", private: true, type: "module" }))
  await writeFile(join(app, "src", "server.ts"), "export default { fetch: () => new Response('ok') }\n")
  await writeFile(join(app, "server", "workflows", "welcome.ts"), "export default { run: async () => 'file workflow ran' }\n")
  await writeFile(join(packageDir, "package.json"), JSON.stringify({ name: "fixture-package", private: true, type: "module" }))
  const module = join(packageDir, "dist", "tick.mjs")
  await writeFile(module, "export default { run: async () => 'contributed workflow ran' }\n")
  return { app, module }
}

function fixturePackage(module: string): Plugin & { vitehub: { workflows: () => Array<{ definition: { module: string }, name: string }> } } {
  return { name: "fixture-package", vitehub: { workflows: () => [{ definition: { module }, name: "fixture/tick" }] } }
}

async function buildApp(app: string, plugins: Plugin[]) {
  await build({
    appType: "custom",
    build: { outDir: "dist/client", rolldownOptions: { input: "src/server.ts" }, ssr: true },
    configFile: false,
    logLevel: "silent",
    plugins,
    root: app,
  })
}

it("builds a contributed Workflow into the Cloudflare worker like a file Workflow", { timeout: 120_000 }, async () => {
  const { app, module } = await createProject()
  await buildApp(app, [hubWorkflow({ driver: "cloudflare" }, { hosting: "cloudflare-module" }), fixturePackage(module)])

  const outputRoot = createDefaultCloudflareOutputRoot(app)
  const wrangler = JSON.parse(await readFile(join(outputRoot, "wrangler.json"), "utf8")) as { main: string, workflows?: Array<{ binding: string, class_name: string }> }
  const entry = await readFile(join(outputRoot, wrangler.main), "utf8")
  const worker = await readFile(join(outputRoot, "worker.mjs"), "utf8")
  for (const name of ["fixture/tick", "welcome"]) {
    expect(entry).toContain(getCloudflareWorkflowClassName(name))
    expect(wrangler.workflows).toContainEqual(expect.objectContaining({ binding: getCloudflareWorkflowBindingName(name), class_name: getCloudflareWorkflowClassName(name) }))
  }
  expect(worker).toContain("contributed workflow ran")
  expect(worker).toContain("file workflow ran")
})

it("registers a contributed Workflow in the Node startup registry like a file Workflow", { timeout: 120_000 }, async () => {
  const { app, module } = await createProject()
  const workflow: WorkflowOptions = { driver: "openworkflow", sqlite: { path: ".vitehub/data/workflow.sqlite" } }
  await buildApp(app, [hubWorkflow(workflow, { hosting: "node-server" }), fixturePackage(module)])

  const registry = await readFile(join(workflowDevGeneratedDirectory(app), "build-registry.mjs"), "utf8")
  expect(registry).toContain(JSON.stringify("fixture/tick"))
  expect(registry).toContain(module)
  expect(registry).toContain(JSON.stringify("welcome"))
  expect(registry).toContain(join(app, "server", "workflows", "welcome.ts"))
})
