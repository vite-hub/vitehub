import { readdirSync } from "node:fs"
import { basename, dirname, extname, isAbsolute, relative, resolve } from "node:path"
import { transformWithOxc } from "vite"

import { createDirectoryDefinitionSource, discoverDefinitions, isGitRepositoryDirectory, listMatchingFiles, mergeDefinitions, normalizeSuffixDefinitionName } from "@vite-hub/internal/definition-catalog"
import { argumentExpression, exportNames, findProperty, moduleTokens, objectProperties, scanModuleText, scanSourceFile, staticValue, unwrapExpression, walk } from "@vite-hub/internal/build/scan-module"
import { createModuleSuffixDefinitionSource } from "@vite-hub/internal/build/suffix-definitions"
import { deriveFromSource, readSourceText } from "@vite-hub/internal/source-files"
import { agentExportTargets, agentModuleBindings, flatAgentProjectSourceRoot } from "@vite-hub/internal/build/colocated-agent-files"
import { isRunnerName, resolveBuildRunner } from "@vite-hub/internal/deployment"

import type { CallExpression, Expression, Node, ObjectExpression, Program, ScannedModule } from "@vite-hub/internal/build/scan-module"

import type { DiscoveredAgentDefinition } from "./types.ts"
import { agentDiagnostics } from "./agent-diagnostics.ts"
import { hasAgentModuleTrait } from "./internal/agent-module-traits.ts"

const agentSuffixPattern = /\.agent\.(?:c|m)?[jt]s$/i
const folderAgentPattern = /^agent\.(?:c|m)?[jt]s$/i
const evalDefinitionPattern = /^(?:.+\.)?eval\.(?:c|m)?[jt]s$/i
const indexDefinitionPattern = /^index\.(?:c|m)?[jt]s$/i
const colocatedAgentResourceDirectories = new Set(["skills"])
const maxAgentNameLength = 512

export const agentEvalFileConvention = {
  include: [
    "**/*.eval.?(m)ts",
    "**/eval.?(m)ts",
    "**/*.eval.tsx",
    "**/eval.tsx",
  ],
  pattern: /^(?:.+\.)?eval\.(?:m?ts|tsx)$/,
}

export function createAgentEvalInclude(rootDirs: string[]): string[] {
  return [...new Set(rootDirs.flatMap((rootDir) => {
    const root = resolve(rootDir)
      .replace(/\\/g, "/")
      .replace(/([*?[\]{}()!])/g, "\\$1")
    return agentEvalFileConvention.include.map(pattern => `${root}/${pattern}`)
  }))].sort()
}

function isColocatedAgentResourcePath(path: string): boolean {
  return colocatedAgentResourceDirectories.has(path.split("/")[0] || "")
}

function isEvalDefinitionFile(file: string): boolean {
  return evalDefinitionPattern.test(basename(file))
}

export function discoverAgentEvalFiles(rootDirs: string[]): string[] {
  return [...new Set(rootDirs.flatMap(rootDir =>
    listMatchingFiles(resolve(rootDir), file => agentEvalFileConvention.pattern.test(file)),
  ))].sort()
}

function normalizeDiscoveredAgentName(name: string): string {
  const normalized = name.trim()
  if (normalized.length > maxAgentNameLength) {
    throw agentDiagnostics.AGENT_R0401({ message: "[vitehub] Agent names cannot exceed 512 characters." })
  }
  return normalized
}

function normalizeSuffixAgentName(rootDir: string, file: string) {
  const name = normalizeSuffixDefinitionName(rootDir, file, agentSuffixPattern, { stripPrefix: "src/" })
  return name.startsWith("server/") ? undefined : name.trim()
}

function stripComments(source: string) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
}

/**
 * Splits Agent source into tokens. Literals stay single tokens so their punctuation cannot change object depth, and
 * identifier escapes are decoded because they name the same bindings at runtime.
 */
export function tokenizeAgentSource(source: string, file?: string): { tokens: string[], lineBreaks: Set<number> } {
  return moduleTokens(scanModuleText(source, file ?? "module.ts"))
}

/** The specifiers of the static imports and re-exports that load a value. Type-only ones are left out. */
export function valueModuleSpecifiers(source: string, file: string): string[] {
  const specifiers: string[] = []
  for (const statement of scanModuleText(source, file).program.body) {
    if (statement.type === "ImportDeclaration") {
      if (statement.importKind === "type") continue
      if (statement.specifiers.length && statement.specifiers.every(specifier => specifier.type === "ImportSpecifier" && specifier.importKind === "type")) continue
      specifiers.push(statement.source.value)
    }
    else if (statement.type === "ExportAllDeclaration") {
      if (statement.exportKind !== "type") specifiers.push(statement.source.value)
    }
    else if (statement.type === "ExportNamedDeclaration" && statement.source) {
      if (statement.exportKind === "type") continue
      if (statement.specifiers.length && statement.specifiers.every(specifier => specifier.exportKind === "type")) continue
      specifiers.push(statement.source.value)
    }
  }
  return specifiers
}

/** Whether an Agent module statically imports a value from a package subpath that declares the `processHost` trait. */
export function usesProcessHostPreset(source: string, file: string): boolean {
  return valueModuleSpecifiers(source, file).some(specifier => hasAgentModuleTrait(specifier, file, "processHost"))
}

type PresetEdge = { source: string, name: string | undefined }
type PresetValue = PresetEdge | Node
type RelativeModuleResolver = (specifier: string, importer: string) => Promise<string | undefined>

