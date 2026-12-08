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

async function importFromProject(rootDir: string, specifier: string): Promise<Record<string, unknown>> {
  const require = createRequire(join(rootDir, "package.json"))
  let path: string
  try {
    path = require.resolve(specifier)
  }
  catch {
    throw cliErrorDiagnostics.CLI_CAPABILITIES_PACKAGE_MISSING({ rootDir, specifier })
  }
  return await import(pathToFileURL(path).href)
}

function packageReader(primitive: string): CapabilityReader {
  return {
    primitive,
    async read({ rootDir }) {
      const drivers = await importFromProject(rootDir, `@vite-hub/${primitive}/capabilities`)
      return Object.values(drivers).map(capabilities => toReport(capabilities))
    },
  }
}

const kvReader: CapabilityReader = {
  primitive: "kv",
  async read({ rootDir }) {
    const drivers = await importFromProject(rootDir, "@vite-hub/kv/capabilities")
    return Object.values(drivers).map(capabilities => toReport(capabilities))
  },
}

const sandboxReader: CapabilityReader = {
  primitive: "sandbox",
  async read({ rootDir }) {
    const drivers = await importFromProject(rootDir, "@vite-hub/sandbox/capabilities")
    return Object.values(drivers).map(capabilities => toReport(capabilities))
  },
}

const sandboxTaskReader: CapabilityReader = {
  primitive: "sandbox-task",
  async read({ rootDir }) {
    const drivers = await importFromProject(rootDir, "@vite-hub/sandbox/task/capabilities")
    return Object.values(drivers).map(capabilities => toReport(capabilities))
  },
}

/** Each primitive that reports its capabilities adds one reader here. */
export const capabilityReaders: readonly CapabilityReader[] = [kvReader, packageReader("database"), packageReader("queue"), packageReader("blob"), packageReader("schedule"), packageReader("workflow"), sandboxReader, sandboxTaskReader, packageReader("browser"), packageReader("email"), packageReader("workspace")]
