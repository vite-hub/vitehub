import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs"
import { copyFile, mkdir } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

import { Minimatch } from "minimatch"

import { argumentExpression, defaultExportExpression, dynamic, exportNames, type Expression, findCalls, findProperty, objectProperties, scanModule, scanModuleText, staticValue, unwrapExpression, walk } from "./scan-module.ts"
import { readSourceText } from "../source-files.ts"
import { isRecord } from "../object.ts"

/** Resolve the default Agent export and its local aliases without running the module. */
export function agentModuleBindings(module: ReturnType<typeof scanModuleText>, name = "default"): {
  exported: Expression | undefined
  resolveBinding: (value: Expression | undefined) => Expression | undefined
} {
  const bindings = new Map<string, Expression>()
  for (const statement of module.program.body) {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (declaration?.type !== "VariableDeclaration") continue
    for (const binding of declaration.declarations) {
      if (binding.id.type === "Identifier" && binding.init) bindings.set(binding.id.name, unwrapExpression(binding.init))
    }
  }
  function resolveBinding(value: Expression | undefined) {
    const seen = new Set<string>()
    while (value?.type === "Identifier" && bindings.has(value.name) && !seen.has(value.name)) {
      seen.add(value.name)
      value = bindings.get(value.name)
    }
    return value
  }
  let exported = name === "default" ? defaultExportExpression(module) : undefined
  for (const statement of module.program.body) {
    if (statement.type !== "ExportNamedDeclaration" || statement.source || statement.exportKind === "type") continue
    if (statement.declaration?.type === "VariableDeclaration" && statement.declaration.declarations.some(item => item.id.type === "Identifier" && item.id.name === name)) exported = bindings.get(name)
    for (const item of statement.specifiers) {
      if (item.exportKind !== "type" && item.local.type === "Identifier" && item.exported.type === "Identifier" && item.exported.name === name) exported = item.local
    }
  }
  return { exported: resolveBinding(exported), resolveBinding }
}

type AgentAlias = { find: string | RegExp, replacement: string }
const aliasKey = Symbol.for("vite-hub.agent-project-aliases")
const registeredAliases: unknown = Reflect.get(globalThis, aliasKey)
const projectAliases: Map<string, readonly AgentAlias[]> = registeredAliases instanceof Map ? registeredAliases : new Map()
Reflect.set(globalThis, aliasKey, projectAliases)

export function setAgentProjectAliases(root = process.cwd(), aliases: readonly AgentAlias[] | Record<string, string> = {}): void {
  projectAliases.set(resolve(root), Array.isArray(aliases) ? aliases : Object.entries(aliases).map(([find, replacement]) => ({ find, replacement })))
}

function agentTarget(file: string, specifier: string) {
  if (specifier.startsWith(".")) return resolve(dirname(file), specifier)
  if (isAbsolute(specifier)) return specifier
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    const aliases = projectAliases.get(dir)
    if (!aliases) continue
    for (const { find, replacement } of aliases) {
      if (typeof find === "string" ? specifier !== find && !specifier.startsWith(find.endsWith("/") ? find : find + "/") : specifier.search(find) < 0) continue
      const target = specifier.replace(find, replacement)
      if (isAbsolute(target)) return target
    }
    break
  }
}

type AgentTarget = { file: string, name: string, starSource?: string }

/** Return one target per conditional leaf, in source order. Local or unresolved leaves have no target. */
export function agentExportTargets(file: string, source: string, name = "default"): (AgentTarget | undefined)[] {
  const module = scanModuleText(source, file)
  const { exported, resolveBinding } = agentModuleBindings(module, name)
  const seen = new Set<Expression>()
  function targets(value: Expression | undefined): (AgentTarget | undefined)[] {
    const node = resolveBinding(value && unwrapExpression(value))
    if (node?.type !== "ConditionalExpression") return [agentExportTarget(file, module, name, node)]
    if (seen.has(node)) return [undefined]
    seen.add(node)
    const result = [...targets(node.consequent), ...targets(node.alternate)]
    seen.delete(node)
    return result
  }
  return targets(exported)
}

