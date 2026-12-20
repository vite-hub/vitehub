import { basename, isAbsolute, relative, resolve, sep } from "node:path"

import { listSourceFiles, resolveDefinitionScanRoots } from "@vite-hub/internal/definition-catalog"
import { deriveFromSource, readSourceText } from "@vite-hub/internal/source-files"
import { parseSync, Visitor } from "vite"

import { declaredRateLimitPolicy, normalizeRateLimitPolicy, rateLimitPolicyKey, rateLimitPolicyKeys } from "./policy.ts"

import type { ESTree } from "vite"
import type { RateLimitDeclaration, RateLimitPolicy } from "./types.ts"
import { rateLimitErrorDiagnostics } from "./error-diagnostics.ts"

const rateLimitImports = new Set(["@vite-hub/rate-limit", "vite-hub/rate-limit"])

const rateLimitGuards = ["checkRateLimit", "requireRateLimit", "useRateLimit"] as const
type RateLimitGuard = typeof rateLimitGuards[number]

function guardShape(guard: RateLimitGuard): { id: number, ordinal: string, policy: number, total: number } {
  return guard === "useRateLimit"
    ? { id: 0, ordinal: "second", policy: 1, total: 2 }
    : { id: 1, ordinal: "third", policy: 2, total: 3 }
}

interface RateLimitReference {
  name: string
  source: RateLimitDeclaration["source"]
}

interface RateLimitSourceDeclarations {
  declarations: RateLimitDeclaration[]
  references: RateLimitReference[]
}

function isRateLimitGuard(name: unknown): name is RateLimitGuard {
  return rateLimitGuards.some(guard => guard === name)
}
const ignoredSourceDirectories = new Set(["__tests__", "test", "tests"])
const nestedIgnoredSourceDirectories = new Set(["__tests__", "tests"])

function isApplicationSource(root: string, file: string): boolean {
  const segments = relative(root, file).split(/[\\/]/)
  if (segments.length > 1 && ignoredSourceDirectories.has(segments[0]!)) return false
  if (segments.slice(1, -1).some(segment => nestedIgnoredSourceDirectories.has(segment))) return false
  return !/\.(?:spec|test)\.(?:c|m)?[jt]sx?$/i.test(basename(file))
}

function location(source: string, offset: number): { column: number, line: number } {
  const before = source.slice(0, offset)
  const lines = before.split("\n")
  return { column: (lines.at(-1)?.length ?? 0) + 1, line: lines.length }
}

function declarationError(file: string, source: string, node: { start: number }, message: string): Error {
  const { column, line } = location(source, node.start)
  return rateLimitErrorDiagnostics.RATE_LIMIT_R0001({ message: `[vitehub] ${message}\n  at ${file}:${line}:${column}` })
}

interface RateLimitBindings {
  direct: Map<string, RateLimitGuard>
  namespaces: Set<string>
}

interface RateLimitScope extends RateLimitBindings {
  constants: Map<string, string | number>
  shadows: Set<string>
}

function rateLimitImportBindings(program: ESTree.Program): RateLimitBindings {
  const bindings: RateLimitBindings = { direct: new Map(), namespaces: new Set() }
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || !rateLimitImports.has(statement.source.value)) continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type" && specifier.imported.type === "Identifier" && isRateLimitGuard(specifier.imported.name)) {
        bindings.direct.set(specifier.local.name, specifier.imported.name)
      }
      if (specifier.type === "ImportNamespaceSpecifier") bindings.namespaces.add(specifier.local.name)
    }
  }
  return bindings
}

function resolveDirectGuard(name: string, scopes: RateLimitScope[]): RateLimitGuard | undefined {
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    const scope = scopes[index]!
    const guard = scope.direct.get(name)
    if (guard) return guard
    if (scope.shadows.has(name)) return undefined
  }
  return undefined
}

function resolveConstant(name: string, scopes: RateLimitScope[]): string | number | undefined {
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    const scope = scopes[index]!
    if (scope.constants.has(name)) return scope.constants.get(name)
    if (scope.shadows.has(name)) return undefined
  }
  return undefined
}

function resolveNamespace(name: string, scopes: RateLimitScope[]): boolean {
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    const scope = scopes[index]!
    if (scope.namespaces.has(name)) return true
    if (scope.shadows.has(name)) return false
  }
  return false
}

