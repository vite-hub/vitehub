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

import { parsePluginHooks, parsePluginJson, parsePluginManifest, parsePluginMcp, resolveContainedPath } from "@vite-hub/internal/agent-plugins"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { parseInstructionMarkdown } from "./instruction-markdown.ts"
import { isRuntimeRecord } from "./runtime-type.ts"

import type { McpSkill } from "./mcp-skills.ts"
import type { AgentPluginsVersion, ParsedPluginHooks, ParsedPluginMcp, PluginManifest, PluginParseResult, PluginRealpath, PluginReport } from "@vite-hub/internal/agent-plugins"

export type PluginEntryKind = "directory" | "file" | "other"

/** The filesystem that holds a plugin root. Each path is absolute. */
export interface PluginFileSystem {
  /** The kind of the entry that the path resolves to through links, or `undefined` when nothing is there. */
  kind: (path: string) => Promise<PluginEntryKind | undefined>
  /** The names of the entries of a directory. */
  list: (path: string) => Promise<string[]>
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
const skillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const decoder = new TextDecoder()

async function validateSkill(folder: string, markdown: string): Promise<{ description: string } | { problem: string }> {
  const { frontmatter } = await parseInstructionMarkdown(markdown)
  const { description, name } = isRuntimeRecord(frontmatter) ? frontmatter : {}
  if (typeof name !== "string" || name.length > 64 || !skillNamePattern.test(name)) {
    return { problem: "The frontmatter needs a `name` of lowercase letters, digits, and single hyphens, at most 64 characters." }
  }
  if (name !== folder) return { problem: `The frontmatter \`name\` is ${JSON.stringify(name)}, but the folder is ${JSON.stringify(folder)}.` }
  if (typeof description !== "string" || !description.trim() || description.length > 1024) {
    return { problem: "The frontmatter needs a `description` of 1 to 1024 characters." }
  }
  return { description }
}

/** Load the plugin at `options.root`. Throws an `AGENT_PLUGIN_*` diagnostic when the plugin is rejected. */
export async function loadPlugin(options: LoadPluginOptions): Promise<LoadedPlugin> {
  const { components = {}, files, key } = options
  if (await files.kind(options.root) !== "directory") {
    throw agentDiagnostics.AGENT_PLUGIN_SOURCE_INVALID({ plugin: key, problem: `"${options.root}" is not a directory.` })
  }
  const root = await files.realpath(options.root)
  const reports: PluginReport[] = []
  const contained = async (location: string) => await resolveContainedPath({ base: root, path: join(root, location) }, files.realpath)

  async function entryKind(location: string, component: string, skill?: string): Promise<PluginEntryKind | undefined> {
    try {
      return await files.kind(join(root, location))
    }
    catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ELOOP")) throw error
      reports.push({ code: `${component}.link-invalid`, message: `"${location}" has too many symbolic links. The path is skipped.`, path: skill ? ["skills", skill] : [location] })
      return undefined
    }
  }

  if (await entryKind("plugin.json", "manifest") !== "file") {
    throw agentDiagnostics.AGENT_PLUGIN_MANIFEST_INVALID({ plugin: key, problem: "The plugin root has no plugin.json file." })
  }
  if (!await contained("plugin.json")) throw agentDiagnostics.AGENT_PLUGIN_PATH_ESCAPES_ROOT({ path: "plugin.json", plugin: key })
  const parsed = await readDocument("plugin", "plugin.json", parsePluginManifest)
  if (!parsed.value) {
    if (parsed.reports.some(report => report.code === "manifest.version-unsupported")) throw agentDiagnostics.AGENT_PLUGIN_VERSION_UNSUPPORTED({ plugin: key })
    throw agentDiagnostics.AGENT_PLUGIN_MANIFEST_INVALID({ plugin: key, problem: parsed.reports.map(report => [report.path.join("."), report.message].filter(Boolean).join(": ")).join(" ") })
  }
  reports.push(...parsed.reports)
  const { manifest, specVersion } = parsed.value

