/**
 * The rules of a Workflow file, the same for every driver. `checkWorkflowSource()` reads the file and throws
 * `WORKFLOW_VERCEL_RUN_UNSUPPORTED` when `run` cannot work on the Vercel build: `run` is not written inline in
 * `defineWorkflow()`, `step` is not a plain name, a `step.do()` call has the wrong shape, `retries.limit` is not a
 * literal, or a callback uses a value that cannot move to a step. The build runs it for every driver, so a Workflow file
 * that is valid on one host is valid on all hosts. It returns what it found, so the Vercel transform reads the file once.
 * It generates no code.
 */
import { argumentExpression, defaultExportExpression, findDefaultExportCall, findProperty, scanModule, staticString, staticValue, walk } from "@vite-hub/internal/build/scan-module"

import type { Expression, Node, ScannedModule } from "@vite-hub/internal/build/scan-module"
import type { ESTree } from "vite"

import { workflowErrorDiagnostics } from "../error-diagnostics.ts"

const defaultRetryLimit = 3

type FunctionNode = ESTree.Function | ESTree.ArrowFunctionExpression

export interface WorkflowStepCall {
  /** The source text of the first argument. */
  label: string
  /** The step name when it is a literal. */
  name?: string
  callback: Expression
  maxRetries: number
  /** The values of `run` that the callback reads. */
  captured: string[]
}

export interface CheckedWorkflow {
  module: ScannedModule
  /** The `export default` statement. */
  statement: Node
  /** The `run` property of the Workflow definition. */
  property: NonNullable<ReturnType<typeof findProperty>>
  run: FunctionNode
  /** The name of the second parameter of `run`. */
  stepName?: string
  steps: WorkflowStepCall[]
}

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
    if (node !== body && (isFunction(node) || node.type === "StaticBlock")) return false
    if (node.type === "VariableDeclaration" && node.kind === "var") for (const declarator of node.declarations) bindingNames(declarator.id, names)
  })
  return names
}

const typeKeys = new Set(["returnType", "typeAnnotation", "typeArguments", "typeParameters"])
const expressionWrappers = new Set(["TSAsExpression", "TSInstantiationExpression", "TSNonNullExpression", "TSSatisfiesExpression", "TSTypeAssertion"])

type Scope = readonly ReadonlySet<string>[]

function walkScoped(root: Node, enter: (node: Node, scope: Scope) => false | void): void {
  const visit = (node: Node, scope: Scope): void => {
    if (enter(node, scope) === false) return
    const child = (value: Node | null | undefined, inner = scope) => {
      if (value) visit(value, inner)
    }
    const withScope = (names: Iterable<string>) => [...scope, new Set(names)]
    const pattern = (value: Node | null | undefined, inner: Scope): void => {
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
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        const names = node.params.flatMap(param => bindingNames(param))
        if (node.type === "FunctionExpression" && node.id) names.push(node.id.name)
        const inner = withScope(names)
        for (const param of node.params) pattern(param, inner)
        if (node.body?.type === "BlockStatement") child(node.body, [...inner, new Set(varNames(node.body))])
        else child(node.body, inner)
        return
      }
      case "BlockStatement":
      case "StaticBlock": {
        const inner = withScope([...lexicalNames(node.body), ...(node.type === "StaticBlock" ? varNames(node) : [])])
        for (const statement of node.body) child(statement, inner)
        return
      }
      case "SwitchStatement": {
        child(node.discriminant)
        const inner = withScope(lexicalNames(node.cases.flatMap(clause => clause.consequent)))
        for (const clause of node.cases) child(clause, inner)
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
        // SAFETY: An object with a string `type` field in the AST is a node.
        if (typeof item === "object" && item !== null && "type" in item && typeof item.type === "string") child(item as Node)
      }
    }
  }
  visit(root, [])
}

function freeNames(root: Node): Set<string> {
  const free = new Set<string>()
  walkScoped(root, (node, scope) => {
    if (node.type === "Identifier" && !scope.some(names => names.has(node.name))) free.add(node.name)
  })
  return free
}