function processHostBindings(program: Program) {
  const imports: PresetEdge[] = []
  const locals = new Map<string, PresetValue>()
  const exports = new Map<string, PresetValue>()
  const stars: string[] = []
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration" && statement.importKind !== "type") {
      const source = statement.source.value
      if (!statement.specifiers.length) imports.push({ source, name: undefined })
      for (const specifier of statement.specifiers) {
        if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue
        const name = specifier.type === "ImportSpecifier" ? exportName(specifier.imported)
          : specifier.type === "ImportDefaultSpecifier" ? "default" : undefined
        const edge = { source, name }
        locals.set(specifier.local.name, edge)
        imports.push(edge)
      }
    }
    if (statement.type === "ExportAllDeclaration" && statement.exportKind !== "type") {
      const name = statement.exported && exportName(statement.exported)
      if (name) exports.set(name, { source: statement.source.value, name: undefined })
      else stars.push(statement.source.value)
    }
    if (statement.type === "ExportDefaultDeclaration") exports.set("default", statement.declaration)
    if (statement.type === "ExportNamedDeclaration" && statement.exportKind !== "type") {
      for (const specifier of statement.specifiers) {
        const name = exportName(specifier.exported)
        if (name === undefined || specifier.exportKind === "type") continue
        exports.set(name, statement.source
          ? { source: statement.source.value, name: exportName(specifier.local) } : specifier.local)
      }
    }
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (declaration?.type !== "VariableDeclaration" || declaration.declare) continue
    for (const binding of declaration.declarations) {
      if (binding.id.type !== "Identifier" || !binding.init) continue
      locals.set(binding.id.name, binding.init)
      if (statement.type === "ExportNamedDeclaration") exports.set(binding.id.name, binding.init)
    }
  }
  return { imports, locals, exports, stars }
}

