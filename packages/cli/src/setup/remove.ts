import { existsSync } from "node:fs"
import { readdir, readFile, rm, rmdir } from "node:fs/promises"

import { keyName, parseProgram } from "@vite-hub/internal/ast"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { isDefinitionSourceFile, listMatchingFiles } from "@vite-hub/internal/definition-catalog"
import { featureIds, features, featureSupport } from "@vite-hub/internal/features"
import { dirname, join, relative } from "pathe"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { interactiveTerminal } from "../interactive.ts"
import { assertConfigFilesUnchanged, confirmSetupChange, readFeatureId, setupDiff, writeConfigFiles } from "./add.ts"
import { isRecord } from "@vite-hub/internal/object"
import { setupExitCodes, setupFailure, writeSetupError, writeSetupJson } from "./envelope.ts"
import { editSetupConfig, readSetupProject } from "./project.ts"
import { createSetupStatusCache, rateLimitUsesVercelKV, setupContentRequirements, setupContentStore, setupDefinitionActivations, setupDefinitionLocation, setupFeaturePackages, setupImpliedFeatures, setupStatus, uninstallArgs, vitehubCommand } from "./status.ts"

import type { Node } from "@vite-hub/internal/ast"
import type { ViteHubCliCommand, ViteHubCliContext } from "@vite-hub/internal/cli"
import type { ConfigEdit, JsonValue } from "@vite-hub/internal/config-edit"
import type { FeatureId, FeatureStarter } from "@vite-hub/internal/features"
import type { SetupChange } from "./add.ts"
import type { SetupConfigPatch, SetupProject } from "./project.ts"
import type { SetupStatus } from "./status.ts"

export interface SetupRemoveArgs {
  features: FeatureId[]
  json: boolean
  dryRun: boolean
  yes: boolean
  /** `--keep-files`: keep the starter Definitions. */
  keepFiles: boolean
  /** `--force`: turn the features off while the app still uses them, and write `false` for an implied feature. */
  force: boolean
  /** False with `--no-uninstall`. */
  uninstall: boolean
  help: boolean
}

/** A place where the app still uses a feature that `vitehub remove` turns off. */
export interface SetupReference {
  feature: FeatureId
  /** Relative to the project root. */
  file: string
  line?: number
  /** The import, such as `vite-hub/queue`. Undefined for a Definition file or a discovered file. */
  module?: string
}

export interface SetupRemovePlan {
  /** `planned` for a dry run or a plan that waits for `--yes`, `applied` when done, `unchanged` when there is nothing to do. */
  status: "planned" | "applied" | "unchanged"
  root: string
  host: SetupStatus["host"]
  features: readonly FeatureId[]
  /** Every feature that goes off, with the ones that only the removed features turned on, such as Workflow for Agent. */
  turnedOff: readonly FeatureId[]
  /** The config patch first, then the starter Definitions to delete. */
  changes: readonly SetupChange[]
  /** Files that stay: edited Definitions with `--force`, and starter Definitions with `--keep-files`. */
  kept: readonly { path: string, reason: "edited" | "keep-files" }[]
  /** Uses of the features that `--force` ignored. */
  references: readonly SetupReference[]
  uninstall: { packages: readonly string[], devPackages: readonly string[], command?: string }
  nextSteps: readonly string[]
}

const usage = "vitehub remove <feature...> [--dry-run] [--yes] [--keep-files] [--force] [--no-uninstall] [--json]"

