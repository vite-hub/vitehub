/**
 * Compiles a Workflow file (`export default defineWorkflow({ run(event, step) { ... } })`) into Workflow DevKit source.
 * `run` moves into an exported `"use workflow"` function. Each `step.do()` callback moves to a module-level
 * `"use step"` function with a literal `maxRetries`. The values of `run` that the callback reads go to the step as its
 * input, because DevKit runs the step in another process. DevKit's own transform (`applySwcTransform`) then reads the
 * directives.
 *
 * We move the callbacks ourselves for two reasons. DevKit reads `maxRetries` from the registered step function, and a
 * step nested in a workflow function has no place for it. And DevKit 5.x renames a captured variable in the step body
 * but not in a function nested in that body, so `items.map(item => event.payload[item])` in a nested step reads an
 * undefined `event`.
 */
import { walk } from "@vite-hub/internal/build/scan-module"

import { checkWorkflowSource } from "./workflow-rules.ts"

export interface VercelStepTransformOptions {
  /** The Workflow name. It is `event.name` in `run`. */
  name: string
  /** The name of the exported `"use workflow"` function. */
  exportName: string
  /** The import path of `runtime/vercel-step.ts`, which runs in the workflow sandbox. */
  workflowRuntime: string
  /** The import path of `runtime/vercel-step-attempt.ts`, which runs in the step handler. */
  stepRuntime: string
  /** Changes the specifier of each static import and re-export, such as to move a relative path to the output folder. */
  importPath?: (specifier: string) => string
}

export interface VercelCompiledStep {
  /** The step name when it is a literal. */
  name?: string
  /** The name of the generated `"use step"` function. DevKit shows it in the step ID. */
  functionName: string
  maxRetries: number
  /** The values of `run` that the step receives as input. */
  captured: string[]
}

export interface VercelStepTransformResult {
  code: string
  steps: VercelCompiledStep[]
}

function functionName(name: string | undefined, index: number, taken: Set<string>): string {
  const label = (name ?? "").replace(/[^\w$]+/g, "_").replace(/^_+|_+$/g, "")
  const base = label ? `step_${label}` : `step${index}`
  let candidate = base
  for (let suffix = 2; taken.has(candidate); suffix++) candidate = `${base}_${suffix}`
  taken.add(candidate)
  return candidate
}

/** Compiles the Workflow file `file` for Workflow DevKit. Throws when `checkWorkflowSource()` rejects the file. */
export function transformVercelWorkflowSource(source: string, file: string, options: VercelStepTransformOptions): VercelStepTransformResult {
  const { module, property, run, statement, steps: checked } = checkWorkflowSource(source, file)

  const taken = new Set<string>([options.exportName])
  walk(module.program, (node) => {
    if (node.type === "Identifier") taken.add(node.name)
  })
  const edits: { start: number, end: number, text: string }[] = []
  const steps: VercelCompiledStep[] = []
  const hoisted: string[] = []

  for (const { callback, captured, maxRetries, name } of checked) {
    const fn = functionName(name, steps.length, taken)
    steps.push({ captured, functionName: fn, maxRetries, ...(name === undefined ? {} : { name }) })
    edits.push({ end: callback.end, start: callback.start, text: `__vitehubCompiledStep(${fn}, ${captured.length ? `{ ${captured.join(", ")} }` : "{}"})` })
    hoisted.push([
      `async function ${fn}(__vitehubInput) {`,
      `  "use step"`,
      ...(captured.length ? [`  const { ${captured.join(", ")} } = __vitehubInput.captured`] : []),
      `  return await __vitehubRunStep(__vitehubInput, ${module.source.slice(callback.start, callback.end)})`,
      `}`,
      `${fn}.maxRetries = ${maxRetries}`,
    ].join("\n"))
  }

  const importPath = options.importPath
  const importEdits = importPath
    ? module.program.body.flatMap((node) => {
        const source = node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration" ? node.source : undefined
        return source ? [{ end: source.end, start: source.start, text: JSON.stringify(importPath(source.value)) }] : []
      })
    : []
  const rewrite = (start: number, end: number) => {
    let text = module.source.slice(start, end)
    for (const edit of importEdits.filter(edit => edit.start >= start && edit.end <= end).sort((left, right) => right.start - left.start)) {
      text = text.slice(0, edit.start - start) + edit.text + text.slice(edit.end - start)
    }
    return text
  }

  let runText = module.source.slice(run.start, run.end)
  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    runText = runText.slice(0, edit.start - run.start) + edit.text + runText.slice(edit.end - run.start)
  }
  if (property.node.type === "Property" && property.node.method) runText = `${run.async ? "async " : ""}function${run.generator ? "*" : ""} ${runText}`

  const workflow = [
    `export async function ${options.exportName}(__vitehubInput) {`,
    `  "use workflow"`,
    `  const __vitehubRun = await __vitehubStartRun(__vitehubInput, ${JSON.stringify(options.name)})`,
    `  return await (${runText})(__vitehubRun.event, __vitehubRun.step)`,
    `}`,
  ].join("\n")
  const imports = [
    `import { compiledStep as __vitehubCompiledStep, startVercelRun as __vitehubStartRun } from ${JSON.stringify(options.workflowRuntime)}`,
    ...(steps.length ? [`import { runVercelStep as __vitehubRunStep } from ${JSON.stringify(options.stepRuntime)}`] : []),
  ]
  const code = `${imports.join("\n")}\n${rewrite(0, statement.start)}${[workflow, ...hoisted].join("\n\n")}${rewrite(statement.end, module.source.length)}`
  return { code, steps }
}
