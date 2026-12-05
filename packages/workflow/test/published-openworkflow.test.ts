import { execFile } from "node:child_process"
import { copyFile, cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { build } from "esbuild"
import { expect, it } from "vitest"

const execFileAsync = promisify(execFile)

it("resolves the startup plugin, dispatches handles and executes step.do() without src", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-workflow-package-"))
  const packageRoot = join(import.meta.dirname, "..")
  const installed = join(root, "node_modules/@vite-hub/workflow")
  try {
    await mkdir(installed, { recursive: true })
    await cp(join(packageRoot, "dist"), join(installed, "dist"), { recursive: true })
    await copyFile(join(packageRoot, "package.json"), join(installed, "package.json"))
    await symlink(join(packageRoot, "node_modules"), join(installed, "node_modules"), "dir")
    await writeFile(join(root, "package.json"), '{"type":"module"}')
    await mkdir(join(root, "server/workflows"), { recursive: true })
    await writeFile(join(root, "server/workflows/demo.mjs"), 'import { createWorkflow } from "@vite-hub/workflow"; export default createWorkflow("demo", async () => "ok")')
    await writeFile(join(root, "server/workflows/named.mjs"), 'import { createWorkflow } from "@vite-hub/workflow"; export const workflow = createWorkflow("named", async () => "ok")')
    await writeFile(join(root, "server/workflows/pipeline.mjs"), 'import { defineWorkflow } from "@vite-hub/workflow"; export default defineWorkflow({ run: async (event, step) => await step.do("first", () => event.payload + 1) })')
    const script = join(root, "check.mjs")
    await writeFile(script, `
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { hubWorkflow, workflowRuntimeModule } from "@vite-hub/workflow/vite"
import { useWorkflow } from "@vite-hub/workflow"
const root = ${JSON.stringify(root)}
const plugin = hubWorkflow({ sqlite: { path: ":memory:" } }, { hosting: "node-server" })
await plugin.config.handler({ root }, { command: "build", mode: "production" })
await plugin.configResolved({ root })
const startup = await readFile(root + "/.vitehub/nitro/workflow/build-plugin.mjs", "utf8")
const workerPath = workflowRuntimeModule("openworkflow-worker")
assert.ok(startup.includes(JSON.stringify(workerPath)))
assert.ok(!workerPath.includes("/src/"))
const state = await import(pathToFileURL(workflowRuntimeModule("state")))
const { createOpenWorkflowWorker, installOpenWorkflow } = await import(pathToFileURL(workerPath))
const { resetOpenWorkflowRuntime } = await import(pathToFileURL(workerPath.replace("openworkflow-worker.js", "openworkflow.js")))
state.setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
const { default: registry } = await import("./.vitehub/nitro/workflow/build-registry.mjs")
state.setWorkflowRuntimeRegistry(registry)
const hooks = []
const app = { hooks: { hook: (_name, callback) => hooks.push(callback) } }
try {
  const worker = await createOpenWorkflowWorker()
  try {
    const [startError, run] = await useWorkflow("pipeline").start(1)
    assert.equal(startError, undefined)
    assert.equal(await worker.tick(), 1)
    await worker.stop()
    const [getError, completed] = await useWorkflow("pipeline").get(run.id)
    assert.equal(getError, undefined)
    assert.equal(completed.status, "completed", JSON.stringify(completed))
    assert.equal(completed.result, 2)
  } finally {
    await worker.stop()
  }
  assert.equal(await installOpenWorkflow(app), true)
  for (const name of ["demo", "named"]) {
    const [error, run] = await useWorkflow(name).start()
    assert.equal(error, undefined)
    assert.equal(run.status, "queued")
  }
} finally {
  for (const hook of hooks) await hook()
  await resetOpenWorkflowRuntime()
}
console.log("packaged worker and dispatch passed")
`)
    const result = await execFileAsync(process.execPath, [script], { timeout: 20_000 })
    expect(result.stdout).toContain("packaged worker and dispatch passed")
    await build({
      absWorkingDir: root,
      entryPoints: [join(root, ".vitehub/nitro/workflow/build-plugin.mjs")],
      bundle: true,
      packages: "external",
      platform: "node",
      format: "esm",
      write: false,
      logLevel: "silent",
    })
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
