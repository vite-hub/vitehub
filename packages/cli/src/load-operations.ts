import { flattenPluginOptions } from "@vite-hub/internal/contributions"
import { collectOperationContributions, createOperationRegistry } from "@vite-hub/internal/operations"
import { loadOperationContributions } from "@vite-hub/internal/operations-vite"

import { cliErrorDiagnostics } from "./error-diagnostics.ts"

import type { ViteHubCliContext } from "@vite-hub/internal/cli"
import type { AnyOperation } from "@vite-hub/internal/operations"
import type { OperationModuleResolution } from "@vite-hub/internal/operations-vite"

/**
 * Reads every contributed operation of the resolved plugins. Node imports each module first. When Node cannot load it,
 * Vite loads it with the resolution of the app, so relative imports without an extension, the aliases, and the tsconfig
 * paths of the Vite config work. A module that fails to load is reported on stderr.
 */
export async function loadCliOperations(plugins: readonly unknown[], resolution: OperationModuleResolution, stderr: ViteHubCliContext["stderr"]) {
  const contributions = await collectOperationContributions(await flattenPluginOptions(plugins))
  const loaded = await loadOperationContributions(contributions, resolution)
  const sources: Array<{ operations: AnyOperation[], plugin: string }> = []
  let complete = true
  for (const [index, contribution] of contributions.entries()) {
    const result = loaded[index]!
    if (result.status === "fulfilled") {
      sources.push({ operations: result.value, plugin: contribution.plugin })
      continue
    }
    complete = false
    const reason = result.reason instanceof Error ? result.reason.message : String(result.reason)
    stderr.write(`${(await import("@vite-hub/runtime")).formatRuntimeDiagnosticError(cliErrorDiagnostics.CLI_OPERATIONS_LOAD_FAILED({ export: contribution.export, module: contribution.module, plugin: contribution.plugin, reason }))}\n`)
  }
  return { complete, operations: createOperationRegistry(sources).operations }
}