function rateLimitGuardOf(callee: ESTree.CallExpression["callee"], scopes: RateLimitScope[]): RateLimitGuard | undefined {
  if (callee.type === "Identifier") return resolveDirectGuard(callee.name, scopes)
  if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier" || !resolveNamespace(callee.object.name, scopes)) return
  const property = callee.computed
    ? callee.property.type === "Literal" ? callee.property.value : undefined
    : callee.property.type === "Identifier" ? callee.property.name : undefined
  return isRateLimitGuard(property) ? property : undefined
}

function rateLimitDynamicImport(expression: ESTree.Expression | null): boolean {
  if (!expression) return false
  const value = unwrapStaticExpression(expression)
  if (value.type !== "AwaitExpression") return false
  const imported = unwrapStaticExpression(value.argument)
  const source = imported.type === "ImportExpression" ? staticString(imported.source)?.trim() : undefined
  return Boolean(source && rateLimitImports.has(source))
}

function addDynamicRateLimitBindings(declaration: ESTree.VariableDeclaration, scope: RateLimitScope): void {
  if (declaration.kind !== "const") return
  for (const declarator of declaration.declarations) {
    if (!rateLimitDynamicImport(declarator.init)) continue
    if (declarator.id.type === "Identifier") {
      scope.namespaces.add(declarator.id.name)
      continue
    }
    if (declarator.id.type !== "ObjectPattern") continue
    for (const property of declarator.id.properties) {
      if (property.type !== "Property") continue
      const name = property.computed
        ? property.key.type === "Literal" ? property.key.value : undefined
        : property.key.type === "Identifier" ? property.key.name : undefined
      if (!isRateLimitGuard(name)) continue
      const value = property.value.type === "AssignmentPattern" ? property.value.left : property.value
      if (value.type !== "Identifier") continue
      scope.direct.set(value.name, name)
    }
  }
}

function variableDeclaration(statement: ESTree.Statement | ESTree.ModuleDeclaration): ESTree.VariableDeclaration | undefined {
  const declaration = runtimeDeclaration(statement)
  return declaration?.type === "VariableDeclaration" ? declaration : undefined
}

function addDynamicRateLimitBindingsFromStatements(statements: (ESTree.Statement | ESTree.ModuleDeclaration)[], scope: RateLimitScope): void {
  for (const statement of statements) {
    const declaration = variableDeclaration(statement)
    if (declaration) addDynamicRateLimitBindings(declaration, scope)
  }
}

function literalConstants(statements: (ESTree.Statement | ESTree.ModuleDeclaration)[]): Map<string, string | number> {
  const constants = new Map<string, string | number>()
  for (const statement of statements) {
    const declaration = variableDeclaration(statement)
    if (declaration?.kind !== "const" || declaration.declare) continue
    for (const { id, init } of declaration.declarations) {
      if (id.type !== "Identifier" || !init) continue
      const value = staticScalar(init, [])
      if (value !== undefined) constants.set(id.name, value)
    }
  }
  return constants
}

function addBindingNames(pattern: ESTree.BindingPattern | ESTree.ParamPattern, names: Set<string>): void {
  if (pattern.type === "Identifier") {
    names.add(pattern.name)
    return
  }
  if (pattern.type === "TSParameterProperty") {
    addBindingNames(pattern.parameter, names)
    return
  }
  if (pattern.type === "RestElement") {
    addBindingNames(pattern.argument, names)
    return
  }
  if (pattern.type === "AssignmentPattern") {
    addBindingNames(pattern.left, names)
    return
  }
  if (pattern.type === "ArrayPattern") {
    for (const element of pattern.elements) {
      if (element) addBindingNames(element, names)
    }
    return
  }
  for (const property of pattern.properties) {
    addBindingNames(property.type === "RestElement" ? property.argument : property.value, names)
  }
}