function invalid(message: string): Error {
  return cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] ${message} Usage: ${usage}` })
}

/** Reads the arguments. Throws `CLI_R0003` for an unknown flag or feature. */
export function readRemoveArgs(args: readonly string[]): SetupRemoveArgs {
  const parsed: SetupRemoveArgs = { dryRun: false, features: [], force: false, help: false, json: false, keepFiles: false, uninstall: true, yes: false }
  for (const arg of args) {
    if (arg === "--json") parsed.json = true
    else if (arg === "--dry-run") parsed.dryRun = true
    else if (arg === "--yes" || arg === "-y") parsed.yes = true
    else if (arg === "--keep-files") parsed.keepFiles = true
    else if (arg === "--force") parsed.force = true
    else if (arg === "--no-uninstall") parsed.uninstall = false
    else if (arg === "-h" || arg === "--help") parsed.help = true
    else if (arg.startsWith("-")) throw invalid(`Unknown argument ${JSON.stringify(arg)}.`)
    else {
      const id = readFeatureId(arg, usage)
      if (!parsed.features.includes(id)) parsed.features.push(id)
    }
  }
  return parsed
}

function rerunCommand(args: SetupRemoveArgs): string {
  return [
    "vitehub remove",
    ...args.features,
    ...(args.keepFiles ? ["--keep-files"] : []),
    ...(args.force ? ["--force"] : []),
    ...(args.uninstall ? [] : ["--no-uninstall"]),
    "--yes",
    ...(args.json ? ["--json"] : []),
  ].join(" ")
}

function runtimeModule(id: FeatureId): string {
  return `vite-hub/${id === "sandbox" ? "sandbox/task" : id.replace(/[A-Z]/gu, char => `-${char.toLowerCase()}`)}`
}

const runtimeModuleBySpecifier = new Map<string, FeatureId>(featureIds.map(id => [runtimeModule(id), id]))
const removeScanConcurrency = 32

function packageName(specifier: string): string {
  const first = specifier.indexOf("/")
  if (first === -1) return specifier
  if (specifier.charCodeAt(0) !== 64) return specifier.slice(0, first)
  const second = specifier.indexOf("/", first + 1)
  return second === -1 ? specifier : specifier.slice(0, second)
}

function importsModule(specifier: string, module: string): boolean {
  return specifier === module || specifier.startsWith(`${module}/`)
}

function addRuntimePackagesForSpecifier(specifier: string, imported: Set<string>): void {
  if (!specifier.startsWith("vite-hub/")) return
  if (importsModule(specifier, "vite-hub/sandbox")) {
    for (const name of features.sandbox.packages) imported.add(name)
  }
  const secondSlash = specifier.indexOf("/", 9)
  const twoSegment = secondSlash === -1 ? specifier : specifier.slice(0, secondSlash)
  const direct = runtimeModuleBySpecifier.get(twoSegment)
  if (direct) {
    for (const name of features[direct].packages) imported.add(name)
  }
  if (secondSlash !== -1) {
    const thirdSlash = specifier.indexOf("/", secondSlash + 1)
    const threeSegment = thirdSlash === -1 ? specifier : specifier.slice(0, thirdSlash)
    const nested = runtimeModuleBySpecifier.get(threeSegment)
    if (nested) {
      for (const name of features[nested].packages) imported.add(name)
    }
  }
}

function mayContainRelevantImport(content: string, needles: readonly string[]): boolean {
  for (let index = 0; index < needles.length; index++) {
    if (content.includes(needles[index]!)) return true
  }
  return false
}

const specifierPattern = /(?:\b(?:from|import|require|declare\s+module)(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*)*(?:\((?:\s|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*)*)?|\/\/\/\s*<reference\s+types\s*=\s*)(?:(["'])([^"'\r\n]+)\1|`((?:[^`$\r\n]|\$(?!\{))+)`)/gu
const sourceFile = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|mdx?|html?)$/iu

const forgePeerModule = /^(?:vite-hub\/|@vite-hub\/)(source|workspace|channels\/adapters|agent\/capabilities)$/u

function unwrap(node: Node | undefined): Node | undefined {
  while (node?.type === "TSAsExpression" || node?.type === "TSSatisfiesExpression"
    || node?.type === "TSNonNullExpression" || node?.type === "TSTypeAssertion") node = node.expression
  return node
}

function staticString(node: Node | undefined): string | undefined {
  node = unwrap(node)
  if (node?.type === "StringLiteral") return node.value
  if (node?.type === "TemplateLiteral" && !node.expressions.length) return node.quasis[0]?.value.cooked ?? undefined
}

function lastProperty(node: Node | undefined, name: string) {
  if (node?.type !== "ObjectExpression") return
  const property = node.properties.findLast(property => property.type !== "SpreadElement"
    && (keyName(property.key, property.computed) ?? staticString(property.key)) === name)
  if (property?.type === "ObjectProperty") return unwrap(property.value)
}

function usesForgePeer(file: string, content: string, workspaceDefinition: boolean): boolean {
  if (!workspaceDefinition && !/(?:vite-hub\/|@vite-hub\/)(?:source|workspace|channels\/adapters|agent\/capabilities)/u.test(content)) return false
  let program: ReturnType<typeof parseProgram>["program"]
  try {
    program = parseProgram(content, { typescript: !/\.(?:c|m)?jsx?$/iu.test(file), jsx: /\.(?:c|m)?[jt]sx$/iu.test(file) }).program
  }
  catch {
    return false
  }
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue
    const entry = forgePeerModule.exec(statement.source.value)?.[1]
    if (!entry) continue
    const names = entry === "agent/capabilities" ? ["forge"] : entry === "channels/adapters" ? ["github", "gitlab", "forgejo"] : ["github"]
    if (statement.specifiers.some(specifier => specifier.type === "ImportSpecifier" && specifier.importKind !== "type" && names.includes(specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value))) return true
  }
  if (!workspaceDefinition) return false
  const definition = unwrap(program.body.find(statement => statement.type === "ExportDefaultDeclaration")?.declaration)
  const options = definition?.type === "CallExpression" ? unwrap(definition.arguments[0]) : definition
  return staticString(lastProperty(lastProperty(options, "store"), "driver")) === "github"
}

