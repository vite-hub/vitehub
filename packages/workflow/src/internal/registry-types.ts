import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, relative, resolve } from "pathe"

import type { DiscoveredWorkflowDefinition } from "../types.ts"

export const workflowTypesFile = ".vitehub/workflow.d.ts"

const sourceFilePattern = /\.(?:c|m)?[jt]s$/i
const javaScriptFilePattern = /\.(?:c|m)?js$/i
const ignoreJavaScriptTypes = "// @ts-ignore JavaScript files may have no declarations when allowJs is disabled."

function importSpecifier(file: string, target: string): string {
  const path = relative(dirname(file), target)
  return path.startsWith(".") ? path : `./${path}`
}

/** Types `useWorkflow()` with the name, payload and result of each Workflow Definition (`WorkflowRegistry`). */
export function createWorkflowTypes(file: string, definitions: DiscoveredWorkflowDefinition[], importBase = "@vite-hub/workflow"): string {
  const agentEntries = definitions.filter(isAgentWorkflow).map(definition => `    ${JSON.stringify(definition.name)}: unknown`)
  const standalone = definitions.filter(definition => !isAgentWorkflow(definition))
  const registryEntries = standalone.flatMap((definition) => {
    if (!sourceFilePattern.test(definition.handler)) return [`    ${JSON.stringify(definition.name)}: import(${JSON.stringify(importBase)}).WorkflowDefinition<unknown>`]
    const moduleType = `typeof import(${JSON.stringify(importSpecifier(file, definition.handler))})`
    return [
      ...(javaScriptFilePattern.test(definition.handler) ? [`    ${ignoreJavaScriptTypes}`] : []),
      `    ${JSON.stringify(definition.name)}: ${moduleType} extends { default: infer TDefault } ? TDefault : unknown`,
    ]
  })
  return [
    `import ${JSON.stringify(importBase)}`,
    `declare module ${JSON.stringify(importBase)} {`,
    "  interface WorkflowRegistry {",
    ...registryEntries,
    "  }",
    ...(agentEntries.length ? ["  interface AgentWorkflowRegistry {", ...agentEntries, "  }"] : []),
    "}",
    "",
  ].join("\n")
}

function isAgentWorkflow(definition: DiscoveredWorkflowDefinition): boolean {
  return definition.source === "agent-workflow" || definition.source === "agent-workflow-recovery"
}

/** Writes `.vitehub/workflow.d.ts` when its contents change. */
export async function writeWorkflowTypes(root: string, definitions: DiscoveredWorkflowDefinition[], importBase = "@vite-hub/workflow"): Promise<void> {
  const file = resolve(root, workflowTypesFile)
  const contents = createWorkflowTypes(file, definitions, importBase)
  const current = await readFile(file, "utf8").catch(() => undefined)
  if (current === contents) return
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, contents, "utf8")
}