function hoistedVariableBindings(root: ESTree.Program | ESTree.FunctionBody): Set<string> {
  const names = new Set<string>()
  let nestedScopeDepth = 0
  const enterNestedScope = (): void => {
    nestedScopeDepth += 1
  }
  const exitNestedScope = (): void => {
    nestedScopeDepth -= 1
  }
  const program: ESTree.Program = root.type === "Program"
    ? root
    : { ...root, type: "Program", sourceType: "module", hashbang: null, parent: null }
  new Visitor({
    ArrowFunctionExpression: enterNestedScope,
    "ArrowFunctionExpression:exit": exitNestedScope,
    ClassDeclaration: enterNestedScope,
    "ClassDeclaration:exit": exitNestedScope,
    ClassExpression: enterNestedScope,
    "ClassExpression:exit": exitNestedScope,
    FunctionDeclaration: enterNestedScope,
    "FunctionDeclaration:exit": exitNestedScope,
    FunctionExpression: enterNestedScope,
    "FunctionExpression:exit": exitNestedScope,
    StaticBlock: enterNestedScope,
    "StaticBlock:exit": exitNestedScope,
    TSModuleDeclaration: enterNestedScope,
    "TSModuleDeclaration:exit": exitNestedScope,
    VariableDeclaration(declaration) {
      if (nestedScopeDepth === 0 && declaration.kind === "var" && !declaration.declare) {
        for (const declarator of declaration.declarations) addBindingNames(declarator.id, names)
      }
    },
  }).visit(program)
  return names
}

function functionBindings(node: ESTree.Function | ESTree.ArrowFunctionExpression): Set<string> {
  const names = new Set<string>()
  if (node.type === "FunctionExpression" && node.id) names.add(node.id.name)
  for (const parameter of node.params) addBindingNames(parameter, names)
  return names
}

function runtimeDeclaration(statement: ESTree.Statement | ESTree.ModuleDeclaration): ESTree.Declaration | undefined {
  if (statement.type === "ExportNamedDeclaration") return statement.declaration ?? undefined
  if (statement.type === "ExportDefaultDeclaration") {
    const declaration = statement.declaration
    if (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") return declaration
  }
  if (statement.type === "VariableDeclaration"
    || statement.type === "FunctionDeclaration"
    || statement.type === "ClassDeclaration"
    || statement.type === "TSEnumDeclaration"
    || statement.type === "TSModuleDeclaration"
    || statement.type === "TSImportEqualsDeclaration") return statement
}

function lexicalBindings(statements: (ESTree.Statement | ESTree.ModuleDeclaration)[]): Set<string> {
  const names = new Set<string>()
  for (const statement of statements) {
    const declaration = runtimeDeclaration(statement)
    if ((declaration?.type === "FunctionDeclaration" || declaration?.type === "ClassDeclaration") && declaration.id) {
      if (!declaration.declare) names.add(declaration.id.name)
    }
    if (declaration?.type === "VariableDeclaration" && declaration.kind !== "var" && !declaration.declare) {
      for (const declarator of declaration.declarations) addBindingNames(declarator.id, names)
    }
    if (declaration?.type === "TSEnumDeclaration" && !declaration.declare) names.add(declaration.id.name)
    if (declaration?.type === "TSModuleDeclaration" && !declaration.declare && !declaration.global && declaration.id.type === "Identifier") names.add(declaration.id.name)
    if (declaration?.type === "TSImportEqualsDeclaration" && declaration.importKind !== "type") names.add(declaration.id.name)
  }
  return names
}

function programBindings(program: ESTree.Program): Set<string> {
  const names = lexicalBindings(program.body)
  for (const name of hoistedVariableBindings(program)) names.add(name)
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier" || specifier.importKind !== "type") names.add(specifier.local.name)
    }
  }
  return names
}

function blockBindings(block: ESTree.BlockStatement): Set<string> {
  return lexicalBindings(block.body)
}

function scopedStatementBindings(statements: (ESTree.Statement | ESTree.ModuleDeclaration)[]): Set<string> {
  const names = lexicalBindings(statements)
  const program: ESTree.Program = { type: "Program", body: statements, sourceType: "module", hashbang: null, parent: null, start: 0, end: 0 }
  for (const name of hoistedVariableBindings(program)) names.add(name)
  return names
}

function variableBindings(declaration: ESTree.VariableDeclaration | null | undefined): Set<string> {
  const names = new Set<string>()
  for (const declarator of declaration?.declarations ?? []) addBindingNames(declarator.id, names)
  return names
}

