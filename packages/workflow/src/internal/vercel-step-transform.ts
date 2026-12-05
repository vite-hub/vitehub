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
import { argumentExpression, defaultExportExpression, findDefaultExportCall, findProperty, scanModule, staticString, staticValue, walk } from "@vite-hub/internal/build/scan-module"

import type { Expression, Node } from "@vite-hub/internal/build/scan-module"
import type { ESTree } from "vite"

import { workflowErrorDiagnostics } from "../error-diagnostics.ts"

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

const defaultRetryLimit = 3

type FunctionNode = ESTree.Function | ESTree.ArrowFunctionExpression

function fail(file: string, message: string): Error {
  return workflowErrorDiagnostics.WORKFLOW_VERCEL_RUN_UNSUPPORTED({ file, reason: message })
}

function isFunction(node: Node): node is FunctionNode {
  return node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression" || node.type === "FunctionDeclaration"
}

function bindingNames(pattern: Node | null | undefined, names: string[] = []): string[] {
  if (!pattern) return names
  if (pattern.type === "Identifier") names.push(pattern.name)
  else if (pattern.type === "ObjectPattern") for (const property of pattern.properties) bindingNames(property.type === "RestElement" ? property.argument : property.value, names)
  else if (pattern.type === "ArrayPattern") for (const element of pattern.elements) bindingNames(element, names)
  else if (pattern.type === "RestElement") bindingNames(pattern.argument, names)
  else if (pattern.type === "AssignmentPattern") bindingNames(pattern.left, names)
  else if (pattern.type === "TSParameterProperty") bindingNames(pattern.parameter, names)
  return names
}

function lexicalNames(statements: readonly Node[]): string[] {
  return statements.flatMap((statement) => {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (!declaration) return []
    if (declaration.type === "VariableDeclaration" && declaration.kind !== "var") return declaration.declarations.flatMap(declarator => bindingNames(declarator.id))
    if ((declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") && declaration.id) return [declaration.id.name]
    return []
  })
}

function varNames(body: Node): string[] {
  const names: string[] = []
  walk(body, (node) => {
    if (node !== body && isFunction(node)) return false
    if (node.type === "VariableDeclaration" && node.kind === "var") for (const declarator of node.declarations) bindingNames(declarator.id, names)
  })
  return names
}

const typeKeys = new Set(["returnType", "typeAnnotation", "typeArguments", "typeParameters"])
const expressionWrappers = new Set(["TSAsExpression", "TSInstantiationExpression", "TSNonNullExpression", "TSSatisfiesExpression", "TSTypeAssertion"])

function freeNames(root: Node): Set<string> {
  const free = new Set<string>()
  const visit = (node: Node, scope: readonly ReadonlySet<string>[]): void => {
    const child = (value: Node | null | undefined, inner = scope) => {
      if (value) visit(value, inner)
    }
    const withScope = (names: Iterable<string>) => [...scope, new Set(names)]
    const pattern = (value: Node | null | undefined, inner: readonly ReadonlySet<string>[]): void => {
      if (!value) return
      if (value.type === "AssignmentPattern") {
        pattern(value.left, inner)
        child(value.right, inner)
      }
      else if (value.type === "ObjectPattern") {
        for (const property of value.properties) {
          if (property.type === "RestElement") pattern(property.argument, inner)
          else {
            if (property.computed) child(property.key, inner)
            pattern(property.value, inner)
          }
        }
      }
      else if (value.type === "ArrayPattern") for (const element of value.elements) pattern(element, inner)
      else if (value.type === "RestElement") pattern(value.argument, inner)
    }

    switch (node.type) {
      case "Identifier":
        if (!scope.some(names => names.has(node.name))) free.add(node.name)
        return
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        const names = node.params.flatMap(param => bindingNames(param))
        if (node.type === "FunctionExpression" && node.id) names.push(node.id.name)
        if (node.body?.type === "BlockStatement") names.push(...varNames(node.body), ...lexicalNames(node.body.body))
        const inner = withScope(names)
        for (const param of node.params) pattern(param, inner)
        if (node.body?.type === "BlockStatement") for (const statement of node.body.body) child(statement, inner)
        else child(node.body, inner)
        return
      }
      case "BlockStatement":
      case "StaticBlock": {
        const inner = withScope(lexicalNames(node.body))
        for (const statement of node.body) child(statement, inner)
        return
      }
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement": {
        const head = node.type === "ForStatement" ? node.init : node.left
        const inner = head?.type === "VariableDeclaration" && head.kind !== "var" ? withScope(head.declarations.flatMap(declarator => bindingNames(declarator.id))) : scope
        if (node.type === "ForStatement") {
          child(node.init, inner)
          child(node.test, inner)
          child(node.update, inner)
        }
        else {
          child(node.left, inner)
          child(node.right, inner)
        }
        child(node.body, inner)
        return
      }
      case "CatchClause": {
        const inner = withScope(bindingNames(node.param))
        pattern(node.param, inner)
        child(node.body, inner)
        return
      }
      case "ClassDeclaration":
      case "ClassExpression": {
        const inner = node.id ? withScope([node.id.name]) : scope
        child(node.superClass, inner)
        child(node.body, inner)
        return
      }
      case "VariableDeclarator":
        pattern(node.id, scope)
        child(node.init)
        return
      case "MemberExpression":
        child(node.object)
        if (node.computed) child(node.property)
        return
      case "Property":
      case "MethodDefinition":
      case "PropertyDefinition":
      case "AccessorProperty":
        if (node.computed) child(node.key)
        child(node.value)
        return
      case "LabeledStatement":
        child(node.body)
        return
      case "BreakStatement":
      case "ContinueStatement":
      case "MetaProperty":
        return
    }
    if (node.type.startsWith("TS")) {
      if (expressionWrappers.has(node.type) && "expression" in node && typeof node.expression === "object") child(node.expression)
      return
    }
    // SAFETY: AST nodes are plain objects. Reading their fields by key only selects child nodes and arrays.
    const fields = node as unknown as Record<string, unknown>
    for (const key in fields) {
      const value = fields[key]
      if (typeKeys.has(key) || typeof value !== "object" || value === null) continue
      for (const item of Array.isArray(value) ? value : [value]) {
        if (typeof item === "object" && item !== null && "type" in item && typeof item.type === "string") child(item as Node)
      }
    }
  }
  visit(root, [])
  return free
}