export async function discoverProcessHostAgentNames(definitions: readonly DiscoveredAgentDefinition[], resolveRelative: RelativeModuleResolver): Promise<string[]> {
  const modules = new Map<string, ReturnType<typeof processHostBindings>>()
  function readModule(file: string) {
    const cached = modules.get(file)
    if (cached) return cached
    const bindings = processHostBindings(scanSourceFile(file).program)
    modules.set(file, bindings)
    return bindings
  }
  async function usesPreset(file: string) {
    const seen = new Set<string>()
    async function follow(file: string, edge: PresetEdge): Promise<boolean> {
      if (/[?#]/.test(edge.source)) return false
      if (hasAgentModuleTrait(edge.source, file, "processHost")) return true
      if (!edge.source.startsWith("./") && !edge.source.startsWith("../")) return false
      const dependency = await resolveRelative(edge.source, file)
      return dependency !== undefined && isAbsolute(dependency) && !/[?#]/.test(dependency)
        && /^\.(?:[cm]?[jt]s|[jt]sx)$/.test(extname(dependency)) && fromExport(dependency, edge.name)
    }
    async function fromExport(file: string, name: string | undefined): Promise<boolean> {
      const key = JSON.stringify([file, name])
      if (seen.has(key)) return false
      seen.add(key)
      const bindings = readModule(file)
      const value = name === undefined ? undefined : bindings.exports.get(name)
      if (value) return fromValue(file, value, new Set())
      if (name === "default") return false
      if (name === undefined) for (const value of bindings.exports.values()) {
        if (await fromValue(file, value, new Set())) return true
      }
      for (const source of bindings.stars) if (await follow(file, { source, name })) return true
      return false
    }
    async function fromValue(file: string, value: PresetValue, seenLocals: Set<string>): Promise<boolean> {
      if (!("type" in value)) return follow(file, value)
      const identifiers = new Set<string>()
      walk(value, (node, parent) => {
        if (node.type === "TSTypeAnnotation" || node.type === "TSTypeReference") return false
        if (node.type !== "Identifier") return
        if (parent?.type === "MemberExpression" && parent.property === node && !parent.computed) return
        if (parent?.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand) return
        identifiers.add(node.name)
      })
      const { locals } = readModule(file)
      for (const identifier of identifiers) {
        if (seenLocals.has(identifier)) continue
        seenLocals.add(identifier)
        const local = locals.get(identifier)
        if (local && await fromValue(file, local, seenLocals)) return true
      }
      return false
    }
    for (const edge of readModule(file).imports) if (await follow(file, edge)) return true
    return fromExport(file, "default")
  }
  const names: string[] = []
  for (const definition of definitions) if (!definition.runner && await usesPreset(definition.handler)) names.push(definition.name)
  return names.sort()
}

const agentEntries = new Set(["@vite-hub/agent", "vite-hub/agent"])

function exportName(node: { type: "Identifier", name: string } | { type: "Literal", value: unknown }): string | undefined {
  return node.type === "Identifier" ? node.name : typeof node.value === "string" ? node.value : undefined
}

type Binding =
  | { kind: "value", init: Expression, scope: Scope }
  | { kind: "factory" | "namespace" | "opaque" }

interface Scope {
  bindings: Map<string, Binding>
  parent?: Scope
}

function patternNames(pattern: Node | null): string[] {
  if (!pattern) return []
  switch (pattern.type) {
    case "Identifier": return [pattern.name]
    case "ObjectPattern": return pattern.properties.flatMap(property => patternNames(property.type === "RestElement" ? property.argument : property.value))
    case "ArrayPattern": return pattern.elements.flatMap(element => patternNames(element))
    case "AssignmentPattern": return patternNames(pattern.left)
    case "RestElement": return patternNames(pattern.argument)
    case "TSParameterProperty": return patternNames(pattern.parameter)
    default: return []
  }
}

function statementNames(statement: Node): string[] {
  if (statement.type === "VariableDeclaration") return statement.declarations.flatMap(declarator => patternNames(declarator.id))
  if ((statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration") && statement.id) return [statement.id.name]
  return []
}

function assignedNames(program: Node): Set<string> {
  const names = new Set<string>()
  walk(program, (node) => {
    const targets = node.type === "AssignmentExpression" ? patternNames(node.left)
      : node.type === "UpdateExpression" ? patternNames(node.argument)
        : (node.type === "ForInStatement" || node.type === "ForOfStatement") && node.left.type !== "VariableDeclaration" ? patternNames(node.left)
            : []
    for (const name of targets) names.add(name)
  })
  return names
}

function declareBindings(scope: Scope, statement: Node, assigned: ReadonlySet<string>): void {
  if (statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration") {
    if (statement.declaration) declareBindings(scope, statement.declaration, assigned)
    return
  }
  if (statement.type === "ImportDeclaration") {
    if (statement.importKind === "type") return
    const agentEntry = agentEntries.has(statement.source.value)
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue
      const kind = !agentEntry ? "opaque"
        : specifier.type === "ImportNamespaceSpecifier" ? "namespace"
          : specifier.type === "ImportSpecifier" && exportName(specifier.imported) === "defineAgent" ? "factory" : "opaque"
      scope.bindings.set(specifier.local.name, { kind })
    }
    return
  }
  if (statement.type === "VariableDeclaration") {
    const reassignable = statement.kind === "let" || statement.kind === "var"
    for (const declarator of statement.declarations) {
      if (declarator.id.type === "Identifier" && declarator.init && !(reassignable && assigned.has(declarator.id.name))) {
        scope.bindings.set(declarator.id.name, { kind: "value", init: declarator.init, scope })
      }
      else for (const name of patternNames(declarator.id)) scope.bindings.set(name, { kind: "opaque" })
    }
    return
  }
  for (const name of statementNames(statement)) scope.bindings.set(name, { kind: "opaque" })
}

function openScope(node: Node, parent: Scope, assigned: ReadonlySet<string>): Scope | undefined {
  const scope: Scope = { bindings: new Map(), parent }
  let names: string[]
  switch (node.type) {
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression": names = node.params.flatMap(parameter => patternNames(parameter)); break
    case "BlockStatement":
    case "StaticBlock":
      for (const statement of node.body) declareBindings(scope, statement, assigned)
      return scope
    case "ForStatement": names = node.init ? statementNames(node.init) : []; break
    case "ForInStatement":
    case "ForOfStatement": names = statementNames(node.left); break
    case "CatchClause": names = patternNames(node.param); break
    default: return
  }
  for (const name of names) scope.bindings.set(name, { kind: "opaque" })
  return scope
}

function lookupBinding(scope: Scope | undefined, name: string): Binding | undefined {
  for (; scope; scope = scope.parent) {
    const binding = scope.bindings.get(name)
    if (binding) return binding
  }
}

function resolveValue(node: Expression, scope: Scope, seen = new Set<Binding>()): { node: Expression, scope: Scope } {
  node = unwrapExpression(node)
  const binding = node.type === "Identifier" ? lookupBinding(scope, node.name) : undefined
  if (binding?.kind !== "value" || seen.has(binding)) return { node, scope }
  seen.add(binding)
  return resolveValue(binding.init, binding.scope, seen)
}

function isAgentFactory(callee: Expression, scope: Scope): boolean {
  const { node, scope: at } = resolveValue(callee, scope)
  if (node.type === "Identifier") {
    const binding = lookupBinding(at, node.name)
    return binding ? binding.kind === "factory" : node.name === "defineAgent"
  }
  return node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier" && node.property.name === "defineAgent"
    && node.object.type === "Identifier" && lookupBinding(at, node.object.name)?.kind === "namespace"
}

interface AgentFactoryCall {
  call: CallExpression
  scope: Scope
}

interface AgentModule {
  calls: AgentFactoryCall[]
  module: ScannedModule
  scope: Scope
}

function readAgentModule(source: string, file: string): AgentModule {
  const module = scanModuleText(source, file)
  const assigned = assignedNames(module.program)
  const scope: Scope = { bindings: new Map() }
  for (const statement of module.program.body) declareBindings(scope, statement, assigned)
  const calls: AgentFactoryCall[] = []
  const visit = (node: Node, outer: Scope): void => {
    const inner = openScope(node, outer, assigned) ?? outer
    if (node.type === "CallExpression" && node.callee.type !== "Super" && isAgentFactory(node.callee, inner)) calls.push({ call: node, scope: inner })
    walk(node, (child) => {
      if (child === node) return
      visit(child, inner)
      return false
    })
  }
  visit(module.program, scope)
  return { calls, module, scope }
}

function agentOptions({ call, scope }: AgentFactoryCall): { node: ObjectExpression, scope: Scope } | undefined {
  const argument = argumentExpression(call.arguments[0])
  if (!argument) return
  const { node, scope: at } = resolveValue(argument, scope)
  return node.type === "ObjectExpression" ? { node, scope: at } : undefined
}

function defaultAgentCalls({ calls, module, scope }: AgentModule, binding = "default"): (AgentFactoryCall | undefined)[] | undefined {
  let exported: Expression | undefined
  for (const statement of module.program.body) {
    if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration
      if (declaration.type !== "FunctionDeclaration" && declaration.type !== "ClassDeclaration" && declaration.type !== "TSInterfaceDeclaration") exported = unwrapExpression(declaration)
    }
    else if (statement.type === "ExportNamedDeclaration" && !statement.source) {
      for (const specifier of statement.specifiers) {
        if (exportName(specifier.exported) === "default" && specifier.local.type === "Identifier") exported = specifier.local
      }
    }
  }
  const results = (expression: Expression, at: Scope, seen: Set<Binding>): (AgentFactoryCall | undefined)[] => {
    const { node, scope: from } = resolveValue(expression, at, seen)
    if (node.type === "ConditionalExpression") return [...results(node.consequent, from, new Set(seen)), ...results(node.alternate, from, new Set(seen))]
    return [calls.find(entry => entry.call === node)]
  }
  if (binding !== "default") exported = agentModuleBindings(module, binding).exported
  return exported && results(exported, scope, new Set())
}

function declaresOwnedWorkspace(options: ObjectExpression, scope: Scope): boolean {
  const property = findProperty(options, "workspace")?.value
  if (property === undefined) return false
  const workspace = resolveValue(property, scope)
  const value = staticValue(workspace.node)
  if (value === undefined || value === null || typeof value === "string") return false
  if (workspace.node.type !== "ObjectExpression") return true
  const name = findProperty(workspace.node, "name")?.value
  return name === undefined || typeof staticValue(resolveValue(name, workspace.scope).node) !== "string"
}

function isWorkspaceAgentDefinition(source: string, file: string): boolean {
  const agentModule = readAgentModule(source, file)
  return (defaultAgentCalls(agentModule) ?? agentModule.calls).some((call) => {
    const options = call && agentOptions(call)
    return options !== undefined && declaresOwnedWorkspace(options.node, options.scope)
  })
}

function agentLiteral(definition: DiscoveredAgentDefinition, name: string): { value: unknown } | undefined {
  const seen = new Set<string>()
  function literals(expression: Expression, scope: Scope, visited = new Set<Binding>()): ({ value: unknown } | undefined)[] {
    const { node, scope: at } = resolveValue(expression, scope, visited)
    if (node.type === "ConditionalExpression") {
      return [...literals(node.consequent, at, new Set(visited)), ...literals(node.alternate, at, new Set(visited))]
    }
    if (node.type !== "ObjectExpression" || !findProperty(node, name)) return [undefined]
    return [{ value: literalOption(node, name, at) }]
  }
  function read(file: string, binding: string): ({ value: unknown } | undefined)[] {
    const key = JSON.stringify([file, binding])
    if (seen.has(key)) return [undefined]
    seen.add(key)
    const source = readSourceText(file)
    const targets = agentExportTargets(file, source, binding)
    const values = targets.map(target => target && read(target.file, target.name))
    seen.delete(key)
    if (values.every(value => value !== undefined)) return values.flat()
    const agentModule = readAgentModule(source, file)
    const calls = defaultAgentCalls(agentModule, binding) ?? (binding === "default" ? agentModule.calls : [])
    if (!calls.length) return [undefined]
    return calls.flatMap((call, index) => {
      if (values[index]) return values[index]
      const argument = call && argumentExpression(call.call.arguments[0])
      return call && argument ? literals(argument, call.scope) : [undefined]
    })
  }
  const values = read(definition.handler, "default")
  const declared = values.find(value => value !== undefined)
  if (name === "runner" && declared && values.some(value => value?.value !== declared.value)) {
    throw agentDiagnostics.AGENT_RUNNER_INVALID({ agent: definition.name, file: definition.handler })
  }
  return declared
}

export function selectRunnerAgents(definitions: DiscoveredAgentDefinition[]): DiscoveredAgentDefinition[] {
  const target = resolveBuildRunner()
  return definitions.flatMap((definition) => {
    const declared = agentLiteral(definition, "runner")
    if (!declared) return target ? [] : [definition]
    const runner = declared.value
    if (!isRunnerName(runner)) throw agentDiagnostics.AGENT_RUNNER_INVALID({ agent: definition.name, file: definition.handler })
    if (target) return runner === target ? [definition] : []
    return [{ handler: definition.handler, name: definition.name, runner, source: definition.source === "vite-suffix" ? "vite-suffix" : "server-agents" }]
  })
}

/** The options of the Agent that stands in for an Agent of a runner in the app build. */
export function runnerAgentOptions(definition: DiscoveredAgentDefinition): Record<string, unknown> {
  const literals = ["name", "description", "version"].flatMap((name) => {
    const value = agentLiteral(definition, name)?.value
    return typeof value === "string" ? [[name, value]] : []
  })
  return { ...Object.fromEntries(literals), driver: "external", runner: definition.runner }
}

/** The start offsets of the options objects of the `defineAgent()` calls in a module. */
export function discoverAgentOptionsStarts(source: string, file: string): Set<number> {
  return new Set(readAgentModule(source, file).calls.flatMap(call => agentOptions(call)?.node.start ?? []))
}

const channelAuthorityCalls = new Set(["browser", "email", "git", "gmail", "operations"])

function calleeName(call: CallExpression): string | undefined {
  const callee = unwrapExpression(call.callee as Expression)
  if (callee.type === "Identifier") return callee.name
  if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") return callee.property.name
}

function callOptions(call: CallExpression, scope: Scope): ObjectExpression | undefined {
  const argument = argumentExpression(call.arguments[0])
  if (!argument) return
  const { node } = resolveValue(argument, scope)
  return node.type === "ObjectExpression" ? node : undefined
}

const chatAdapterCalls = new Set(["discord", "slack", "teams", "telegram"])
const writeModeCalls = new Set(["blob", "db", "defineCapability", "forge", "kv", "workspaceShell"])

const presetsWithoutDeclaredWebhookPaths = new Map<string, ReadonlySet<string>>([
  ["@vite-hub/presets/labeller", new Set(["labeller"])],
  ["vite-hub/presets/labeller", new Set(["labeller"])],
  ["@vite-hub/presets/babysitter", new Set(["babysitter"])],
  ["vite-hub/presets/babysitter", new Set(["babysitter"])],
  ["@vite-hub/presets/workspace", new Set(["workspace", "default"])],
  ["vite-hub/presets/workspace", new Set(["workspace", "default"])],
])
export const capabilitiesWithoutDeclaredWebhookPaths = new Set([
  "access", "agentPlugins", "blob", "browser", "budget", "channelDelivery", "content", "db", "diagnostics", "email", "fetch", "forge", "forms",
  "git", "gmail", "i18n", "inputCommands", "kv", "mcp", "memory", "openapi", "operations", "otlp", "page", "papercuts", "progressSummary",
  "quotas", "rateLimit", "sandbox", "skills", "title", "transcribe", "usage", "webSearch", "workspaceShell",
])
const capabilityModules = new Set(["@vite-hub/agent/capabilities", "vite-hub/agent/capabilities"])
const channelAdapterModules = new Set([
  "@vite-hub/agent/channels",
  "vite-hub/agent/channels",
  "@vite-hub/channels",
  "vite-hub/channels",
  "@vite-hub/channels/adapters",
  "vite-hub/channels/adapters",
])
const webhookPathlessChannelAdapters = new Set(["gmail"])
const webhookOptionChannelAdapters = new Set(["bitbucket", "discord", "gitea", "github", "gitlab", "slack", "teams", "telegram"])
const directWebhookPathChannelAdapters = new Set(["stripe", "webhook"])

type ImportedBinding = { source: string, imported: string }

function collectValueImports(program: Program): Map<string, ImportedBinding> {
  const imports = new Map<string, ImportedBinding>()
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue
    const source = statement.source.value
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue
      const imported = specifier.type === "ImportSpecifier"
        ? exportName(specifier.imported)
        : specifier.type === "ImportDefaultSpecifier" ? "default" : "*"
      if (imported) imports.set(specifier.local.name, { source, imported })
    }
  }
  return imports
}

function resolveImportedBinding(expression: Expression, scope: Scope, imports: ReadonlyMap<string, ImportedBinding>): ImportedBinding | undefined {
  const { node, scope: at } = resolveValue(expression, scope)
  if (node.type === "Identifier") {
    const binding = lookupBinding(at, node.name)
    if (binding && binding.kind === "value") return
    return imports.get(node.name)
  }
  if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier" && node.object.type === "Identifier") {
    const target = resolveImportedBinding(node.object, at, imports)
    if (target?.imported === "*") return { source: target.source, imported: node.property.name }
  }
}

