import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { createDefaultCloudflareOutputRoot, createDefaultVercelOutputRoot } from "@vite-hub/internal/build/deployment-output"
import { afterEach, expect, it } from "vitest"
import { build } from "vite"

import { getCloudflareWorkflowBindingName, getCloudflareWorkflowClassName } from "../src/integrations/cloudflare.ts"
import { workflowDevGeneratedDirectory } from "../src/internal/dev-registry.ts"
import { getVercelWorkflowId } from "../src/internal/vite-build.ts"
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

it("builds native Vercel steps with imports from the installed contributor", { timeout: 120_000 }, async () => {
  const { app } = await createProject()
  const packageDir = join(app, "node_modules", "fixture-package")
  const dependencyDir = join(packageDir, "node_modules", "fixture-dependency")
  const module = join(packageDir, "tick.mjs")
  await mkdir(dependencyDir, { recursive: true })
  await writeFile(join(packageDir, "package.json"), JSON.stringify({
    name: "fixture-package",
    imports: { "#callback": { import: "./callback.mjs" } },
  }))
  await writeFile(join(packageDir, "callback.mjs"), "export const callback = () => 'private callback ran'\n")
  await writeFile(join(dependencyDir, "package.json"), JSON.stringify({
    name: "fixture-dependency",
    exports: { import: "./index.mjs" },
  }))
  await writeFile(join(dependencyDir, "index.mjs"), "export const other = () => 'package dependency ran'\n")
  await writeFile(module, [
    'import { callback } from "#callback"',
    'import { other } from "fixture-dependency"',
    'export default { run: async (_event, step) => [await step.do("callback", callback), await step.do("other", other)] }',
  ].join("\n"))

  await buildApp(app, [hubWorkflow({ driver: "vercel" }, { hosting: "vercel" }), fixturePackage(module)])

  const output = join(createDefaultVercelOutputRoot(app), "functions", ".well-known", "workflow", "v1")
  expect(await readFile(join(output, "manifest.json"), "utf8")).toContain(getVercelWorkflowId("fixture/tick"))
  const flow = join(output, "flow.func")
  const files = await readdir(flow, { recursive: true })
  const steps = (await Promise.all(files.filter(file => /\.(?:js|mjs)$/.test(file))
    .map(file => readFile(join(flow, file), "utf8")))).join("\n")
  expect(steps).toContain("private callback ran")
  expect(steps).toContain("package dependency ran")
})
