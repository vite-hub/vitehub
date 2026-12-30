import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { invariantError } from "@vite-hub/internal/invariant"
import { inspectCapabilities } from "@vite-hub/runtime/capabilities"

import { cliErrorDiagnostics } from "./error-diagnostics.ts"

import type { CapabilityReport } from "@vite-hub/runtime/capabilities"

export interface CapabilityReaderInput {
  rootDir: string
}

export interface CapabilityReader {
  primitive: string
  read: (input: CapabilityReaderInput) => Promise<CapabilityReport[]>
}

function toReport(capabilities: unknown): CapabilityReport {
  const report = inspectCapabilities(capabilities)
  if (!report) throw invariantError("each export of a capabilities entry comes from defineDriverCapabilities()")
  return report
}

const projectRequires = new Map<string, ReturnType<typeof createRequire>>()

async function importFromProject(rootDir: string, specifier: string): Promise<Record<string, unknown>> {
  let require = projectRequires.get(rootDir)
  if (!require) {
    if (projectRequires.size >= 64) projectRequires.clear()
    require = createRequire(join(rootDir, "package.json"))
    projectRequires.set(rootDir, require)
  }
  let path: string
  try {
    path = require.resolve(specifier)
  }
  catch {
    throw cliErrorDiagnostics.CLI_CAPABILITIES_PACKAGE_MISSING({ rootDir, specifier })
  }
  return await import(pathToFileURL(path).href)
}

function packageReader(primitive: string, specifier = `@vite-hub/${primitive}/capabilities`, helper?: string): CapabilityReader {
  return {
    primitive,
    async read({ rootDir }) {
      const drivers = await importFromProject(rootDir, specifier)
      return Object.entries(drivers).flatMap(([name, capabilities]) => name === helper ? [] : [toReport(capabilities)])
    },
  }
}

/** Each primitive that reports its capabilities adds one reader here. */
export const capabilityReaders: readonly CapabilityReader[] = [
  packageReader("blob"),
  packageReader("browser"),
  packageReader("channels"),
  packageReader("database"),
  packageReader("email"),
  packageReader("kv"),
  packageReader("queue"),
  packageReader("rate-limit", undefined, "rateLimitAlgorithmsOf"),
  packageReader("realtime"),
  packageReader("sandbox"),
  packageReader("sandbox-task", "@vite-hub/sandbox/task/capabilities"),
  packageReader("schedule"),
  packageReader("shell"),
  packageReader("source"),
  packageReader("workflow"),
  packageReader("workspace"),
]