function webhookRegistrationMayDeclarePaths(expression: Expression): boolean {
  const node = unwrapExpression(expression)
  if (typeof staticValue(node) === "boolean") return false
  if (node.type === "ArrayExpression") {
    return node.elements.some(element => !element || element.type === "SpreadElement" || webhookRegistrationMayDeclarePaths(element))
  }
  if (node.type === "ObjectExpression" && literalProperties(node)) {
    return findProperty(node, "path") !== undefined || findProperty(node, "aliases") !== undefined
  }
  return true
}

function channelMayDeclareWebhookPaths(expression: Expression, scope: Scope, imports: ReadonlyMap<string, ImportedBinding>): boolean {
  const node = unwrapExpression(expression)
  if (node.type !== "CallExpression" || node.callee.type === "Super") return true
  const imported = resolveImportedBinding(node.callee, scope, imports)
  if (!imported || !channelAdapterModules.has(imported.source)) return true
  const adapter = imported.imported
  if (webhookPathlessChannelAdapters.has(adapter)) return false
  const direct = directWebhookPathChannelAdapters.has(adapter)
  if (adapter !== "channelAdapter" && !direct && !webhookOptionChannelAdapters.has(adapter)) return true
  if (node.arguments.length === 0) return false
  const options = argumentExpression(node.arguments[adapter === "channelAdapter" ? 1 : 0])
  if (!options || options.type !== "ObjectExpression" || !literalProperties(options)) return true
  if (findProperty(options, "triggers")) return true
  if (direct) return webhookRegistrationMayDeclarePaths(options)
  const webhooks = findProperty(options, "webhooks")?.value
  return webhooks !== undefined && webhookRegistrationMayDeclarePaths(webhooks)
}