function agentExportTarget(file: string, module: ReturnType<typeof scanModuleText>, name: string, exported: Expression | undefined): AgentTarget | undefined {
  let specifier: string | undefined
  let imported = "default"
  for (const statement of module.program.body) {
    if (statement.type === "ExportNamedDeclaration" && statement.source && statement.exportKind !== "type") {
      for (const item of statement.specifiers) {
        if (item.exportKind === "type" || item.exported.type !== "Identifier" || item.exported.name !== name) continue
        imported = item.local.type === "Identifier" ? item.local.name : String(item.local.value)
        specifier = statement.source.value
      }
    }
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue
    for (const item of statement.specifiers) {
      if (item.type === "ImportNamespaceSpecifier") {
        if (exported?.type !== "MemberExpression" || exported.object.type !== "Identifier" || exported.object.name !== item.local.name) continue
        if (!exported.computed && exported.property.type === "Identifier") imported = exported.property.name
        else if (exported.computed && exported.property.type === "Literal" && typeof exported.property.value === "string") imported = exported.property.value
        else continue
        specifier = statement.source.value
        continue
      }
      if (exported?.type !== "Identifier" || item.local.name !== exported.name) continue
      if (item.type === "ImportSpecifier") {
        if (item.importKind === "type") continue
        imported = item.imported.type === "Identifier" ? item.imported.name : String(item.imported.value)
      }
      specifier = statement.source.value
    }
  }
  if (!specifier && !exported && name !== "default") {
    const origins = new Map<string, AgentTarget>()
    const seen = new Set([file])
    function visit(path: string, current: typeof module, first?: AgentTarget) {
      for (const statement of current.program.body) {
        if (statement.type !== "ExportAllDeclaration" || statement.exported || statement.exportKind === "type") continue
        const target = resolveAgentTarget(path, statement.source.value, name)
        if (!target || seen.has(target.file)) continue
        target.starSource = statement.source.value
        seen.add(target.file)
        const source = readSourceText(target.file)
        if (exportNames(source, target.file).includes(name)) origins.set(target.file, first ?? target)
        else visit(target.file, scanModuleText(source, target.file), first ?? target)
      }
    }
    visit(file, module)
    return origins.size === 1 ? origins.values().next().value : undefined
  }
  return specifier ? resolveAgentTarget(file, specifier, imported) : undefined
}

function resolveAgentTarget(file: string, specifier: string, imported: string): AgentTarget | undefined {
  const target = agentTarget(file, specifier)
  if (!target) return undefined
  const extensions = [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]
  const sourceTarget = target.replace(/\.(?:c|m)?js$/i, "")
  for (const candidate of [target, ...extensions.map(extension => `${target}${extension}`), ...extensions.map(extension => `${sourceTarget}${extension}`), ...extensions.map(extension => resolve(target, `index${extension}`))]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return { file: candidate, name: imported }
  }
  return undefined
}

export function agentImplementationChain(file: string): [string, string][] {
  const chain: [string, string][] = []
  function visit(path: string, name: string) {
    if (chain.some(([entry, binding]) => entry === path && binding === name)) return
    chain.push([path, name])
    for (const target of agentExportTargets(path, readSourceText(path), name)) {
      if (target) visit(target.file, target.name)
    }
  }
  visit(file, "default")
  return chain
}

