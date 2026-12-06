import type { WorkflowDefinition, WorkflowDefinitionRegistry } from "../../src/index.ts"
import { useWorkflow } from "../../src/index.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeRegistry } from "../../src/runtime/state.ts"
import type { ConformanceHandle, ConformanceHost, ConformanceRun, ConformanceStatus } from "./host.ts"
import { defineConformanceSuite } from "./spec.ts"

function inlineRegistry(definitions: Record<string, WorkflowDefinition>): WorkflowDefinitionRegistry {
  return Object.fromEntries(Object.entries(definitions).map(([name, definition]) => [name, async () => definition]))
}

const host: ConformanceHost = {
  name: "inline",
  capabilities: {
    backoffs: ["constant", "exponential", "linear"],
    concurrency: true,
    customId: true,
    list: true,
    validatesCursor: true,
    observeQueued: true,
    observeWaiting: true,
    pause: true,
    restart: true,
  },
  async setup(definitions) {
    resetWorkflowRuntime()
    setWorkflowRuntimeRegistry(inlineRegistry(definitions))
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
  },
}

defineConformanceSuite(host)
