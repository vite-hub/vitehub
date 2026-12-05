import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { objectProperties, scanModule } from "@vite-hub/internal/build/scan-module"
import { BaseBuilder, createBaseBuilderConfig } from "@workflow/builders"
import { setWorld } from "workflow/runtime"
import { vi } from "vitest"

import type { Expression } from "@vite-hub/internal/build/scan-module"
import type { WorkflowDefinition, WorkflowDefinitionRegistry } from "../../src/index.ts"
import { useWorkflow } from "../../src/index.ts"
import { transformVercelWorkflowSource } from "../../src/internal/vercel-step-transform.ts"
import { vercelNativeRegistryKey } from "../../src/runtime/delay.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../../src/runtime/state.ts"
import { setVercelWorkflowRuntimeLoader, setVercelWorkflowRuntimeModules } from "../../src/runtime/vercel.ts"
import type { ConformanceHandle, ConformanceHost, ConformanceRun, ConformanceStatus } from "./host.ts"
import { resetProbe } from "./probe.ts"
import { defineConformanceSuite } from "./spec.ts"

const packageDir = resolve(import.meta.dirname, "../..")
const runtime = {
  stepRuntime: join(packageDir, "src/runtime/vercel-step-attempt.ts"),
  workflowRuntime: join(packageDir, "src/runtime/vercel-step.ts"),
}

interface LocalWorld {
  registerHandler: (prefix: string, handler: (request: Request) => Promise<Response>) => void
  start?: () => Promise<void>
  close?: () => Promise<void>
}

class ConformanceBuilder extends BaseBuilder {
  constructor(private readonly dir: string) {
    super({ ...createBaseBuilderConfig({ dirs: ["."], workingDir: dir }), buildTarget: "next", suppressCreateManifestLogs: true, suppressCreateWebhookBundleLogs: true, suppressCreateWorkflowsBundleLogs: true })
  }

  override async build(): Promise<void> {
    await this.createCombinedBundle({
      bundleFinalOutput: false,
      bundleTransitiveLocalStepDependencies: true,
      externalizeNonSteps: true,
      flowOutfile: join(this.dir, "out", "combined.mjs"),
      format: "esm",
      inputFiles: await this.getInputFiles(),
      stepsOutfile: join(this.dir, "out", "steps.mjs"),
    })
  }
}

async function readDefinitionSources(): Promise<Record<string, string>> {
  const file = join(import.meta.dirname, "definitions.ts")
  const source = await readFile(file, "utf8")
  const module = scanModule(source, file)
  const declaration = module.program.body.flatMap((node) => {
    const statement = node.type === "ExportNamedDeclaration" ? node.declaration : node
    return statement?.type === "FunctionDeclaration" && statement.id?.name === "definitions" ? [statement] : []
  })[0]
  const returned = declaration?.body?.body.flatMap(node => node.type === "ReturnStatement" ? [node] : [])[0]?.argument
  if (returned?.type !== "ObjectExpression") throw new Error("Expected definitions() to return an object literal.")
  const sources: Record<string, string> = {}
  for (const property of objectProperties(returned)) {
    const value: Expression | undefined = property.value
    if (property.key === undefined || !value) throw new Error("Expected each Workflow in definitions() to have a plain name.")
    sources[property.key] = source.slice(value.start, value.end)
  }
  return sources
}

const exportName = (name: string) => `${name}Workflow`

function workflowFile(source: string): string {
  return [
    `import { NonRetryableError } from ${JSON.stringify(join(packageDir, "src/errors.ts"))}`,
    `import { countStep, probe } from ${JSON.stringify(join(import.meta.dirname, "probe.ts"))}`,
    `export default ${source}`,
    "",
  ].join("\n")
}

async function loadWorld(dir: string): Promise<LocalWorld> {
  const workflowRequire = createRequire(createRequire(join(packageDir, "package.json")).resolve("workflow"))
  const worldLocal = await import(pathToFileURL(workflowRequire.resolve("@workflow/world-local")).href) as { createWorld: (config: { dataDir: string, recoverActiveRuns: boolean, tag: string }) => LocalWorld }
  const world = worldLocal.createWorld({ dataDir: join(dir, "data"), recoverActiveRuns: false, tag: "conformance" })
  const bundle = await import(pathToFileURL(join(dir, "out", "combined.mjs")).href) as { POST: (request: Request) => Promise<Response> }
  world.registerHandler("__wkf_workflow_", request => bundle.POST(request))
  await world.start?.()
  return world
}

const dir = join(packageDir, ".vitehub", `conformance-vercel-${process.pid}`)
let world: LocalWorld | undefined

const host: ConformanceHost = {
  name: "vercel (Workflow DevKit local world)",
  capabilities: {
    backoffs: ["constant", "exponential", "linear"],
    concurrency: false,
    customId: false,
    observeQueued: false,
    observeRunBody: false,
    observeWaiting: true,
    pause: false,
    restart: false,
  },
  async setup(defined: Record<string, WorkflowDefinition>) {
    const sources = await readDefinitionSources()
    await rm(dir, { force: true, recursive: true })
    await mkdir(join(dir, "out"), { recursive: true })
    const workflowIds: Record<string, string> = {}
    for (const name of Object.keys(defined)) {
      const source = sources[name]
      if (source === undefined) throw new Error(`definitions.ts has no Workflow ${name}.`)
      const { code } = transformVercelWorkflowSource(workflowFile(source), join(dir, `${name}.ts`), { exportName: exportName(name), name, ...runtime })
      await writeFile(join(dir, `${name}.ts`), code)
      workflowIds[name] = `workflow//./${name}//${exportName(name)}`
    }
    await new ConformanceBuilder(dir).build()
    world = await loadWorld(dir)
    setWorld(world as unknown as Parameters<typeof setWorld>[0])

    resetWorkflowRuntime()
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setVercelWorkflowRuntimeModules(await import("workflow/api"), await import("workflow/runtime"))
    const registry: WorkflowDefinitionRegistry = Object.fromEntries(Object.entries(defined).map(([name, definition]) => [name, async () => ({ default: definition })]))
    Object.defineProperty(registry, Symbol.for(vercelNativeRegistryKey), { value: Object.freeze(workflowIds) })
    setWorkflowRuntimeRegistry(registry)
  },
  workflow(name): ConformanceHandle {
    return useWorkflow(name)
  },
  async waitFor(name, id, statuses: readonly ConformanceStatus[], timeoutMs): Promise<ConformanceRun> {
    const handle = host.workflow(name)
    const deadline = Date.now() + timeoutMs
    let last: ConformanceStatus | undefined
    while (Date.now() < deadline) {
      const [, run] = await handle.get(id)
      if (run) {
        last = run.status
        if (statuses.includes(run.status)) return run
      }
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error(`Run ${id} of ${name} did not reach ${statuses.join(" or ")} in ${timeoutMs} ms. Last status: ${last ?? "none"}.`)
  },
  async teardown() {
    resetWorkflowRuntime()
    resetProbe()
    setVercelWorkflowRuntimeLoader()
    setWorld(undefined)
    await world?.close?.()
    world = undefined
    await rm(dir, { force: true, recursive: true })
  },
}

// The Workflow DevKit build in `setup()` takes minutes on a busy machine.
vi.setConfig({ hookTimeout: 240_000 })
defineConformanceSuite(host)
