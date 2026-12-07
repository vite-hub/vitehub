import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { WorkflowDefinition, WorkflowDefinitionRegistry } from "../../src/index.ts"
import { useWorkflow } from "../../src/index.ts"
import { resetOpenWorkflowRuntime } from "../../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../../src/runtime/state.ts"
import type { ConformanceHandle, ConformanceHost, ConformanceRun, ConformanceStatus } from "./host.ts"
import { defineConformanceSuite } from "./spec.ts"

type OpenWorkflowWorker = Awaited<ReturnType<typeof createOpenWorkflowWorker>>

function registryOf(definitions: Record<string, WorkflowDefinition>): WorkflowDefinitionRegistry {
  return Object.fromEntries(Object.entries(definitions).map(([name, definition]) => [name, async () => definition]))
}

let directory: string | undefined
let worker: OpenWorkflowWorker | undefined

const host: ConformanceHost = {
  name: "openworkflow (sqlite)",
  capabilities: {
    backoffs: ["constant", "exponential", "linear"],
    concurrency: true,
    customId: true,
    list: true,
    validatesCursor: true,
    observeQueued: true,
    observeWaiting: true,
    pause: false,
    restart: true,
  },
  async setup(definitions) {
    resetWorkflowRuntime()
    await resetOpenWorkflowRuntime()
    directory = mkdtempSync(join(tmpdir(), "vitehub-openworkflow-conformance-"))
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: join(directory, "openworkflow.sqlite.db") } })
    setWorkflowRuntimeRegistry(registryOf(definitions))
    worker = await createOpenWorkflowWorker({ concurrency: 10 })
    await worker.start()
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
    await worker?.stop()
    worker = undefined
    await resetOpenWorkflowRuntime()
    resetWorkflowRuntime()
    if (directory) rmSync(directory, { force: true, recursive: true })
    directory = undefined
  },
}

defineConformanceSuite(host)