function lineAt(content: string, index: number): number {
  let line = 1
  for (let cursor = content.indexOf("\n"); cursor !== -1 && cursor < index; cursor = content.indexOf("\n", cursor + 1)) line++
  return line
}

function isStarter(starter: FeatureStarter, path: string, content: string): boolean {
  const parts = path.replace(/\.[^./]+$/u, "").split("/")
  const name = [parts.at(-1), parts.at(-2), "default"].find(candidate => candidate && starter.file(candidate) === path)
  return name !== undefined && starter.template(name) === content
}

function optionPrerequisites(id: FeatureId, value: JsonValue | undefined, unknown: boolean): FeatureId[] {
  const options = isRecord(value) ? value : undefined
  if (id === "cache" && (unknown || options?.driver === "kv")) return ["kv"]
  if (id === "observability") return [...(unknown || options?.posthog ? ["env" as const] : []), ...(unknown || options?.papercuts ? ["agent" as const, "console" as const] : [])]
  const invocations = options?.invocations
  if (id === "agent" && (unknown || invocations === "database" || (isRecord(invocations) && invocations.store === "database"))) return ["database"]
  return []
}

/** A `vitehub remove` plan with the file contents that applying it checks and writes. */
export interface PlannedRemove {
  plan: SetupRemovePlan
  /** The config files that the plan changes: the framework config, `vitehub.config.*`, or both. */
  configFiles: SetupConfigPatch[]
  restartRequired: boolean
  /** Starter Definitions to delete. */
  deletes: { path: string, content: string }[]
  uninstall: string[]
}

