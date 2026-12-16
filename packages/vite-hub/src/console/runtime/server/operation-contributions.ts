import { assertConsoleSectionOperations } from "@vite-hub/internal/operation-console-sections"
import { createOperationRegistry, installOperationRegistry, operationsOf } from "@vite-hub/internal/operations"

import { consoleFeatureFix } from "./feature-operations.ts"
import { consoleOperations, consoleViewerOperation } from "./operations.ts"

import type { ConsoleViewerBundle } from "../definitions.ts"
import type { CollectedConsoleSection } from "@vite-hub/internal/operation-console-sections"
import type { AnyOperation, OperationRegistry } from "@vite-hub/internal/operations"

export interface ConsoleOperationContribution {
  /** The export of the contributed module: one operation or a list of them. */
  operations: unknown
  /** The path of an app operation file, such as `reports/list`, that names an operation without a `name`. */
  path?: string
  plugin?: string
}

interface InstalledContribution {
  operations: readonly AnyOperation[]
  plugin?: string
}

const contributionKey: unique symbol = Symbol.for("vitehub.console.operations")
const scope = globalThis as typeof globalThis & { [contributionKey]?: { contributed: readonly InstalledContribution[], heldBack: ReadonlySet<string>, registry: OperationRegistry } }

let builtin: OperationRegistry | undefined

/**
 * Install the operations of the app: the glue operations of `vite-hub`, and the ones of each configured primitive and
 * Vite plugin. The generated Console runtime calls this when it loads. Agent tools load it through
 * `installedOperationRegistry()`, so they need no prior RPC call. An operation that runs app code is registered only
 * when `console.invoke` is on. Without options, nothing is held back. The sections that plugins declare are checked
 * against the operations first, so a section that would call another plugin's operation fails before any request.
 */
export function installConsoleOperations(contributed: readonly ConsoleOperationContribution[] = [], options: { invoke?: boolean, sections?: readonly CollectedConsoleSection[], viewers?: readonly ConsoleViewerBundle[] } = {}): OperationRegistry {
  const heldBack = new Set<string>()
  const installed = contributed.map(entry => ({
    operations: operationsOf(entry.operations, entry.path).filter((operation) => {
      if (!operation.invoke || options.invoke !== false) return true
      heldBack.add(operation.name)
      return false
    }),
    ...(entry.plugin ? { plugin: entry.plugin } : {}),
  }))
  const own = options.viewers?.length ? [...consoleOperations, consoleViewerOperation(options.viewers)] : consoleOperations
  const sources = [{ operations: own, plugin: "vite-hub" }, ...installed]
  assertConsoleSectionOperations(options.sections ?? [], sources)
  const registry = createOperationRegistry(sources, { unknown: unknownConsoleOperation })
  scope[contributionKey] = { contributed: installed, heldBack, registry }
  installOperationRegistry(registry)
  return registry
}

/** Whether the app has the operation `name` but holds it back, because it runs app code and `console.invoke` is off. */
export function isHeldBackConsoleOperation(name: string): boolean {
  return scope[contributionKey]?.heldBack.has(name) === true
}

/** The installed operations. Without an install, the glue operations of `vite-hub`, built once. */
export function consoleOperationRegistry(): OperationRegistry {
  const installed = scope[contributionKey]
  if (installed) return installed.registry
  builtin ??= createOperationRegistry([{ operations: consoleOperations, plugin: "vite-hub" }], { unknown: unknownConsoleOperation })
  return builtin
}

/** Why the app has no operation `name`: it runs app code while `console.invoke` is off, or its feature is off. */
function unknownConsoleOperation(name: string): { fix: string, why: string } {
  if (isHeldBackConsoleOperation(name)) return { fix: "Set `console: { invoke: true }` in `vitehub()`, then build and deploy the app again.", why: `\`${name}\` runs app code, so the app has it only when \`console.invoke\` is on.` }
  const featureFix = consoleFeatureFix(name)
  if (featureFix) return { fix: `${featureFix} Then restart the dev server, or build and deploy the app again.`, why: `This app does not serve \`${name}\`, because its feature is off.` }
  return { fix: "Use a Console or `vitehub` CLI of the same ViteHub version as the app.", why: `This app has no operation named \`${name}\`.` }
}