function loopBindings(declaration: ESTree.VariableDeclaration | null | undefined): Set<string> {
  if (declaration?.kind === "var") return new Set()
  return variableBindings(declaration)
}

function switchBindings(statement: ESTree.SwitchStatement): Set<string> {
  return lexicalBindings(statement.cases.flatMap(switchCase => switchCase.consequent))
}

function staticPropertyName(property: ESTree.ObjectProperty | ESTree.ObjectMethodProperty): string | undefined {
  if (property.computed || property.kind !== "init" || property.method) return
  if (property.key.type === "Identifier") return property.key.name
  if (property.key.type === "Literal" && typeof property.key.value === "string") return property.key.value
}

function unwrapStaticExpression(expression: ESTree.Expression): ESTree.Expression {
  while (expression.type === "TSAsExpression" || expression.type === "TSSatisfiesExpression" || expression.type === "TSNonNullExpression") {
    expression = expression.expression
  }
  return expression
}

function staticString(expression: ESTree.Expression): string | undefined {
  const value = unwrapStaticExpression(expression)
  if (value.type === "Literal" && typeof value.value === "string") return value.value
  if (value.type === "TemplateLiteral" && value.expressions.length === 0) return value.quasis[0]?.value.cooked ?? value.quasis[0]?.value.raw
}

function staticScalar(expression: ESTree.Expression, scopes: RateLimitScope[]): string | number | undefined {
  const value = unwrapStaticExpression(expression)
  if (value.type === "Literal" && typeof value.value === "number") return value.value
  if (value.type === "Identifier") return resolveConstant(value.name, scopes)
  return staticString(value)
}

function staticPolicy(call: ESTree.CallExpression, guard: RateLimitGuard, scopes: RateLimitScope[], file: string, source: string): RateLimitPolicy {
  const { ordinal, policy: policyIndex } = guardShape(guard)
  const policyArgument = call.arguments[policyIndex]
  const policyNode = policyArgument?.type === "SpreadElement" ? policyArgument : policyArgument && unwrapStaticExpression(policyArgument)
  if (!policyNode || policyNode.type !== "ObjectExpression") {
    throw declarationError(file, source, call, `\`${guard}()\` requires a static options object as its ${ordinal} argument.`)
  }

  const values = new Map<string, string | number>()
  for (const property of policyNode.properties) {
    if (property.type !== "Property") {
      throw declarationError(file, source, property, `\`${guard}()\` options cannot use object spreads.`)
    }
    const name = staticPropertyName(property)
    if (name === "cost" || name === "key" || name === "keyLimit" || guard === "requireRateLimit" && (name === "message" || name === "code")) continue
    if (!name || !rateLimitPolicyKeys.has(name)) {
      throw declarationError(file, source, property, `\`${guard}()\` does not support the ${name ? `"${name}"` : "dynamic"} option.`)
    }
    const literal = staticScalar(property.value, scopes)
    if (literal === undefined) {
      throw declarationError(file, source, property.value, `\`${guard}()\` policy option "${name}" must be a static literal, or a \`const\` with a literal value in the same file.`)
    }
    values.set(name, literal)
  }

  const policy = {
    ...(values.has("algorithm") ? { algorithm: values.get("algorithm") } : {}),
    ...(values.has("enforcement") ? { enforcement: values.get("enforcement") } : {}),
    ...(values.has("failure") ? { failure: values.get("failure") } : {}),
    limit: values.get("limit"),
    window: values.get("window"),
  } as RateLimitPolicy

  try {
    return declaredRateLimitPolicy(normalizeRateLimitPolicy(policy))
  }
  catch (error) {
    throw declarationError(file, source, policyNode, error instanceof Error ? error.message : String(error))
  }
}

export function extractRateLimitDeclarations(file: string, source: string): RateLimitDeclaration[] {
  return extractRateLimitSource(file, source).declarations
}