/** Plans `vitehub remove` without writing anything. Throws `SetupFailure` when the change is not safe or not possible. */
export async function planSetupRemove(project: SetupProject, args: SetupRemoveArgs, env: NodeJS.ProcessEnv): Promise<PlannedRemove> {
  const statusCache = createSetupStatusCache()
  const status = setupStatus(project, env, undefined, statusCache)
  const manual = (reason: string, configFile = project.configFile ?? (project.framework === "nuxt" ? "nuxt.config.ts" : "vite.config.ts")) => {
    const snippet = args.features.map(id => `${id}: false,`).join("\n")
    return setupFailure(cliErrorDiagnostics.SETUP_CONFIG_MANUAL({ file: configFile, reason, snippet }), setupExitCodes.conflict, { data: { snippet } })
  }
  const host = status.host.name
  if (host === "unknown") throw manual(project.config && !project.config.ok ? project.config.reason : "dynamic-options")

  const keys = project.config?.ok ? project.config.site.keys : {}
  const simulate = (edits: readonly ConfigEdit[], suppressedDefaults?: ReadonlySet<FeatureId>): { patches: SetupConfigPatch[], config: SetupProject["config"], status: SetupStatus } => {
    if (!edits.length) return { config: project.config, patches: [], status: suppressedDefaults?.size ? setupStatus(project, env, suppressedDefaults, statusCache) : status }
    if (!project.config?.ok) throw manual(project.config ? project.config.reason : "no-vitehub")
    const result = editSetupConfig(project, edits)
    if (!result.ok) throw manual(result.reason, result.file)
    return { config: result.config, patches: result.patches, status: setupStatus({ ...project, config: result.config }, env, suppressedDefaults, statusCache) }
  }
  const enabled = (state: SetupStatus, id: FeatureId) => state.features.find(item => item.id === id)!
  const contentStore = setupContentStore(project, statusCache)
  const impliedRemoval = (state: SetupStatus, id: FeatureId) => {
    const disabled = state.features.filter(item => item.enabled === "off" && item.reason === "config").map(item => item.id)
    const by = state.features.filter(item => item.enabled === "on" && item.reason !== "implied" && setupImpliedFeatures([item.id], disabled, contentStore).includes(id)).map(item => item.id)
    return setupFailure(cliErrorDiagnostics.SETUP_FEATURE_IMPLIED({ by: by.join(", "), feature: id }), setupExitCodes.conflict, { data: { impliedBy: by } })
  }

  const withoutTasks = (id: FeatureId): JsonValue => {
    const value = keys[id]?.kind === "literal" ? keys[id].value : undefined
    if (id !== "sandbox" || !isRecord(value)) return false
    const rest = Object.fromEntries(Object.entries(value).filter(([name]) => name !== "tasks"))
    return Object.keys(rest).length ? rest : false
  }
  const edits = new Map<FeatureId, ConfigEdit>()
  for (const id of args.features) {
    const current = keys[id]
    if (current?.kind === "expression") throw manual("dynamic-options")
    if (current && current.value !== false) edits.set(id, withoutTasks(id) === false ? { key: id, op: "delete" } : { key: id, op: "set", value: withoutTasks(id) })
  }
  const deleted = simulate([...edits.values()]).status
  const blocking: SetupReference[] = []
  const directories = project.serverDirs ?? []
  const discovered = new Set<FeatureId>()
  for (const id of args.features) {
    const state = enabled(deleted, id)
    if (state.enabled === "off") continue
    if (state.reason === "implied" && !args.force) throw impliedRemoval(deleted, id)
    if (state.reason === "default" && !features[id].enabledByDefault && state.enabled === "on") {
      if (features[id].definition) discovered.add(id)
      else {
        for (const file of setupDefinitionActivations(project, id, statusCache) ?? []) blocking.push({ feature: id, file: relative(project.root, file) })
      }
    }
    if (features[id].configKey !== false) edits.set(id, { key: id, op: "set", value: withoutTasks(id) })
  }
  const unkeyed = new Set(args.features.filter(id => features[id].configKey === false))
  const after = simulate([...edits.values()], unkeyed.size ? unkeyed : undefined)

  const offIn = (state: SetupStatus) => featureIds.filter(id => enabled(status, id).enabled === "on" && enabled(state, id).enabled !== "on")
  const candidates = offIn(after.status)
  const needsDirectories = [...args.features, ...candidates].some(id => enabled(status, id).enabled !== "off" && (features[id].definition || features[id].enabledByDiscovery))
  if (!args.force && !directories.length && needsDirectories) {
    throw setupFailure(cliErrorDiagnostics.SETUP_SERVER_DIR_MANUAL({ command: "remove", framework: project.framework }), setupExitCodes.conflict)
  }
  const remaining = featureIds.filter(id => enabled(after.status, id).enabled !== "off")
  const wasEnabled = featureIds.filter(id => enabled(status, id).enabled !== "off")
  const afterKeys = after.config
  const valueOf = (source: typeof project.config, id: FeatureId): JsonValue | undefined => {
    const key = source?.ok ? source.site.keys[id] : undefined
    return key?.kind === "literal" ? key.value : undefined
  }
  if (args.features.includes("kv") && remaining.includes("rateLimit") && valueOf(project.config, "kv") !== false && rateLimitUsesVercelKV(host, valueOf(afterKeys, "rateLimit"))) {
    throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_REQUIRED({ by: "rateLimit", feature: "kv" }), setupExitCodes.conflict, { data: { impliedBy: ["rateLimit"] } })
  }
  for (const id of candidates) {
    const by = remaining.filter(dependent => optionPrerequisites(dependent, valueOf(afterKeys, dependent), enabled(after.status, dependent).enabled === "unknown" && enabled(after.status, dependent).reason === "config").includes(id))
    if (by.length) throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_REQUIRED({ by: by.join(", "), feature: id }), setupExitCodes.conflict, { data: { impliedBy: by } })
  }
  const packagesOf = (id: FeatureId, source: typeof project.config, active = wasEnabled) => {
    return [...setupFeaturePackages(id, feature => valueOf(source, feature), host, active), ...features[id].devPackages]
  }
  const assumedNeeded = new Set(remaining.flatMap(id => packagesOf(id, afterKeys, remaining)))

  async function readSource(file: string, path: string) {
    try {
      return await readFile(file, "utf8")
    }
    catch {
      if (!args.force) {
        throw setupFailure(cliErrorDiagnostics.CLI_SETUP_FAILED({ message: `Cannot check imports in ${path}. Restore read access or pass --force to skip this file.` }), setupExitCodes.conflict)
      }
      return undefined
    }
  }

  const starters = new Map<string, string>()
  const edited: string[] = []
  for (const id of candidates) {
    const starter = features[id].definition
    if (!starter) continue
    const starterDirs = setupDefinitionLocation(project, id)?.serverDirs ?? []
    const folders = starterDirs.map(directory => ({ directory, folder: join(directory, relative("server", starter.dir)) }))
    for (const file of setupDefinitionActivations(project, id, statusCache) ?? []) {
      if (folders.some(({ folder }) => file === folder || file.startsWith(`${folder}/`))) continue
      const path = relative(project.root, file)
      blocking.push({ feature: id, file: path })
      edited.push(path)
    }
    for (const { directory, folder } of folders) {
      if (!existsSync(folder)) continue
      const found = starter.named === false
        ? starter.conflicts("").map(other => join(directory, relative("server", other))).filter(existsSync)
        : listMatchingFiles(folder, () => true)
      for (const file of found) {
        const path = relative(project.root, file)
        const content = await readSource(file, path)
        if (content !== undefined && isStarter(starter, join("server", relative(directory, file)), content)) {
          starters.set(path, content)
        }
        else {
          blocking.push({ feature: id, file: path })
          edited.push(path)
        }
      }
    }
  }

  const editedSet = new Set(edited)
  const modules = new Map<string, FeatureId>()
  for (const id of candidates) {
    modules.set(runtimeModule(id), id)
    for (const name of packagesOf(id, project.config)) if (!assumedNeeded.has(name) && !modules.has(name)) modules.set(name, id)
  }
  const modulesByPackage = new Map<string, Array<[string, FeatureId]>>()
  for (const [module, id] of modules) {
    const pkg = packageName(module)
    let list = modulesByPackage.get(pkg)
    if (!list) {
      list = []
      modulesByPackage.set(pkg, list)
    }
    list.push([module, id])
  }
  const imported = new Set<string>(args.features.includes("sandbox") && withoutTasks("sandbox") !== false ? features.sandbox.packages : [])
  const retainForge = (file: string) => {
    for (const name of features.forge.packages) imported.add(name)
    blocking.push({ feature: "forge", file })
  }
  const checkForge = candidates.includes("forge")
  const workspaceFolders = checkForge ? directories.map(directory => `${join(directory, "workspaces")}/`) : []
  if (checkForge && remaining.includes("workspace")) {
    const workspace = valueOf(afterKeys, "workspace")
    if (isRecord(workspace) && isRecord(workspace.store) && workspace.store.driver === "github" && project.configFile) retainForge(project.vitehubConfig?.file ?? project.configFile)
  }
  const relevantNeedles = new Set<string>(["vite-hub/"])
  for (const pkg of modulesByPackage.keys()) relevantNeedles.add(pkg)
  for (const id of unkeyed) {
    const owner = features[id].packages[0]
    if (owner) relevantNeedles.add(owner)
  }
  for (const id of wasEnabled) {
    if (enabled(status, id).enabled !== "on") continue
    for (const name of packagesOf(id, project.config)) relevantNeedles.add(name)
  }
  const needles = [...relevantNeedles]
  const filesToScan: Array<{ file: string, path: string, skipBlocking: boolean }> = []
  for (const file of listMatchingFiles(project.root, name => sourceFile.test(name))) {
    const path = relative(project.root, file)
    if (starters.has(path) && !args.keepFiles) continue
    filesToScan.push({ file, path, skipBlocking: starters.has(path) || editedSet.has(path) })
  }
  const scanned = await mapWithLimit(filesToScan, removeScanConcurrency, async ({ file, path, skipBlocking }) => {
    const content = await readSource(file, path)
    if (content === undefined) return undefined
    const workspaceDefinition = workspaceFolders.some(folder => file.startsWith(folder)) && isDefinitionSourceFile(file)
    const forgePeer = checkForge && usesForgePeer(file, content, workspaceDefinition)
    const fileImported = new Set<string>()
    const fileBlocking: SetupReference[] = []
    if (mayContainRelevantImport(content, needles)) {
      for (const match of content.matchAll(specifierPattern)) {
        const specifier = (match[2] ?? match[3])!
        const firstCode = specifier.charCodeAt(0)
        if (firstCode === 46 || firstCode === 47) continue
        const pkg = packageName(specifier)
        fileImported.add(pkg)
        if (pkg === "vite-hub") addRuntimePackagesForSpecifier(specifier, fileImported)
        if (skipBlocking) continue
        const candidateEntries = modulesByPackage.get(pkg)
        if (!candidateEntries) continue
        for (let index = 0; index < candidateEntries.length; index++) {
          const [module, id] = candidateEntries[index]!
          if (importsModule(specifier, module)) {
            fileBlocking.push({ feature: id, file: path, line: lineAt(content, match.index), module: specifier })
          }
        }
      }
    }
    return { fileBlocking, fileImported, forgePeer, path }
  })
  for (let index = 0; index < scanned.length; index++) {
    const result = scanned[index]
    if (!result) continue
    if (result.forgePeer) retainForge(result.path)
    for (const name of result.fileImported) imported.add(name)
    for (let refIndex = 0; refIndex < result.fileBlocking.length; refIndex++) blocking.push(result.fileBlocking[refIndex]!)
  }
  if (blocking.length && !args.force) {
    const list = blocking.map(item => `  ${item.file}${item.line ? `:${item.line}` : ""}${item.module ? ` imports ${item.module}` : ""}`).join("\n")
    const used = [...new Set(blocking.map(item => item.feature))].join(", ")
    throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_IN_USE({ features: used, references: list }), setupExitCodes.conflict, { data: { references: blocking } })
  }
  const emptied = new Set(args.keepFiles ? [] : [...discovered].filter(id => withoutTasks(id) === false && !blocking.some(item => item.feature === id)))
  if (contentStore && (emptied.has("cms") || emptied.has("content"))) {
    emptied.add("cms")
    emptied.add("content")
  }
  const withoutPackages = [...unkeyed].filter(id => !features[id].definition && !features[id].enabledByDiscovery && !blocking.some(item => item.feature === id))
  const withoutDefaults = new Set([...emptied, ...withoutPackages])
  const withoutKeys = (omit: ReadonlySet<FeatureId>) => [...edits].flatMap(([id, edit]) => !omit.has(id) ? [edit] : keys[id] ? [{ key: id, op: "delete" as const }] : [])
  let written = simulate([...edits.values()], withoutDefaults)
  if (emptied.size) {
    const projected = simulate(withoutKeys(emptied), withoutDefaults)
    const redundant = new Set<FeatureId>()
    for (const id of emptied) {
      const state = enabled(projected.status, id)
      if (state.reason === "implied" && !args.force) throw impliedRemoval(projected.status, id)
      if (state.enabled === "off") redundant.add(id)
    }
    written = simulate(withoutKeys(redundant), withoutDefaults)
  }
  const packageOnly = [...unkeyed].filter((id) => {
    const feature = features[id]
    const owner = feature.packages[0]
    return !feature.definition && !feature.enabledByDiscovery && owner && !imported.has(owner)
  })
  const writtenProject = { ...project, config: written.config }
  const projected = packageOnly.length ? setupStatus(writtenProject, env, new Set([...emptied, ...packageOnly]), statusCache) : written.status
  const retained = unkeyed.size ? featureIds.filter(id => enabled(projected, id).enabled !== "off") : remaining
  const stillNeeded = new Set(retained.flatMap(id => packagesOf(id, written.config, retained)))

  const prod: string[] = []
  const dev: string[] = []
  for (const id of wasEnabled) {
    if (enabled(status, id).enabled !== "on") continue
    const packages = setupFeaturePackages(id, feature => valueOf(project.config, feature), host, wasEnabled)
    const removable = (name: string) => !stillNeeded.has(name) && !imported.has(name) && !prod.includes(name) && !dev.includes(name)
    for (const name of packages) if (removable(name) && project.declared(name, true)) prod.push(name)
    for (const name of features[id].devPackages) if (removable(name) && project.declared(name, true)) dev.push(name)
  }
  const uninstall = [...prod, ...dev]
  const finalStatus = packageOnly.length && uninstall.length ? setupStatus({
    ...writtenProject,
    declared: (name, dev) => !uninstall.includes(name) && project.declared(name, dev),
  }, env, emptied, statusCache) : written.status
  const turnedOff = unkeyed.size ? offIn(finalStatus) : candidates
  if (enabled(finalStatus, "content").enabled === "on" || enabled(finalStatus, "cms").enabled === "on") {
    for (const id of setupContentRequirements(contentStore)) {
      if (turnedOff.includes(id)) throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_REQUIRED({ by: "content", feature: id }), setupExitCodes.conflict, { data: { impliedBy: ["content"] } })
    }
  }
  const command = uninstall.length ? [project.packageManager, ...uninstallArgs(project.packageManager, uninstall)].join(" ") : undefined

  const changes: SetupChange[] = []
  for (const patch of written.patches) changes.push({ after: patch.after, before: patch.before, diff: setupDiff(patch.path, patch.before, patch.after), kind: "patch", path: patch.path })
  const deletes: PlannedRemove["deletes"] = []
  const kept: SetupRemovePlan["kept"][number][] = []
  for (const [path, content] of starters) {
    if (args.keepFiles) {
      kept.push({ path, reason: "keep-files" })
      continue
    }
    deletes.push({ content, path })
    changes.push({ after: "", before: content, diff: setupDiff(path, content, ""), kind: "delete", path })
  }
  for (const path of edited) kept.push({ path, reason: "edited" })

  const restartRequired = !written.patches.length && deletes.length > 0 && emptied.size > 0
  const nextSteps: string[] = restartRequired ? ["Restart the dev server to load the new feature configuration."] : []
  if (command && !args.uninstall) nextSteps.push(`Uninstall the packages: ${command}`)
  if (edited.length) nextSteps.push(`${edited.join(", ")} stayed because ${edited.length === 1 ? "it differs" : "they differ"} from the starter. Delete or move ${edited.length === 1 ? "it" : "them"} by hand.`)
  const hosted = host === "node" ? [] : turnedOff.flatMap((id) => {
    const support = featureSupport(id, host)
    return support.level === "native" && support.guarantee === "native" ? [`${features[id].title} (${support.display})`] : []
  })
  if (hosted.length) nextSteps.push(`ViteHub does not delete host resources. Delete the resources of ${hosted.join(", ")} on ${host} by hand when you no longer need them.`)
  if (existsSync(join(project.root, ".vitehub/data"))) nextSteps.push("Local data in .vitehub/data stays. Delete it by hand when you no longer need it.")
  if (existsSync(join(project.root, ".vitehub/link.json"))) nextSteps.push("The host credentials and .vitehub/link.json stay unchanged.")
  nextSteps.push(`Run \`${vitehubCommand(project.packageManager, "status")}\` to check the result.`)

  const plan: SetupRemovePlan = {
    changes,
    features: args.features,
    host: status.host,
    kept,
    nextSteps,
    references: blocking,
    root: project.root,
    status: changes.length || (command && args.uninstall) ? "planned" : "unchanged",
    turnedOff,
    uninstall: { devPackages: dev, packages: prod, ...(command ? { command } : {}) },
  }
  return { configFiles: written.patches, deletes, plan, restartRequired, uninstall }
}