function capabilityMayDeclareWebhookPaths(expression: Expression, scope: Scope, imports: ReadonlyMap<string, ImportedBinding>): boolean {
  const node = unwrapExpression(expression)
  if (node.type !== "CallExpression" || node.callee.type === "Super") return true
  const imported = resolveImportedBinding(node.callee, scope, imports)
  return !imported || !capabilityModules.has(imported.source) || !capabilitiesWithoutDeclaredWebhookPaths.has(imported.imported)
}

function isUndefinedExpression(node: Expression, scope: Scope): boolean {
  return node.type === "Identifier" && node.name === "undefined" && !lookupBinding(scope, "undefined")
}

function agentOptionsMayDeclareWebhookPaths(options: ObjectExpression, scope: Scope, imports: ReadonlyMap<string, ImportedBinding>): boolean {
  if (!literalProperties(options) || findProperty(options, "configure")) return true
  const parent = findProperty(options, "extends")?.value
  if (parent !== undefined) {
    const resolvedParent = resolveValue(parent, scope)
    if (!isUndefinedExpression(resolvedParent.node, resolvedParent.scope)) {
      const imported = resolveImportedBinding(parent, scope, imports)
      const knownPathlessPreset = imported ? presetsWithoutDeclaredWebhookPaths.get(imported.source)?.has(imported.imported) === true : false
      if (!knownPathlessPreset && agentExpressionMayDeclareWebhookPaths(parent, scope, imports)) return true
    }
  }
  const capabilities = findProperty(options, "capabilities")?.value
  if (capabilities !== undefined) {
    const pathless = isUndefinedExpression(capabilities, scope) || (capabilities.type === "ArrayExpression" && capabilities.elements.every(element =>
      element && element.type !== "SpreadElement" && !capabilityMayDeclareWebhookPaths(element, scope, imports)))
    if (!pathless) return true
  }
  const triggers = findProperty(options, "triggers")?.value
  if (triggers !== undefined) {
    const empty = isUndefinedExpression(triggers, scope) || (triggers.type === "ObjectExpression" && triggers.properties.length === 0)
    if (!empty) return true
  }
  const channels = findProperty(options, "channels")?.value
  if (channels !== undefined) {
    if (isUndefinedExpression(channels, scope)) return false
    if (channels.type === "ArrayExpression") {
      if (channels.elements.length) return true
    }
    else if (channels.type === "ObjectExpression") {
      if (!literalProperties(channels)) return true
      for (const property of objectProperties(channels)) {
        if (!property.value || channelMayDeclareWebhookPaths(property.value, scope, imports)) return true
      }
    }
    else {
      return true
    }
  }
  return false
}

