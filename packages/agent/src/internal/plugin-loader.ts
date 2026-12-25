/*
 * Loader for one Agent Plugins package (Agent Plugins specification, sections 4 to 7.1 and 11).
 *
 * `loadPlugin` reads a plugin root through a `PluginFileSystem` and returns a `LoadedPlugin`: the manifest, the Skills,
 * the parsed `mcp.json` and `hooks.json`, and the reports of each part that it ignored. It applies the narrowest
 * failure boundary of section 4.1: a `plugin.json` that is invalid or resolves outside the root rejects the plugin
 * with a diagnostic, a fixed location that is invalid disables that component type, and an invalid Skill is skipped.
 *
 * The loader connects no MCP server and runs no hook handler. It checks the links of package paths that it reads. The
 * owner of a subprocess checks `command` and `cwd` with `resolveContainedPath` before it starts the process.
 */
import { join } from "node:path"

import { checkSkillFrontmatter, parsePluginHooks, parsePluginJson, parsePluginManifest, parsePluginMcp } from "@vite-hub/internal/agent-plugins"
import { isPathInside } from "@vite-hub/internal/paths"
import { parseFrontmatter } from "comark/plugins/frontmatter"

import { pluginDiagnostics } from "../plugin-diagnostics.ts"

import type { McpSkill } from "./mcp-skills.ts"
import type { AgentPluginsVersion, ParsedPluginHooks, ParsedPluginMcp, PluginManifest, PluginParseResult, PluginRealpath, PluginReport } from "@vite-hub/internal/agent-plugins"

export type PluginEntryKind = "directory" | "file" | "other"

export interface PluginDirectoryEntry {
  name: string
  kind: PluginEntryKind | "symlink"
}

/** The filesystem that holds a plugin root. Each path is absolute. */
export interface PluginFileSystem {
  /** The kind of the entry that the path resolves to through links, or `undefined` when nothing is there. */
  kind: (path: string) => Promise<PluginEntryKind | undefined>
  /** The names of the entries of a directory. */
  list: (path: string) => Promise<string[]>
  /** Optional typed directory listing that lets the loader skip stat and realpath for non-symlink entries. */
  listEntries?: (path: string) => Promise<PluginDirectoryEntry[]>
  readFile: (path: string) => Promise<Uint8Array>
  realpath: PluginRealpath
}

export interface PluginComponentSwitches {
  skills?: boolean
  mcp?: boolean
  hooks?: boolean
}

export interface LoadedPluginSkill extends McpSkill {
  description: string
}

export interface LoadedPlugin {
  /** The key of the plugin in `agentPlugins({ plugins })`. */
  key: string
  /** `PLUGIN_ROOT`: the absolute, link-resolved plugin root. */
  root: string
  /** `PLUGIN_DATA`: the absolute data directory of the plugin. `ensurePluginData` creates it. */
  data: string
  specVersion: AgentPluginsVersion
  manifest: PluginManifest
  skills: LoadedPluginSkill[]
  /** The valid servers of `mcp.json`, or `undefined` when the component is absent, invalid, or switched off. */
  mcp: ParsedPluginMcp | undefined
  /** The valid handlers of `hooks.json`, or `undefined` when the component is absent, invalid, or switched off. */
  hooks: ParsedPluginHooks | undefined
  /** Whether the host can start the processes of stdio MCP servers and hook handlers. */
  processHost: boolean
  /** Whether the provider harness loads the plugin itself, so ViteHub installs no Skills and connects no MCP server of it. */
  native?: boolean
  publishReport?: (report: PluginReport) => Promise<void>
  reports: PluginReport[]
}

export interface LoadPluginOptions {
  key: string
  root: string
  data: string
  files: PluginFileSystem
  components?: PluginComponentSwitches
  /** Whether the host can start the processes of hook handlers. */
  processHost: boolean
}

const skillFilename = "SKILL.md"
const decoder = new TextDecoder()

function readSkillFrontmatter(markdown: string): unknown {
  try {
    return parseFrontmatter(markdown).data
  }
  catch {
    return {}
  }
}