async function deleteStarter(root: string, path: string): Promise<void> {
  await rm(join(root, path))
  for (let folder = dirname(join(root, path)); folder !== root && folder.startsWith(`${root}/`); folder = dirname(folder)) {
    if ((await readdir(folder)).length) return
    await rmdir(folder)
  }
}

/** Applies a removal. In-server sessions defer the restart-triggering config until cleanup finishes. */
export async function applySetupRemove(project: SetupProject, planned: PlannedRemove, args: Pick<SetupRemoveArgs, "uninstall">, context: Pick<ViteHubCliContext, "env" | "spawn">, options: { configLast?: boolean } = {}): Promise<void> {
  await assertConfigFilesUnchanged(project.root, planned.configFiles)
  for (const file of planned.deletes) {
    if (await readFile(join(project.root, file.path), "utf8").catch(() => undefined) !== file.content) {
      throw setupFailure(cliErrorDiagnostics.SETUP_STALE_PLAN({ file: file.path }), setupExitCodes.stalePlan)
    }
  }
  if (!options.configLast) await writeConfigFiles(project.root, planned.configFiles)
  for (const file of planned.deletes) await deleteStarter(project.root, file.path)
  if (args.uninstall && planned.uninstall.length) {
    const commandArgs = uninstallArgs(project.packageManager, planned.uninstall)
    const result = await context.spawn(project.packageManager, commandArgs, { cwd: project.root, env: context.env, stdout: "stderr" })
    if (result.exitCode !== 0) {
      throw setupFailure(cliErrorDiagnostics.SETUP_UNINSTALL_FAILED({ command: [project.packageManager, ...commandArgs].join(" "), configWritten: !options.configLast, exitCode: result.exitCode ?? result.signal }), setupExitCodes.error)
    }
  }
  if (options.configLast) await writeConfigFiles(project.root, planned.configFiles)
}