function agentExpressionMayDeclareWebhookPaths(expression: Expression, scope: Scope, imports: ReadonlyMap<string, ImportedBinding>): boolean {
  const node = unwrapExpression(expression)
  if (node.type === "ConditionalExpression") {
    return agentExpressionMayDeclareWebhookPaths(node.consequent, scope, imports)
      || agentExpressionMayDeclareWebhookPaths(node.alternate, scope, imports)
  }
  if (node.type === "ObjectExpression") return agentOptionsMayDeclareWebhookPaths(node, scope, imports)
  if (node.type === "CallExpression" && node.callee.type !== "Super" && isAgentFactory(node.callee, scope)) {
    const argument = argumentExpression(node.arguments[0])
    return argument?.type !== "ObjectExpression" || agentOptionsMayDeclareWebhookPaths(argument, scope, imports)
  }
  return true
}

function agentFileMayDeclareWebhookPaths(source: string, file: string): boolean {
  const agentModule = readAgentModule(source, file)
  if (agentModule.module.errors.length) return true
  let exported: Expression | undefined
  for (const statement of agentModule.module.program.body) {
    if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration
      if (declaration.type !== "FunctionDeclaration" && declaration.type !== "ClassDeclaration" && declaration.type !== "TSInterfaceDeclaration") exported = unwrapExpression(declaration)
    }
    else if (statement.type === "ExportNamedDeclaration" && !statement.source) {
      for (const specifier of statement.specifiers) {
        if (exportName(specifier.exported) === "default" && specifier.local.type === "Identifier") exported = specifier.local
      }
    }
  }
  if (!exported) return true
  return agentExpressionMayDeclareWebhookPaths(exported, agentModule.scope, collectValueImports(agentModule.module.program))
}

/**
 * Whether any discovered server Agent might declare a custom webhook path or alias at runtime.
 * Conservative: returns `true` for any dynamic, spread, or unrecognized Agent definition so the global
 * `declared-webhook-route` middleware is only omitted when every Agent is provably free of custom webhook paths.
 */
export function agentsMayDeclareWebhookPaths(definitions: readonly DiscoveredAgentDefinition[]): boolean {
  return definitions.some(definition => !definition.runner && agentFileMayDeclareWebhookPaths(readSourceText(definition.handler), definition.handler))
}

function resolveProperty(options: ObjectExpression, name: string, scope: Scope): Expression | undefined {
  const value = findProperty(options, name)?.value
  return value && resolveValue(value, scope).node
}

function literalOption(options: ObjectExpression, name: string, scope: Scope) {
  const value = resolveProperty(options, name, scope)
  return value && staticValue(value)
}

function literalProperties(options: ObjectExpression): boolean {
  return options.properties.every(property => property.type === "Property" && !property.computed)
}

function capabilityCalls(value: Expression | undefined, scope: Scope): AgentFactoryCall[] | undefined {
  if (!value) return []
  const { node, scope: at } = resolveValue(value, scope)
  if (node.type !== "ArrayExpression") return
  const calls: AgentFactoryCall[] = []
  for (const element of node.elements) {
    if (!element || element.type === "SpreadElement") return
    const entry = resolveValue(element, at)
    if (entry.node.type !== "CallExpression") return
    calls.push({ call: entry.node, scope: entry.scope })
  }
  return calls
}

function chatAdapterCapabilities(value: Expression, scope: Scope): AgentFactoryCall[] | undefined {
  const { node, scope: at } = resolveValue(value, scope)
  if (node.type !== "CallExpression") return
  const name = calleeName(node) ?? ""
  const options = callOptions(node, at)
  if (node.arguments.length && (!options || !literalProperties(options))) return
  if (options && literalOption(options, "messages", at) === false) return
  const capabilities = capabilityCalls(options && findProperty(options, "capabilities")?.value, at)
  if (chatAdapterCalls.has(name)) return capabilities
  if (name !== "defineChannel" || !options || !capabilities) return
  const adapter = findProperty(options, "adapter")?.value
  const adapterCapabilities = adapter && chatAdapterCapabilities(adapter, at)
  if (adapterCapabilities) return findProperty(options, "capabilities") ? capabilities : adapterCapabilities
}

function namedChatAdapterCapabilities(file: string): AgentFactoryCall[] | undefined {
  const { module, scope } = readAgentModule(readSourceText(file), file)
  const exported = module.program.body.find(statement => statement.type === "ExportDefaultDeclaration")
  if (!exported || exported.declaration.type === "FunctionDeclaration" || exported.declaration.type === "ClassDeclaration" || exported.declaration.type === "TSInterfaceDeclaration") return
  return chatAdapterCapabilities(exported.declaration, scope)
}

function chatHasWebhooks(options: ObjectExpression, scope: Scope): boolean {
  if (!literalProperties(options)) return false
  const webhooks = resolveProperty(options, "webhooks", scope)
  if (webhooks && (webhooks.type !== "ObjectExpression" || !literalProperties(webhooks))) return false
  if (webhooks?.properties.some(property => {
    if (property.type !== "Property") return false
    const value = resolveValue(property.value as Expression, scope).node
    return value.type === "ObjectExpression" || (value.type === "ArrayExpression" && value.elements.some(element => element?.type === "ObjectExpression"))
  })) return true
  const platforms = resolveProperty(options, "platforms", scope)
  return platforms?.type === "ObjectExpression" && literalProperties(platforms) && !findProperty(platforms, "resolve")
    && objectProperties(platforms).some(({ key }) => key !== undefined && (!webhooks || !findProperty(webhooks, key)))
}

function admitsChat(options: ObjectExpression | undefined): boolean {
  return options === undefined || !literalProperties(options) || findProperty(options, "chat") !== undefined
}

function isResolver(value: Expression | undefined): boolean {
  return value?.type === "ArrowFunctionExpression" || value?.type === "FunctionExpression"
}