  async function readDocument<TValue>(kind: "plugin" | "mcp" | "hooks", location: string, parse: (input: unknown) => PluginParseResult<TValue>): Promise<PluginParseResult<TValue>> {
    const json = parsePluginJson(kind, decoder.decode(await files.readFile(join(root, location))))
    return json.value === undefined ? { value: undefined, reports: json.reports } : parse(json.value)
  }

  /** The fixed location of a component type when it is present, switched on, inside the root, and of the right kind. */
  async function componentLocation(component: keyof PluginComponentSwitches, location: string, expected: PluginEntryKind): Promise<string | undefined> {
    if (components[component] === false) return
    const actual = await entryKind(location, component)
    if (actual === undefined) return
    if (!await contained(location)) {
      reports.push({ code: `${component}.path-escapes-root`, message: `"${location}" resolves outside the plugin root. The component type is not loaded.`, path: [location] })
      return
    }
    if (actual !== expected) {
      reports.push({ code: `${component}.location-invalid`, message: `Expected "${location}" to be a ${expected}. The component type is not loaded.`, path: [location] })
      return
    }
    return location
  }

  async function componentDocument<TValue>(component: "mcp" | "hooks", parse: (input: unknown) => PluginParseResult<TValue>): Promise<TValue | undefined> {
    const location = await componentLocation(component, `${component}.json`, "file")
    if (!location) return
    if (component === "hooks" && !options.processHost) throw agentDiagnostics.AGENT_PLUGIN_HOOKS_HOST_UNSUPPORTED({ plugin: key })
    const result = await readDocument(component, location, parse)
    reports.push(...result.reports)
    return result.value
  }

  /** The files of one Skill folder. A path that resolves outside the plugin root is reported and left out. */
  async function skillFiles(skill: string): Promise<McpSkill["files"]> {
    const result: McpSkill["files"] = []
    const ancestors = new Set([await files.realpath(join(root, "skills", skill))])
    const walk = async (directory: string): Promise<void> => {
      for (const name of (await files.list(join(root, directory))).sort()) {
        const location = `${directory}/${name}`
        const kind = await entryKind(location, "skills", skill)
        if (kind !== "file" && kind !== "directory") continue
        const resolved = await contained(location)
        if (!resolved) {
          reports.push({ code: "skills.path-escapes-root", message: `"${location}" resolves outside the plugin root. The path is not read.`, path: ["skills", skill] })
          continue
        }
        if (kind === "file") result.push({ content: await files.readFile(resolved), path: location.slice(`skills/${skill}/`.length) })
        else if (!ancestors.has(resolved)) {
          ancestors.add(resolved)
          await walk(location)
          ancestors.delete(resolved)
        }
      }
    }
    await walk(`skills/${skill}`)
    return result
  }

  async function discoverSkills(): Promise<LoadedPluginSkill[]> {
    const location = await componentLocation("skills", "skills", "directory")
    if (!location) return []
    const skills: LoadedPluginSkill[] = []
    for (const name of (await files.list(join(root, location))).sort()) {
      const main = `${location}/${name}/${skillFilename}`
      if (await entryKind(main, "skills", name) !== "file") continue
      if (!await contained(main)) {
        reports.push({ code: "skills.path-escapes-root", message: `"${main}" resolves outside the plugin root. The Skill is skipped.`, path: ["skills", name] })
        continue
      }
      const result = await validateSkill(name, decoder.decode(await files.readFile(join(root, main))))
      if ("problem" in result) {
        reports.push({ code: "skills.skill-invalid", message: `${result.problem} The Skill is skipped.`, path: ["skills", name] })
        continue
      }
      skills.push({ description: result.description, files: await skillFiles(name), name })
    }
    return skills
  }

  const skills = await discoverSkills()
  const mcp = await componentDocument("mcp", input => parsePluginMcp(input, { manifestVersion: specVersion }))
  const hooks = await componentDocument("hooks", input => parsePluginHooks(input, { manifestVersion: specVersion }))
  return { data: options.data, hooks, key, manifest, mcp, processHost: options.processHost, reports, root, skills, specVersion }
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
