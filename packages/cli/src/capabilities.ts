import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { inspectCapabilities } from "@vite-hub/runtime/capabilities"

import type { CapabilityReport, CapabilityValue } from "@vite-hub/runtime/capabilities"

export interface CapabilityReaderInput {
  rootDir: string
}

export interface CapabilityReader {
  primitive: string
  read: (input: CapabilityReaderInput) => Promise<CapabilityReport[]>
}

type FlagBag = Readonly<Record<string, CapabilityValue>>

function toReport(capabilities: FlagBag): CapabilityReport {
  const report = inspectCapabilities(capabilities)
  if (!report) throw new Error("A capabilities export did not come from defineDriverCapabilities().")
  return report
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

type DriverCapabilities = Readonly<Record<string, FlagBag>>

const workflowReader: CapabilityReader = {
  primitive: "workflow",
  async read({ rootDir }) {
    const drivers = await importFromProject<DriverCapabilities>(rootDir, "@vite-hub/workflow/capabilities")
    return Object.values(drivers).map(capabilities => toReport(capabilities))
  },
}

const sandboxReader: CapabilityReader = {
  primitive: "sandbox",
  async read({ rootDir }) {
    const drivers = await importFromProject<DriverCapabilities>(rootDir, "@vite-hub/sandbox/capabilities")
    return Object.values(drivers).map(capabilities => toReport(capabilities))
  },
}

/** Each primitive that reports its capabilities adds one reader here. */
export const capabilityReaders: readonly CapabilityReader[] = [workflowReader, sandboxReader]