function holdsStaticChannelAuthority(call: CallExpression, scope: Scope): boolean {
  const name = calleeName(call)
  if (!name) return false
  if (channelAuthorityCalls.has(name)) return true
  const argument = argumentExpression(call.arguments[0])
  if (name === "transcribe" && argument && isResolver(resolveValue(argument, scope).node)) return true
  const options = callOptions(call, scope)
  if (!options) return false
  if (!literalProperties(options)) return false
  if (writeModeCalls.has(name)) return literalOption(options, "mode", scope) === "write"
  if (name === "skills") return literalOption(options, "shellExecution", scope) === "write"
  if (name === "mcp") {
    const servers = resolveProperty(options, "servers", scope)
    return servers?.type === "ObjectExpression" && literalProperties(servers) && objectProperties(servers).some(({ value }) => {
      const server = value && resolveValue(value, scope).node
      return isResolver(server) || (server?.type === "ObjectExpression" && literalProperties(server) && typeof literalOption(server, "connection", scope) === "string")
    })
  }
  if (name === "openapi") return typeof literalOption(options, "connection", scope) === "string"
  if (name === "transcribe") return resolveProperty(options, "artifacts", scope)?.type === "ObjectExpression"
  return false
}

/**
 * The Capabilities that give an Agent the owner's authority when the Agent has adapter Channels and no `access({ chat })`.
 * Channels refuse every author of such an Agent. ViteHub reads the `defineAgent()` options without running the module,
 * so a `capabilities` resolver function or a Capability built elsewhere is not checked here.
 */
export function discoverOpenChannelAuthority(source: string, file: string, namedChannels: ReadonlyMap<string, string> = new Map()): string[] {
  const names = new Set<string>()
  for (const call of readAgentModule(source, file).calls) {
    const options = agentOptions(call)
    if (!options || !literalProperties(options.node)) continue
    const capabilities = capabilityCalls(findProperty(options.node, "capabilities")?.value, options.scope)
    if (!capabilities) continue
    const channels: AgentFactoryCall[][] = []
    const channelValue = findProperty(options.node, "channels")?.value
    if (channelValue) {
      const { node, scope } = resolveValue(channelValue, options.scope)
      if (node.type === "ObjectExpression" && literalProperties(node)) {
        for (const property of node.properties) {
          if (property.type !== "Property") continue
          const channel = chatAdapterCapabilities(property.value as Expression, scope)
          if (channel) channels.push(channel)
        }
      }
      if (node.type === "ArrayExpression") {
        for (const entry of node.elements) {
          if (entry?.type !== "Literal" || typeof entry.value !== "string") continue
          const handler = namedChannels.get(entry.value)
          const channel = handler && namedChatAdapterCapabilities(handler)
          if (channel) channels.push(channel)
        }
      }
    }
    const chat = capabilities.find(entry => calleeName(entry.call) === "chat")
    const chatOptions = chat && callOptions(chat.call, chat.scope)
    if (chat && chatOptions && chatHasWebhooks(chatOptions, chat.scope)) channels.push([])
    for (const channel of channels) {
      const calls = [...capabilities, ...channel]
      if (calls.some(entry => calleeName(entry.call) === "access" && admitsChat(callOptions(entry.call, entry.scope)))) continue
      for (const entry of calls) {
        if (holdsStaticChannelAuthority(entry.call, entry.scope)) names.add(calleeName(entry.call) ?? "")
      }
    }
  }
  return [...names].sort()
}

/**
 * True for a folder Agent, `agents/<name>/agent.ts` or `agents/<name>/index.ts`. Only a folder Agent can get its
 * Workspace from discovery.
 */
export function isFolderAgentDefinition(definition: Pick<DiscoveredAgentDefinition, "handler" | "name" | "source">): boolean {
  const file = basename(definition.handler)
  return definition.source !== "vite-suffix"
    && (folderAgentPattern.test(file) || indexDefinitionPattern.test(file))
    && dirname(definition.handler).replace(/\\/g, "/").endsWith(`/${definition.name}`)
}

function isAgentDefinitionSource(source: string): boolean {
  const stripped = stripComments(source)
  return /\bdefineAgent\s*\(/.test(stripped)
    || /\bexport\s*\{\s*default\s*\}\s*from\b/.test(stripped)
    || /\bexport\s+default\s+\w*Agent\b/.test(stripped)
}

function isInsideFolderAgent(file: string, folderAgentDirs: Set<string>): boolean {
  const directory = dirname(file)
  if (folderAgentDirs.has(directory) && indexDefinitionPattern.test(basename(file))) return false
  if (isAgentDefinitionSource(readSourceText(file))) return false
  for (const agentDir of folderAgentDirs) {
    const path = relative(agentDir, directory)
    if (path === "" || (!path.startsWith("..") && path !== "..")) return true
  }
  return false
}

function isWorkspaceSourceConfig(file: string, folderAgentDirs: Set<string>): boolean {
  const directory = dirname(file)
  for (const agentDir of folderAgentDirs) {
    const path = relative(agentDir, directory).replace(/\\/g, "/")
    if (!path || path.startsWith("../") || path === "..") continue
    if (path.split("/")[0] === "workspace") return true
  }
  return false
}

function discoverFolderAgentDefinitions(scanDirs: string[]): DiscoveredAgentDefinition[] {
  const candidates: DiscoveredAgentDefinition[] = []

  const walk = (agentsRoot: string, current: string) => {
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    }
    catch (error) {
      // SAFETY: Node filesystem errors expose `code`; other errors simply fail this comparison.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return
      throw error
    }

    for (const entry of entries) {
      const file = resolve(current, entry.name)
      if (entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith(".")) {
        if (isGitRepositoryDirectory(file)) continue
        walk(agentsRoot, file)
        continue
      }

      if (!entry.isFile() || (!folderAgentPattern.test(basename(file)) && !indexDefinitionPattern.test(basename(file)))) continue
      const source = readSourceText(file)
      const agent = normalizeDiscoveredAgentName(relative(agentsRoot, dirname(file)).replace(/\\/g, "/"))
      if (!agent || agent === ".") continue
      const workspace = isWorkspaceAgentDefinition(source, file)
      candidates.push({
        handler: file,
        name: agent,
        source: workspace ? "server-agent-workspace" : "server-agents",
        workspace: workspace ? agent : undefined,
      })
    }
  }

  for (const scanDir of scanDirs) {
    walk(resolve(scanDir, "agents"), resolve(scanDir, "agents"))
  }

  const ownedResourceEntries = new Set(candidates.flatMap(definition => candidates.some(parent => {
    if (parent === definition) return false
    const path = relative(dirname(parent.handler), dirname(definition.handler)).replace(/\\/g, "/")
    return isColocatedAgentResourcePath(path)
  }) ? [definition.handler] : []))
  const nestedHelperIndexes = new Set(candidates.flatMap(definition => indexDefinitionPattern.test(basename(definition.handler))
    && !isAgentDefinitionSource(readSourceText(definition.handler))
    && candidates.some((parent) => {
      if (parent === definition) return false
      const path = relative(dirname(parent.handler), dirname(definition.handler)).replace(/\\/g, "/")
      return path !== "" && path !== ".." && !path.startsWith("../")
    })
    ? [definition.handler]
    : []))
  const discoveredCandidates = candidates.filter(definition => !ownedResourceEntries.has(definition.handler) && !nestedHelperIndexes.has(definition.handler))
  const folderAgentDirs = new Set(discoveredCandidates
    .filter(definition => definition.source === "server-agent-workspace")
    .map(definition => dirname(definition.handler)))
  return discoveredCandidates.filter(definition => !isWorkspaceSourceConfig(definition.handler, folderAgentDirs))
}