function extractRateLimitSource(file: string, source: string): RateLimitSourceDeclarations {
  if (!rateLimitGuards.some(guard => source.includes(guard))) return { declarations: [], references: [] }
  const parsed = parseSync(file, source)
  if (parsed.errors.length > 0) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0002({ message: `[vitehub] Could not parse ${file} while collecting Rate Limits: ${parsed.errors[0]?.message}` })
  }

  const rootShadows = programBindings(parsed.program)
  const bindings = rateLimitImportBindings(parsed.program)
  for (const guard of rateLimitGuards) {
    if (!rootShadows.has(guard) && !bindings.direct.has(guard)) bindings.direct.set(guard, guard)
  }
  const declarations: RateLimitDeclaration[] = []
  const references: RateLimitReference[] = []
  const scopes: RateLimitScope[] = [{ ...bindings, constants: literalConstants(parsed.program.body), shadows: rootShadows }]
  const functionBodies = new WeakSet<ESTree.BlockStatement>()
  addDynamicRateLimitBindingsFromStatements(parsed.program.body, scopes[0]!)
  const enterScope = (shadows: Set<string>, statements: (ESTree.Statement | ESTree.ModuleDeclaration)[] = []): void => {
    scopes.push({ constants: literalConstants(statements), direct: new Map(), namespaces: new Set(), shadows })
  }
  const enterFunction = (node: ESTree.Function | ESTree.ArrowFunctionExpression): void => {
    enterScope(functionBindings(node))
    if (node.body?.type === "BlockStatement") functionBodies.add(node.body)
  }
  const exitScope = (): void => {
    scopes.pop()
  }
  const visitor = new Visitor({
    ArrowFunctionExpression: enterFunction,
    "ArrowFunctionExpression:exit": exitScope,
    BlockStatement(block) {
      enterScope(functionBodies.has(block) ? scopedStatementBindings(block.body) : blockBindings(block), block.body)
      addDynamicRateLimitBindingsFromStatements(block.body, scopes.at(-1)!)
    },
    "BlockStatement:exit": exitScope,
    CatchClause(clause) {
      const names = new Set<string>()
      if (clause.param) addBindingNames(clause.param, names)
      enterScope(names)
    },
    "CatchClause:exit": exitScope,
    ClassExpression(node) {
      enterScope(new Set(node.id ? [node.id.name] : []))
    },
    "ClassExpression:exit": exitScope,
    CallExpression(call) {
      const guard = rateLimitGuardOf(call.callee, scopes)
      if (!guard) return
      const shape = guardShape(guard)
      const handleReference = guard === "useRateLimit" && call.arguments.length === 1
      if (call.arguments.length !== shape.total && !handleReference) {
        throw declarationError(file, source, call, guard === "useRateLimit" ? "`useRateLimit()` requires a stable ID and an optional static options object." : `\`${guard}()\` requires an event, a stable ID, and a static options object.`)
      }
      const idNode = call.arguments[shape.id]
      const staticId = idNode?.type === "SpreadElement" || !idNode ? undefined : staticScalar(idNode, scopes)
      if (typeof staticId !== "string" || !staticId.trim()) {
        throw declarationError(file, source, idNode ?? call, `\`${guard}()\` requires a non-empty static string ID.`)
      }
      const id = staticId.trim()
      const sourceLocation = location(source, call.start)
      if (handleReference) {
        references.push({ name: id, source: { file, ...sourceLocation } })
        return
      }
      declarations.push({
        guard,
        name: id,
        policy: staticPolicy(call, guard, scopes, file, source),
        source: { file, ...sourceLocation },
      })
    },
    FunctionDeclaration: enterFunction,
    "FunctionDeclaration:exit": exitScope,
    FunctionExpression: enterFunction,
    "FunctionExpression:exit": exitScope,
    ForInStatement(node) {
      enterScope(node.left.type === "VariableDeclaration" ? loopBindings(node.left) : new Set())
    },
    "ForInStatement:exit": exitScope,
    ForOfStatement(node) {
      enterScope(node.left.type === "VariableDeclaration" ? loopBindings(node.left) : new Set())
    },
    "ForOfStatement:exit": exitScope,
    ForStatement(node) {
      enterScope(node.init?.type === "VariableDeclaration" ? loopBindings(node.init) : new Set())
    },
    "ForStatement:exit": exitScope,
    SwitchStatement(node) {
      enterScope(switchBindings(node), node.cases.flatMap(switchCase => switchCase.consequent))
      for (const switchCase of node.cases) addDynamicRateLimitBindingsFromStatements(switchCase.consequent, scopes.at(-1)!)
    },
    "SwitchStatement:exit": exitScope,
    StaticBlock(node) {
      enterScope(scopedStatementBindings(node.body), node.body)
      addDynamicRateLimitBindingsFromStatements(node.body, scopes.at(-1)!)
    },
    "StaticBlock:exit": exitScope,
    TSModuleBlock(node) {
      enterScope(scopedStatementBindings(node.body), node.body)
      addDynamicRateLimitBindingsFromStatements(node.body, scopes.at(-1)!)
    },
    "TSModuleBlock:exit": exitScope,
  })
  visitor.visit(parsed.program)
  return { declarations, references }
}