function declaredNames(run: FunctionNode): Set<string> {
  const names = new Set<string>()
  walk(run, (node) => {
    if (isFunction(node)) {
      for (const param of node.params) for (const name of bindingNames(param)) names.add(name)
      if (node.id) names.add(node.id.name)
    }
    else if (node.type === "VariableDeclarator") for (const name of bindingNames(node.id)) names.add(name)
    else if (node.type === "ClassDeclaration" && node.id) names.add(node.id.name)
    else if (node.type === "CatchClause") for (const name of bindingNames(node.param)) names.add(name)
  })
  return names
}

function readMaxRetries(file: string, step: string, options: Expression | undefined): number {
  if (options === undefined) return defaultRetryLimit
  if (options.type !== "ObjectExpression") throw fail(file, `Write the options of step.do(${step}) as an object literal. The build reads \`retries.limit\` from it.`)
  const retries = findProperty(options, "retries")
  if (retries === undefined) return defaultRetryLimit
  if (retries.value?.type !== "ObjectExpression") throw fail(file, `Write \`retries\` of step.do(${step}) as an object literal. The build reads \`retries.limit\` from it.`)
  const limit = findProperty(retries.value, "limit")
  if (limit === undefined) return defaultRetryLimit
  const value = limit.value === undefined ? undefined : staticValue(limit.value)
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw fail(file, `Write \`retries.limit\` of step.do(${step}) as a whole number literal, such as \`limit: 5\`.`)
  return value
}

function functionName(name: string | undefined, index: number, taken: Set<string>): string {
  const base = (name ?? "").replace(/[^\w$]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(?=\d)/, "_") || `step${index}`
  let candidate = base
  for (let suffix = 2; taken.has(candidate); suffix++) candidate = `${base}_${suffix}`
  taken.add(candidate)
  return candidate
}

/** Compiles the Workflow file `file` for Workflow DevKit. Throws when `run` uses `step.do()` in a way DevKit cannot run. */
export function transformVercelWorkflowSource(source: string, file: string, options: VercelStepTransformOptions): VercelStepTransformResult {
  const module = scanModule(source, file)
  if (module.errors.length) throw fail(file, module.errors.map(error => error.message).join("\n"))
  const exported = defaultExportExpression(module)
  const definition = exported?.type === "ObjectExpression" ? exported : findDefaultExportCall(module, ["defineWorkflow"])?.options
  const statement = module.program.body.find(node => node.type === "ExportDefaultDeclaration")
  if (!definition || !statement) throw fail(file, "Default-export `defineWorkflow({ run })` with an object literal.")
  const property = findProperty(definition, "run")
  const run = property?.value
  if (!property || !run || (run.type !== "FunctionExpression" && run.type !== "ArrowFunctionExpression")) {
    throw fail(file, "Write `run` in the `defineWorkflow()` object, as `async run(event, step) { ... }`.")
  }
  const stepParam = run.params[1]
  if (stepParam && stepParam.type !== "Identifier") throw fail(file, "Name the second parameter of `run`, such as `step`. Do not destructure it.")

  const taken = new Set<string>([options.exportName])
  walk(module.program, (node) => {
    if (node.type === "Identifier") taken.add(node.name)
  })
  const runNames = declaredNames(run)
  const edits: { start: number, end: number, text: string }[] = []
  const steps: VercelCompiledStep[] = []
  const hoisted: string[] = []

  if (stepParam && run.body) {
    walk(run.body, (node) => {
      if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression" || node.callee.computed) return
      const { object, property: method } = node.callee
      if (object.type !== "Identifier" || object.name !== stepParam.name || method.type !== "Identifier" || method.name !== "do") return
      const label = module.source.slice(node.arguments[0]?.start ?? node.start, node.arguments[0]?.end ?? node.end)
      if (node.arguments.length < 2 || node.arguments.length > 3 || node.arguments.some(argument => argument.type === "SpreadElement")) {
        throw fail(file, `Call step.do(${label}) with a name, optional options, and a callback.`)
      }
      // SAFETY: The checks above rule out spread arguments, so each argument is an expression.
      const callback = node.arguments.at(-1) as Expression
      const name = staticString(argumentExpression(node.arguments[0]))
      const maxRetries = readMaxRetries(file, label, node.arguments.length === 3 ? argumentExpression(node.arguments[1]) : undefined)
      if (callback.type === "Identifier" ? runNames.has(callback.name) : !isFunction(callback)) {
        throw fail(file, `Write the callback of step.do(${label}) inline, or import it. A function made in \`run\` cannot move to the step.`)
      }
      const captured = [...freeNames(callback)].filter(name => runNames.has(name)).sort()
      if (captured.includes(stepParam.name)) throw fail(file, `Call \`${stepParam.name}\` methods only in \`run\`, not in the callback of step.do(${label}).`)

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
      return false
    })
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
