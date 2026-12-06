import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { inspectCapabilities } from "@vite-hub/runtime/capabilities"

import type { CapabilityReport, CapabilityValue } from "@vite-hub/runtime/capabilities"

export interface CapabilityReaderInput {
  options: Readonly<Record<string, unknown>>
  rootDir: string
}

export interface CapabilityReader {
  primitive: string
  read: (input: CapabilityReaderInput) => Promise<CapabilityReport>
}

type FlagBag = Readonly<Record<string, CapabilityValue>>

function toReport(driver: string, capabilities: FlagBag): CapabilityReport {
  return inspectCapabilities(capabilities) ?? { driver, flags: { ...capabilities }, reasons: {} }
}

async function importFromProject<T>(rootDir: string, specifier: string): Promise<T> {
  const require = createRequire(join(rootDir, "package.json"))
  let path: string
  try {
    path = require.resolve(specifier)
  }
  catch {
    throw new Error(`Cannot find ${specifier} from ${rootDir}. Install the package of the primitive first.`)
  }
  return await import(pathToFileURL(path).href)
}

interface WorkflowModule {
  useWorkflow: (name: string) => { capabilities: FlagBag }
}

interface WorkflowStateModule {
  setWorkflowRuntimeConfig: (config: { driver: string } | undefined) => void
}

const workflowReader: CapabilityReader = {
  primitive: "workflow",
  async read({ options, rootDir }) {
    const [workflow, state] = await Promise.all([
      importFromProject<WorkflowModule>(rootDir, "@vite-hub/workflow"),
      importFromProject<WorkflowStateModule>(rootDir, "@vite-hub/workflow/runtime/state"),
    ])
    const configured = Reflect.get(Object(options.workflow), "driver")
    const driver = typeof configured === "string" ? configured : "inline"
    state.setWorkflowRuntimeConfig(driver === "inline" ? undefined : { driver })
    return toReport(driver, workflow.useWorkflow("capabilities").capabilities)
  },
}

/** Each primitive that reports its capabilities adds one reader here. */
export const capabilityReaders: readonly CapabilityReader[] = [workflowReader]