export function flatAgentProjectSourceRoot(handler: string, serverDir: string | undefined, projectRoot: string | undefined): string | undefined {
  if (!serverDir || !projectRoot) return
  const path = relative(resolve(serverDir, "agents"), handler)
  if (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`)) return resolve(projectRoot)
}

export function resolveColocatedAgentWorkspaceRoot(handler: string): string | undefined {
  const directory = join(dirname(handler), "workspace")
  return existsSync(directory) && statSync(directory).isDirectory() ? directory : undefined
}

export function resolveDiscoveredAgentSourceRoot(definition: { handler: string, sourceRootDir?: string }) {
  const colocatedRoot = resolveColocatedAgentWorkspaceRoot(definition.handler)
  return {
    sourceRootDir: colocatedRoot ?? definition.sourceRootDir ?? dirname(definition.handler),
    projectSourceRoot: !colocatedRoot && definition.sourceRootDir !== undefined,
  }
}

const localSourceModule = /^(?:@vite-hub|vite-hub)\/source$/

interface LiteralLocalSource {
  path: string
  dot?: boolean
  ignore?: string[]
  include?: string[]
}

function stringList(value: unknown): string[] | undefined {
  if (typeof value === "string") return [value]
  if (Array.isArray(value) && value.every(item => typeof item === "string")) return value
}

function literalLocalSource(input: unknown, kind?: "file" | "glob"): LiteralLocalSource | undefined {
  if (isRecord(input) && !kind && "source" in input) return literalLocalSource(input.source)
  if (isRecord(input) && ("repo" in input || "url" in input || "server" in input || "content" in input)) return
  if (typeof input === "string" && kind === "glob") {
    const parts = input.replaceAll("\\", "/").replace(/^\.\//, "").split("/").filter(Boolean)
    const wild = parts.findIndex(part => /[*?[\]{}()!]/.test(part))
    return wild === -1
      ? { include: ["**/*"], path: parts.join("/") || "." }
      : { include: [parts.slice(wild).join("/")], path: parts.slice(0, wild).join("/") || "." }
  }
  if (typeof input === "string") return { path: input }
  if (!isRecord(input)) return
  const include = stringList(input.include)
  if (include && kind !== "file") {
    return { dot: input.dot === true, ignore: stringList(input.ignore), include, path: typeof input.cwd === "string" ? input.cwd : "." }
  }
  if (typeof input.path === "string" && kind !== "glob") return { path: input.path }
}

function literalLocalSources(handler: string): LiteralLocalSource[] {
  const module = scanModule(readFileSync(handler, "utf8"), handler)
  const helpers = new Map<string, "file" | "glob">()
  for (const statement of module.program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || !localSourceModule.test(String(statement.source.value))) continue
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue
      const name = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
      if (name === "file" || name === "glob") helpers.set(specifier.local.name, name)
    }
  }
  const sources: LiteralLocalSource[] = []
  for (const call of findCalls(module, helpers.keys())) {
    const argument = argumentExpression(call.arguments[0])
    const input = argument ? staticValue(argument) : undefined
    const kind = call.callee.type === "Identifier" ? helpers.get(call.callee.name) : undefined
    const source = input === dynamic ? undefined : literalLocalSource(input, kind)
    if (source) sources.push(source)
  }
  walk(module.program, (node) => {
    if (node.type !== "ObjectExpression") return
    const entries = findProperty(node, "sources")?.value
    if (entries?.type !== "ObjectExpression") return
    for (const entry of objectProperties(entries)) {
      const input = entry.value ? staticValue(entry.value) : dynamic
      const source = input === dynamic ? undefined : literalLocalSource(input)
      if (source) sources.push(source)
    }
  })
  return sources
}

function contains(root: string, path: string): boolean {
  const nested = relative(root, path)
  return !isAbsolute(nested) && nested !== ".." && !nested.startsWith(`..${sep}`)
}

/**
 * The folder that holds the snapshot of a flat Agent's local Sources in a retained sources folder. It sits beside the
 * numbered source trees and has no dot folder, so globs such as Netlify's `includedFiles` package it.
 */
export function flatAgentSourceSnapshotDir(sourcesDir: string, handler: string, projectRoot: string): string {
  const name = contains(projectRoot, handler) ? relative(projectRoot, handler) : basename(handler)
  return join(sourcesDir, "agent-sources", name.replace(/\.(?:c|m)?[jt]s$/i, ""))
}

const localSecretFile = /^(?:\.env|\.dev\.vars)(?:\..*)?$/i

function skippedSourceEntry(name: string): boolean {
  const lower = name.toLowerCase()
  return lower === "node_modules" || lower === ".git" || localSecretFile.test(name)
}

function allowedSnapshotPath(root: string, path: string): boolean {
  return contains(root, path) && !relative(root, path).split(sep).some(skippedSourceEntry)
}

function matchedGlobFiles(folder: string, source: LiteralLocalSource & { include: string[] }): string[] {
  const include = source.include.map(pattern => new Minimatch(pattern.replaceAll("\\", "/"), { dot: source.dot }))
  const ignore = (source.ignore ?? []).map(pattern => new Minimatch(pattern.replaceAll("\\", "/"), { dot: true }))
  const files: string[] = []
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (skippedSourceEntry(entry.name)) continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      if (!entry.isFile()) continue
      const key = relative(folder, path).split(sep).join("/")
      if (include.some(pattern => pattern.match(key)) && !ignore.some(pattern => pattern.match(key))) files.push(path)
    }
  }
  visit(folder)
  return files
}

/**
 * Copies the local Sources that a flat Agent names with literal `file()` and `glob()` options into `targetDir`, at
 * their paths under `projectRoot`. A deployment uses this folder as the Agent's Source root, so it ships these files
 * and not the whole project. A Source with computed options is not copied: it cannot read local files after deploy.
 */
export async function snapshotFlatAgentSources(handler: string, projectRoot: string, targetDir: string): Promise<void> {
  await mkdir(targetDir, { recursive: true })
  const root = realpathSync(projectRoot)
  for (const source of literalLocalSources(handler)) {
    const from = resolve(root, source.path)
    if (!allowedSnapshotPath(root, from) || !existsSync(from)) continue
    const realFrom = realpathSync(from)
    if (!allowedSnapshotPath(root, realFrom)) continue
    const target = resolve(targetDir, relative(root, from))
    if (source.include) {
      if (!statSync(realFrom).isDirectory()) continue
      await mkdir(target, { recursive: true })
      for (const path of matchedGlobFiles(realFrom, { ...source, include: source.include })) {
        const destination = resolve(target, relative(realFrom, path))
        await mkdir(dirname(destination), { recursive: true })
        await copyFile(path, destination)
      }
    }
    else if (statSync(realFrom).isFile()) {
      await mkdir(dirname(target), { recursive: true })
      await copyFile(realFrom, target)
    }
  }
}

interface EncodedColocatedAgentFile {
  content: string
  encoding: "base64"
}

function isFolderAgentEntry(file: string): boolean {
  if (!/^(?:agent|index)\.(?:c|m)?[jt]s$/i.test(basename(file))) return false
  return !(basename(file).toLowerCase().startsWith("agent.")
    && basename(dirname(file)) === "agents"
    && basename(dirname(dirname(file))) === "server")
}

function colocatedAgentFilesRoot(handler: string, directoryName: string): string | undefined {
  if (!isFolderAgentEntry(handler)) return
  const root = join(dirname(handler), directoryName)
  return existsSync(root) ? root : undefined
}

export function resolveColocatedAgentFilesRoot(handler: string, directoryName: string): string | undefined {
  const root = colocatedAgentFilesRoot(handler, directoryName)
  return root && statSync(root).isDirectory() ? root : undefined
}

export function readColocatedAgentFiles(
  handler: string,
  directoryName: string,
): Record<string, EncodedColocatedAgentFile> | undefined {
  const root = colocatedAgentFilesRoot(handler, directoryName)
  if (!root) return
  const rootStats = statSync(root)
  if (!rootStats.isDirectory()) return

  const files: Record<string, EncodedColocatedAgentFile> = {}
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const file = join(directory, entry.name)
      const target = relative(root, file).replace(/\\/g, "/")
      if (entry.isDirectory()) {
        visit(file)
        continue
      }
      if (!entry.isFile()) continue

      const content = readFileSync(file)
      files[target] = {
        content: content.toString("base64"),
        encoding: "base64",
      }
    }
  }

  visit(root)
  return Object.keys(files).length ? files : undefined
}
