import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { Miniflare } from "miniflare"
import { build } from "vite"

import type { Rollup } from "vite"
import type { WorkflowDefinition, WorkflowDefinitionRegistry } from "../../src/index.ts"
import { useWorkflow } from "../../src/index.ts"
import { getCloudflareWorkflowBindingName, getCloudflareWorkflowClassName, getCloudflareWorkflowName } from "../../src/integrations/cloudflare.ts"
import { enterWorkflowRuntimeEvent, resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../../src/runtime/state.ts"
import type { ConformanceHandle, ConformanceHost, ConformanceRun, ConformanceStatus } from "./host.ts"
import { probe, resetProbe } from "./probe.ts"
import { defineConformanceSuite } from "./spec.ts"

function path(relative: string): string {
  return JSON.stringify(fileURLToPath(new URL(relative, import.meta.url)))
}

function workerSource(names: string[]): string {
  return [
    `import { WorkflowEntrypoint } from "cloudflare:workers"`,
    `import { NonRetryableError } from "cloudflare:workflows"`,
    `import { runCloudflareWorkflow } from ${path("../../src/runtime/cloudflare-runner.ts")}`,
    `import { definitions } from ${path("./definitions.ts")}`,
    `import { probe, resetProbe } from ${path("./probe.ts")}`,
    "const defined = definitions()",
    "const registry = Object.fromEntries(Object.entries(defined).map(([name, definition]) => [name, async () => definition]))",
    `const config = { driver: "cloudflare" }`,
    "const createNonRetryableError = error => Object.defineProperty(new NonRetryableError(error.message, error.name), \"cause\", { value: error, configurable: true, writable: true })",
    "const run = (name, env, event, step) => runCloudflareWorkflow({ config, createNonRetryableError, env, event, name, registry, step })",
    ...names.map(name => `export class ${getCloudflareWorkflowClassName(name)} extends WorkflowEntrypoint { run(event, step) { return run(${JSON.stringify(name)}, this.env, event, step) } }`),
    "export default {",
    "  fetch(request) {",
    "    if (request.method === \"DELETE\") resetProbe()",
    "    return Response.json(probe)",
    "  },",
    "}",
  ].join("\n")
}

async function bundleWorker(names: string[]): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "vitehub-cloudflare-conformance-"))
  try {
    const entry = join(directory, "worker.mjs")
    await writeFile(entry, workerSource(names))
    const output = await build({
      build: { minify: false, rollupOptions: { external: [/^cloudflare:/], output: { codeSplitting: false } }, ssr: entry, write: false },
      configFile: false,
      logLevel: "silent",
      ssr: { noExternal: true, target: "webworker" },
    }) as Rollup.RollupOutput
    const chunk = output.output.find((item): item is Rollup.OutputChunk => item.type === "chunk" && item.isEntry)
    if (!chunk) throw new Error("Expected the bundled Cloudflare Worker.")
    return chunk.code
  }
  finally {
    await rm(directory, { force: true, recursive: true })
  }
}

function registryOf(defined: Record<string, WorkflowDefinition>): WorkflowDefinitionRegistry {
  return Object.fromEntries(Object.entries(defined).map(([name, definition]) => [name, async () => definition]))
}

let miniflare: Miniflare | undefined

async function readWorkerProbe(method: "DELETE" | "GET"): Promise<typeof probe> {
  if (!miniflare) throw new Error("The Cloudflare conformance Worker is not running.")
  const response = await miniflare.dispatchFetch("http://probe.local/", { method })
  return await response.json() as typeof probe
}

async function syncProbe(): Promise<void> {
  Object.assign(probe, await readWorkerProbe("GET"))
}

const host: ConformanceHost = {
  name: "cloudflare (workerd)",
  capabilities: {
    backoffs: ["constant", "exponential", "linear"],
    bufferedEvents: true,
    concurrency: true,
    customId: true,
    nonRetryableMessage: false,
    observeQueued: false,
    observeWaiting: false,
    pause: true,
    restart: true,
  },
  async setup(defined) {
    const names = Object.keys(defined)
    miniflare = new Miniflare({
      compatibilityDate: "2026-04-20",
      compatibilityFlags: ["nodejs_compat"],
      modules: [{ contents: await bundleWorker(names), path: "worker.mjs", type: "ESModule" }],
      workflows: Object.fromEntries(names.map(name => [getCloudflareWorkflowBindingName(name), { className: getCloudflareWorkflowClassName(name), name: getCloudflareWorkflowName(name) }])),
    })
    const env = await miniflare.getBindings<Record<string, unknown>>()
    resetWorkflowRuntime()
    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    setWorkflowRuntimeRegistry(registryOf(defined))
    enterWorkflowRuntimeEvent({ req: { runtime: { cloudflare: { env } } } })
  },
  workflow(name): ConformanceHandle {
    return useWorkflow(name)
  },
  async resetProbe() {
    await readWorkerProbe("DELETE")
  },
  async waitFor(name, id, statuses: readonly ConformanceStatus[], timeoutMs): Promise<ConformanceRun> {
    const handle = host.workflow(name)
    const deadline = Date.now() + timeoutMs
    let last: ConformanceStatus | undefined
    while (Date.now() < deadline) {
      const [, run] = await handle.get(id)
      if (run) {
        last = run.status
        if (statuses.includes(run.status)) {
          await syncProbe()
          return run
        }
      }
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error(`Run ${id} of ${name} did not reach ${statuses.join(" or ")} in ${timeoutMs} ms. Last status: ${last ?? "none"}.`)
  },
  async teardown() {
    resetWorkflowRuntime()
    resetProbe()
    await miniflare?.dispose()
    miniflare = undefined
  },
}

defineConformanceSuite(host)