function writePlan(plan: SetupRemovePlan, context: ViteHubCliContext): void {
  for (const change of plan.changes) context.stdout.write(change.diff.endsWith("\n") ? change.diff : `${change.diff}\n`)
  const extra = plan.turnedOff.filter(id => !plan.features.includes(id))
  const lines = [
    ...(plan.uninstall.command ? [`Uninstall: ${plan.uninstall.command}`] : []),
    ...(extra.length ? [`Also turns off: ${extra.join(", ")}`] : []),
    ...plan.kept.map(file => `Keeps: ${file.path} (${file.reason === "edited" ? "differs from the starter" : "--keep-files"})`),
  ]
  if (lines.length) context.stdout.write(`${lines.join("\n")}\n`)
}

function writeResult(plan: SetupRemovePlan, context: ViteHubCliContext): void {
  if (plan.status === "unchanged") context.stdout.write(`${plan.features.join(", ")} already off. Nothing to change.\n`)
  else context.stdout.write(`Removed ${plan.features.join(", ")}.${plan.changes.length ? ` Changed ${plan.changes.map(change => change.path).join(", ")}.` : ""}\n`)
  context.stdout.write(`\nNext steps:\n${plan.nextSteps.map(step => `- ${step}`).join("\n")}\n`)
}

async function runRemove(args: string[], context: ViteHubCliContext): Promise<number> {
  let parsed: SetupRemoveArgs | undefined
  try {
    parsed = readRemoveArgs(args)
    if (parsed.help) {
      context.stdout.write(`Usage: ${usage}\n\n${removeCommand.description}\n`)
      return setupExitCodes.done
    }
    if (!parsed.features.length) {
      throw setupFailure(cliErrorDiagnostics.SETUP_INPUT_NEEDED({ message: "[vitehub] Name at least one feature, such as `vitehub remove kv`." }), setupExitCodes.inputNeeded, {
        missing: [{ choices: featureIds, field: "feature" }],
      })
    }
    const project = await readSetupProject(context.rootDir, context.env)
    const planned = await planSetupRemove(project, parsed, context.env)
    const { plan } = planned
    if (plan.status === "unchanged" || parsed.dryRun) {
      if (parsed.json) writeSetupJson(context, plan)
      else if (plan.status === "unchanged") writeResult(plan, context)
      else writePlan(plan, context)
      return setupExitCodes.done
    }
    if (!parsed.yes) {
      const interactive = !parsed.json && interactiveTerminal(context.env)
      if (!interactive) {
        if (!parsed.json) writePlan(plan, context)
        throw setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] `vitehub remove` changes files and was not confirmed. Without a terminal, pass --yes." }), setupExitCodes.inputNeeded, {
          data: plan,
          rerun: rerunCommand(parsed),
        })
      }
      writePlan(plan, context)
      if (!await confirmSetupChange()) throw setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] The change was not confirmed. Nothing was written." }), setupExitCodes.error)
    }
    await applySetupRemove(project, planned, parsed, context)
    const applied: SetupRemovePlan = { ...plan, status: "applied" }
    if (parsed.json) writeSetupJson(context, applied)
    else writeResult(applied, context)
    return setupExitCodes.done
  }
  catch (error: unknown) {
    return writeSetupError(context, parsed?.json ?? args.includes("--json"), error)
  }
}

export const removeCommand: ViteHubCliCommand = {
  description: "Turn off features. It edits vitehub() options, deletes unchanged starter Definitions, and uninstalls unused packages. Reads the config without running it.",
  name: "remove",
  run: runRemove,
  usage,
}