function hasSpread(object: ESTree.ObjectExpression): boolean {
  return object.properties.some(property => property.type === "SpreadElement")
}

function assertStepUsedOnlyForCalls(body: Node, stepName: string, file: string): void {
  const called = new Set<Node>()
  walk(body, (node) => {
    if (node.type === "CallExpression" && node.callee.type === "MemberExpression" && !node.callee.computed && node.callee.property.type === "Identifier") called.add(node.callee.object)
  })
  walk(body, (node, parent) => {
    if (node.type === "TSTypeAliasDeclaration" || node.type === "TSInterfaceDeclaration" || node.type === "TSClassImplements") return false
    if (parent && "typeAnnotation" in parent && parent.typeAnnotation === node) return false
    if (node.type === "TSTypeParameterInstantiation" || node.type === "TSTypeParameterDeclaration" || node.type === "TSTypeAnnotation") return false
    if (node.type !== "Identifier" || node.name !== stepName || called.has(node)) return
    if (parent?.type === "MemberExpression" && parent.property === node && !parent.computed) return
    if (parent?.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand) return
    throw fail(file, `Use \`${stepName}\` only to call its methods in \`run\`, such as \`${stepName}.do(name, callback)\` or \`${stepName}.sleep(name, duration)\`. Do not pass it to a function, save it in a variable, or read a method without calling it. The build cannot move such a call to a step.`)
  })
}

function readMaxRetries(file: string, step: string, options: Expression | undefined): number {
  if (options === undefined) return defaultRetryLimit
  if (options.type !== "ObjectExpression") throw fail(file, `Write the options of step.do(${step}) as an object literal. The build reads \`retries.limit\` from it.`)
  if (hasSpread(options)) throw fail(file, `Do not spread into the options of step.do(${step}). Write \`retries\` and \`timeout\` in the object literal, because the build reads \`retries.limit\` from it.`)
  const retries = findProperty(options, "retries")
  if (retries === undefined) return defaultRetryLimit
  if (retries.value?.type !== "ObjectExpression") throw fail(file, `Write \`retries\` of step.do(${step}) as an object literal. The build reads \`retries.limit\` from it.`)
  if (hasSpread(retries.value)) throw fail(file, `Do not spread into \`retries\` of step.do(${step}). Write \`limit\`, \`delay\` and \`backoff\` in the object literal, because the build reads \`retries.limit\` from it.`)
  const limit = findProperty(retries.value, "limit")
  if (limit === undefined) return defaultRetryLimit
  const value = limit.value === undefined ? undefined : staticValue(limit.value)
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw fail(file, `Write \`retries.limit\` of step.do(${step}) as a whole number literal, such as \`limit: 5\`.`)
  return value
}

/** Checks the Workflow file `file` against the rules and returns what it found. Throws on the first broken rule. */
export function checkWorkflowSource(source: string, file: string): CheckedWorkflow {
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

  const steps: WorkflowStepCall[] = []
  if (stepParam && run.body) {
    assertStepUsedOnlyForCalls(run.body, stepParam.name, file)
    walkScoped(run, (node, scope) => {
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
      const isRunBinding = (name: string) => scope.some(names => names.has(name))
      if (callback.type === "Identifier" ? isRunBinding(callback.name) : !isFunction(callback)) {
        throw fail(file, `Write the callback of step.do(${label}) inline, or import it. A function made in \`run\` cannot move to the step.`)
      }
      const captured = [...freeNames(callback)].filter(isRunBinding).sort()
      if (captured.includes(stepParam.name)) throw fail(file, `Call \`${stepParam.name}\` methods only in \`run\`, not in the callback of step.do(${label}).`)
      steps.push({ callback, captured, label, maxRetries, ...(name === undefined ? {} : { name }) })
      return false
    })
  }
  return { module, property, run, statement, stepName: stepParam?.name, steps }
}
