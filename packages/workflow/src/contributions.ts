import { existsSync, statSync } from "node:fs"
import { isAbsolute } from "node:path"

import { collectContributions, describeContribution } from "@vite-hub/internal/contributions"

import { workflowErrorDiagnostics } from "./error-diagnostics.ts"

import type { CollectedContribution, ContributingPlugin, Contribution, ContributionContext, ContributionFactory } from "@vite-hub/internal/contributions"

/**
 * A Workflow Definition that another package adds from its Vite plugin. The Workflow plugin merges it with the
 * discovered files, so the registry, the generated types, the Cloudflare Workflow classes and bindings, the Vercel and
 * OpenWorkflow drivers, and inspection treat it like `server/workflows/<name>.ts`.
 *
 * The build imports the module by path, so `definition.module` must be an absolute file path or a `file:` URL, and the
 * module must `export default defineWorkflow(...)`.
 */
export type WorkflowContribution = Contribution

/** Roots that ViteHub passes to contribution factories. `root` is the Vite root. */
export type WorkflowContributionContext = ContributionContext

export type WorkflowContributionFactory = ContributionFactory<WorkflowContribution>

/** A Vite plugin that contributes Workflow Definitions through `vitehub.workflows`. */
export type WorkflowContributingPlugin = ContributingPlugin<"workflows", WorkflowContribution>

/** A validated contribution with the name of the plugin that contributed it. */
export type CollectedWorkflowContribution = CollectedContribution

const workflowNamePattern = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/i

export { describeContribution as describeWorkflowContribution }

function invalid(message: string): Error {
  return workflowErrorDiagnostics.WORKFLOW_CONTRIBUTION_INVALID({ message })
}

/**
 * Collects `vitehub.workflows` contributions from Vite plugins. Two contributions with one name fail with
 * `WORKFLOW_DEFINITION_DUPLICATE`. Invalid entries fail with `WORKFLOW_CONTRIBUTION_INVALID`.
 */
export async function collectWorkflowContributions(
  plugins: readonly unknown[] | undefined,
  context: WorkflowContributionContext,
): Promise<CollectedWorkflowContribution[]> {
  const contributions = await collectContributions(plugins, {
    checkName: name => workflowNamePattern.test(name)
      ? undefined
      : "`name` must be letters, numbers, dots, underscores, dashes, and slashes, for example \"schedule/run\".",
    context,
    duplicate: message => workflowErrorDiagnostics.WORKFLOW_DEFINITION_DUPLICATE({ message }),
    invalid,
    key: "workflows",
    kind: "Workflow",
  })
  for (const contribution of contributions) {
    const { export: exportName, module } = contribution.definition
    const prefix = `[vitehub] Plugin ${JSON.stringify(contribution.plugin)} contributed an invalid Workflow:`
    if (!isAbsolute(module)) {
      throw invalid(`${prefix} \`definition.module\` of Workflow ${JSON.stringify(contribution.name)} must be an absolute file path or a file: URL.`)
    }
    if (exportName !== "default") {
      throw invalid(`${prefix} Workflow ${JSON.stringify(contribution.name)} uses \`definition.export: ${JSON.stringify(exportName)}\`. Workflow Definitions must be the default export.`)
    }
    if (!existsSync(module) || !statSync(module).isFile()) {
      throw invalid(`${prefix} the module of Workflow ${JSON.stringify(contribution.name)} is not a file: ${module}`)
    }
  }
  return contributions
}