export interface RateLimitDiscoveryOptions {
  rootDir: string
  scanDirs?: string[]
  serverDirs?: string[]
}

interface RateLimitSourceSnapshot extends RateLimitSourceDeclarations {
  source: string
}

export function createRateLimitCatalogDiscovery(): (options: RateLimitDiscoveryOptions) => ReturnType<typeof discoverRateLimitCatalog> {
  const snapshots = new Map<string, RateLimitSourceSnapshot>()
  return (options: RateLimitDiscoveryOptions): ReturnType<typeof discoverRateLimitCatalog> => discoverRateLimitCatalog(options, snapshots)
}

function discoverRateLimitCatalog(
  options: RateLimitDiscoveryOptions,
  snapshots: Map<string, RateLimitSourceSnapshot> = new Map(),
): { declarationFiles: Set<string>, declarations: RateLimitDeclaration[] } {
  const declarations = new Map<string, RateLimitDeclaration>()
  const roots = options.serverDirs
    ? [...new Set([...options.serverDirs, ...(options.scanDirs ?? []).map(directory => resolve(options.rootDir, directory))])]
    : resolveDefinitionScanRoots(options.rootDir, options.scanDirs)
  const sourceFiles = new Set(roots.flatMap(root => {
    const path = relative(options.rootDir, root)
    const insideProject = path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)
    const exclusionRoot = options.serverDirs && insideProject ? options.rootDir : root
    return listSourceFiles(root).filter(file => isApplicationSource(exclusionRoot, file))
  }))
  for (const file of snapshots.keys()) {
    if (!sourceFiles.has(file)) snapshots.delete(file)
  }
  const declarationFiles = new Set<string>()
  const references: RateLimitReference[] = []
  for (const file of sourceFiles) {
    const source = readSourceText(file)
    const snapshot = snapshots.get(file)
    const extracted = snapshot?.source === source ? snapshot : deriveFromSource("rate-limit-declarations", file, source, () => extractRateLimitSource(file, source))
    if (extracted.declarations.length > 0 || extracted.references.length > 0) {
      declarationFiles.add(file)
      snapshots.set(file, { source, ...extracted })
    }
    else {
      snapshots.delete(file)
    }
    references.push(...extracted.references)
    for (const declaration of extracted.declarations) {
      const existing = declarations.get(declaration.name)
      if (existing && rateLimitPolicyKey(existing.policy) !== rateLimitPolicyKey(declaration.policy)) {
        throw rateLimitErrorDiagnostics.RATE_LIMIT_R0003({ message: [
          `[vitehub] Conflicting Rate Limit policies for ID "${declaration.name}":`,
          `  - ${existing.source.file}:${existing.source.line}:${existing.source.column} ${JSON.stringify(existing.policy)}`,
          `  - ${declaration.source.file}:${declaration.source.line}:${declaration.source.column} ${JSON.stringify(declaration.policy)}`,
        ].join("\n") })
      }
      if (!existing) declarations.set(declaration.name, declaration)
    }
  }
  for (const reference of references) {
    if (declarations.has(reference.name)) continue
    const { column, file, line } = reference.source
    throw rateLimitErrorDiagnostics.RATE_LIMIT_POLICY_MISSING({ message: `[vitehub] \`useRateLimit("${reference.name}")\` has no policy, because no other call declares the Rate Limit "${reference.name}".\n  at ${file}:${line}:${column}` })
  }
  return {
    declarationFiles,
    declarations: [...declarations.values()]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map(declaration => ({ ...declaration, policy: { ...declaration.policy }, source: { ...declaration.source } })),
  }
}

export function discoverRateLimitDeclarations(options: RateLimitDiscoveryOptions): RateLimitDeclaration[] {
  return discoverRateLimitCatalog(options).declarations
}