/** Load the plugin at `options.root`. Throws an `AGENT_PLUGIN_*` diagnostic when the plugin is rejected. */
export async function loadPlugin(options: LoadPluginOptions): Promise<LoadedPlugin> {
  const { components = {}, files: source, key } = options
  const waiting: Array<() => void> = []
  let available = 32
  async function limited<T>(operation: () => T | Promise<T>): Promise<T> {
    if (available > 0) available--
    else await new Promise<void>(resolve => waiting.push(resolve))
    try {
      return await operation()
    }
    finally {
      const next = waiting.shift()
      if (next) next()
      else available++
    }
  }
  const files: PluginFileSystem = {
    kind: path => limited(() => source.kind(path)),
    list: path => limited(() => source.list(path)),
    ...(source.listEntries && { listEntries: (path: string) => limited(() => source.listEntries!(path)) }),
    readFile: path => limited(() => source.readFile(path)),
    realpath: path => limited(() => source.realpath(path)),
  }
  if (await files.kind(options.root) !== "directory") {
    throw pluginDiagnostics.AGENT_PLUGIN_SOURCE_INVALID({ plugin: key, problem: `"${options.root}" is not a directory.` })
  }
  const root = await files.realpath(options.root)
  const realpathCache = new Map<string, Promise<string>>([[root, Promise.resolve(root)]])
  const realpath = (target: string): Promise<string> => {
    let pending = realpathCache.get(target)
    if (!pending) {
      pending = Promise.resolve(files.realpath(target))
      realpathCache.set(target, pending)
    }
    return pending
  }
  const contained = async (location: string): Promise<string | undefined> => {
    const resolved = await realpath(join(root, location))
    return isPathInside(root, resolved) ? resolved : undefined
  }

  async function entryKind(location: string, component: string, reports: PluginReport[], skill?: string): Promise<PluginEntryKind | undefined> {
    try {
      return await files.kind(join(root, location))
    }
    catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ELOOP")) throw error
      reports.push({ code: `${component}.link-invalid`, message: `"${location}" has too many symbolic links. The path is skipped.`, path: skill ? ["skills", skill] : [location] })
      return undefined
    }
  }

  if (await entryKind("plugin.json", "manifest", []) !== "file") {
    throw pluginDiagnostics.AGENT_PLUGIN_MANIFEST_INVALID({ plugin: key, problem: "The plugin root has no plugin.json file." })
  }
  const resolvedManifest = await contained("plugin.json")
  if (!resolvedManifest) throw pluginDiagnostics.AGENT_PLUGIN_PATH_ESCAPES_ROOT({ path: "plugin.json", plugin: key })
  const parsed = await readDocument("plugin", resolvedManifest, parsePluginManifest)
  if (!parsed.value) {
    if (parsed.reports.some(report => report.code === "manifest.version-unsupported")) throw pluginDiagnostics.AGENT_PLUGIN_VERSION_UNSUPPORTED({ plugin: key })
    throw pluginDiagnostics.AGENT_PLUGIN_MANIFEST_INVALID({ plugin: key, problem: parsed.reports.map(report => [report.path.join("."), report.message].filter(Boolean).join(": ")).join(" ") })
  }
  const { manifest, specVersion } = parsed.value

  async function readDocument<TValue>(kind: "plugin" | "mcp" | "hooks", path: string, parse: (input: unknown) => PluginParseResult<TValue>): Promise<PluginParseResult<TValue>> {
    const json = parsePluginJson(kind, decoder.decode(await files.readFile(path)))
    return json.value === undefined ? { value: undefined, reports: json.reports } : parse(json.value)
  }

  /** The canonical path of a fixed component location when it is present, switched on, inside the root, and of the right kind. */
  async function componentLocation(component: keyof PluginComponentSwitches, location: string, expected: PluginEntryKind, componentReports: PluginReport[]): Promise<string | undefined> {
    if (components[component] === false) return
    const actual = await entryKind(location, component, componentReports)
    if (actual === undefined) return
    const resolved = await contained(location)
    if (!resolved) {
      componentReports.push({ code: `${component}.path-escapes-root`, message: `"${location}" resolves outside the plugin root. The component type is not loaded.`, path: [location] })
      return
    }
    if (actual !== expected) {
      componentReports.push({ code: `${component}.location-invalid`, message: `Expected "${location}" to be a ${expected}. The component type is not loaded.`, path: [location] })
      return
    }
    return resolved
  }

  async function componentDocument<TValue>(component: "mcp" | "hooks", parse: (input: unknown) => PluginParseResult<TValue>): Promise<{ value: TValue | undefined, reports: PluginReport[] }> {
    const componentReports: PluginReport[] = []
    const resolved = await componentLocation(component, `${component}.json`, "file", componentReports)
    if (!resolved) return { value: undefined, reports: componentReports }
    if (component === "hooks" && !options.processHost) throw pluginDiagnostics.AGENT_PLUGIN_HOOKS_HOST_UNSUPPORTED({ plugin: key })
    const result = await readDocument(component, resolved, parse)
    componentReports.push(...result.reports)
    return { value: result.value, reports: componentReports }
  }

  /** The files of one Skill folder. A path that resolves outside the plugin root is reported and left out. */
  async function skillFiles(
    skill: string,
    mainContent: Uint8Array,
    skillReports: PluginReport[],
    topResolved?: string,
    topEntries?: PluginDirectoryEntry[],
  ): Promise<McpSkill["files"]> {
    const prefixLength = `skills/${skill}/`.length
    const top = topResolved ?? await contained(`skills/${skill}`)
    const visited = new Set<string>(top ? [top] : [])
    const walk = async (
      directory: string,
      directoryResolved: string | undefined,
      outReports: PluginReport[],
      visited: Set<string>,
      prelisted?: PluginDirectoryEntry[],
    ): Promise<McpSkill["files"]> => {
      const targetDir = directoryResolved ?? join(root, directory)
      const rawEntries: PluginDirectoryEntry[] = prelisted
        ? [...prelisted]
        : files.listEntries
          ? await files.listEntries(targetDir)
          : (await files.list(targetDir)).map(name => ({ kind: "other" as const, name }))
      rawEntries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)

      const isTop = directory === `skills/${skill}`
      const items = await Promise.all(rawEntries.map(async (entry): Promise<{ files: McpSkill["files"], reports: PluginReport[] }> => {
        const location = `${directory}/${entry.name}`
        if (isTop && entry.name === skillFilename) {
          return { files: [{ content: mainContent, path: skillFilename }], reports: [] }
        }
        let kind: PluginEntryKind | undefined
        let resolved: string | undefined
        if (directoryResolved && (entry.kind === "file" || entry.kind === "directory")) {
          kind = entry.kind
          resolved = join(directoryResolved, entry.name)
        }
        else {
          const reports: PluginReport[] = []
          kind = await entryKind(location, "skills", reports, skill)
          if (kind !== "file" && kind !== "directory") return { files: [], reports }
          resolved = await contained(location)
          if (!resolved) {
            return {
              files: [],
              reports: [{ code: "skills.path-escapes-root", message: `"${location}" resolves outside the plugin root. The path is not read.`, path: ["skills", skill] }],
            }
          }
        }
        if (kind === "file") {
          return { files: [{ content: await files.readFile(resolved), path: location.slice(prefixLength) }], reports: [] }
        }
        if (visited.has(resolved)) return { files: [], reports: [] }
        const subReports: PluginReport[] = []
        const subFiles = await walk(location, resolved, subReports, new Set(visited).add(resolved))
        return { files: subFiles, reports: subReports }
      }))
      const result: McpSkill["files"] = []
      for (const item of items) {
        result.push(...item.files)
        outReports.push(...item.reports)
      }
      return result
    }
    return await walk(`skills/${skill}`, top, skillReports, visited, topEntries)
  }

  async function discoverSkills(): Promise<{ skills: LoadedPluginSkill[], reports: PluginReport[] }> {
    const skillReports: PluginReport[] = []
    const resolvedDir = await componentLocation("skills", "skills", "directory", skillReports)
    if (!resolvedDir) return { skills: [], reports: skillReports }
    const childEntries: PluginDirectoryEntry[] = files.listEntries
      ? await files.listEntries(resolvedDir)
      : (await files.list(resolvedDir)).map(name => ({ kind: "other" as const, name }))
    childEntries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)

    const entries = await Promise.all(childEntries.map(async (child): Promise<{ skill?: LoadedPluginSkill, reports: PluginReport[] }> => {
      const name = child.name
      const localReports: PluginReport[] = []
      const main = `skills/${name}/${skillFilename}`
      let topResolved: string | undefined
      let topEntries: PluginDirectoryEntry[] | undefined
      let resolvedMain: string | undefined

      if (child.kind === "file") return { reports: localReports }
      if (child.kind === "directory" && files.listEntries) {
        topResolved = join(resolvedDir, name)
        topEntries = await files.listEntries(topResolved)
        const mainEntry = topEntries.find(entry => entry.name === skillFilename)
        if (!mainEntry) return { reports: localReports }
        if (mainEntry.kind === "file") {
          resolvedMain = join(topResolved, skillFilename)
        }
        else {
          if (await entryKind(main, "skills", localReports, name) !== "file") return { reports: localReports }
          resolvedMain = await contained(main)
          if (!resolvedMain) {
            localReports.push({ code: "skills.path-escapes-root", message: `"${main}" resolves outside the plugin root. The Skill is skipped.`, path: ["skills", name] })
            return { reports: localReports }
          }
        }
      }
      else {
        if (await entryKind(main, "skills", localReports, name) !== "file") return { reports: localReports }
        resolvedMain = await contained(main)
        if (!resolvedMain) {
          localReports.push({ code: "skills.path-escapes-root", message: `"${main}" resolves outside the plugin root. The Skill is skipped.`, path: ["skills", name] })
          return { reports: localReports }
        }
      }
      const mainBytes = await files.readFile(resolvedMain)
      const frontmatter = readSkillFrontmatter(decoder.decode(mainBytes))
      const result = checkSkillFrontmatter(frontmatter, name)
      if ("problem" in result) {
        localReports.push({ code: "skills.skill-invalid", message: `${result.problem} The Skill is skipped.`, path: ["skills", name] })
        return { reports: localReports }
      }
      return {
        skill: { description: result.description, files: await skillFiles(name, mainBytes, localReports, topResolved, topEntries), name },
        reports: localReports,
      }
    }))
    const skills: LoadedPluginSkill[] = []
    for (const entry of entries) {
      if (entry.skill) skills.push(entry.skill)
      skillReports.push(...entry.reports)
    }
    return { skills, reports: skillReports }
  }

  const [skillsResult, mcpResult, hooksResult] = await Promise.all([
    discoverSkills(),
    componentDocument("mcp", input => parsePluginMcp(input, { manifestVersion: specVersion })),
    componentDocument("hooks", input => parsePluginHooks(input, { manifestVersion: specVersion })),
  ])
  const reports: PluginReport[] = [...parsed.reports, ...skillsResult.reports, ...mcpResult.reports, ...hooksResult.reports]
  return { data: options.data, hooks: hooksResult.value, key, manifest, mcp: mcpResult.value, processHost: options.processHost, reports, root, skills: skillsResult.skills, specVersion }
}

const loadedByInvocation = new WeakMap<object, LoadedPlugin[]>()

/** Record the plugins that `agentPlugins()` loaded for one Invocation, by the context store of the Invocation. */
export function setLoadedPlugins(invocationContext: object, plugins: LoadedPlugin[]): void {
  loadedByInvocation.set(invocationContext, plugins)
}

/** The plugins that `agentPlugins()` loaded for the Invocation with this context store. */
export function getLoadedPlugins(invocationContext: object): LoadedPlugin[] {
  return loadedByInvocation.get(invocationContext) ?? []
}