/**
 * Throws when an Agent file that discovery found has no runtime default export. The host imports that default, and a
 * file without one, such as a folder of helpers under `server/agents/`, would crash the generated routes.
 */
export async function assertAgentDefaultExport(definition: Pick<DiscoveredAgentDefinition, "handler" | "name">): Promise<void> {
  const file = definition.handler
  if (/\.c[jt]s$/i.test(file)) return
  const source = readSourceText(file)
  if (exportNames(source, file).includes("default")) {
    if (!/\.(?:m)?ts$/i.test(file)) return
    const { code } = await deriveFromSource("agent-oxc-transform", file, source, () => transformWithOxc(source, file, { sourcemap: false, tsconfig: false }))
    if (exportNames(code, file).includes("default")) return
  }
  if (!/\.m[jt]s$/i.test(file)) {
    const { program } = scanModuleText(source, file)
    if (!program.body.some(statement => statement.type === "ImportDeclaration" || statement.type.startsWith("Export"))) {
      let commonJs = false
      walk(program, (node) => {
        if (commonJs) return false
        if (node.type !== "MemberExpression" || node.object.type !== "Identifier") return
        commonJs = node.object.name === "exports" || (node.object.name === "module"
          && ((!node.computed && node.property.type === "Identifier" && node.property.name === "exports")
            || (node.computed && node.property.type === "Literal" && node.property.value === "exports")))
      })
      if (commonJs) return
    }
  }
  throw agentDiagnostics.AGENT_DEFINITION_EXPORT_MISSING({ file, name: definition.name })
}

type DiscoverAgentDefinitionsOptions =
  | { mode?: "vite-suffix", rootDir: string, scanDirs?: string[] }
  | { mode: "server-agents", rootDir?: string, scanDirs: string[] }

export function discoverAgentDefinitions(options: DiscoverAgentDefinitionsOptions): DiscoveredAgentDefinition[] {
  return selectRunnerAgents(discoverAllAgentDefinitions(options))
}

export function discoverAllAgentDefinitions(options: DiscoverAgentDefinitionsOptions): DiscoveredAgentDefinition[] {
  if (options.mode === "server-agents") {
    const folderDefinitions = discoverFolderAgentDefinitions(options.scanDirs)
    const folderAgentDirs = new Set(folderDefinitions.map(definition => dirname(definition.handler)))
    const applicationServerDir = options.scanDirs[0]
    const directoryDefinitions = discoverDefinitions("agent", [
      createDirectoryDefinitionSource<DiscoveredAgentDefinition>("server-agents", options.scanDirs, "agents", {
        normalizeName(directory, file) {
          const fileName = basename(file)
          if (folderAgentPattern.test(fileName) && dirname(file) !== directory) return
          if (indexDefinitionPattern.test(fileName) || isEvalDefinitionFile(file)) return
          for (const agentDir of folderAgentDirs) {
            const path = relative(agentDir, file).replace(/\\/g, "/")
            if (isColocatedAgentResourcePath(path)) return
          }
          if (isInsideFolderAgent(file, folderAgentDirs)) return
          return normalizeDiscoveredAgentName(relative(directory, file).replace(/\.(?:c|m)?[jt]s$/i, "").replace(/\/index$/i, ""))
        },
        createDefinition({ file, name }) {
          const sourceRootDir = flatAgentProjectSourceRoot(file, applicationServerDir, options.rootDir)
          return {
            handler: file,
            name,
            source: "server-agents",
            ...(sourceRootDir ? { sourceRootDir } : {}),
          }
        },
      }),
    ])

    return mergeDefinitions("agent", directoryDefinitions, folderDefinitions)
  }

  const roots = new Set([options.rootDir, ...(options.scanDirs || [])].filter(Boolean))
  return discoverDefinitions("agent", [
    createModuleSuffixDefinitionSource("vite-suffix", [...roots].map(root => resolve(root)), agentSuffixPattern, normalizeSuffixAgentName, {
      createDefinition({ file, name }) {
        return { handler: file, name: normalizeDiscoveredAgentName(name), source: "vite-suffix" }
      },
    }),
  ])
}
