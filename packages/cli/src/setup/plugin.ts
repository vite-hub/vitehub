/*
 * `vitehub plugin emit` and `vitehub plugin validate`. A package is a map of paths to bytes. It comes from a directory,
 * a `.tar.gz`, or the `/.well-known/agent-plugin/` routes that `servePlugin()` of `vite-hub/agent-plugins` answers.
 * `validatePluginPackage` checks it against Agent Plugins 1.0.0 and 1.1.0 with the parsers of
 * `@vite-hub/internal/agent-plugins`, and `emitPlugin` writes a valid one to a directory.
 */
import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve, sep } from "node:path"
import { parseArgs, types } from "node:util"

import { resolvePluginRelativePath } from "@vite-hub/internal/agent-plugins"
import { optionalSkillFieldProblem, parsePluginHooks, parsePluginJson, parsePluginManifest, parsePluginMcp } from "@vite-hub/internal/agent-plugins/format"
import { isPlainRecord } from "@vite-hub/internal/object"
import { isSafeRelativePath, readTarGzip, unwrapTarFiles } from "@vite-hub/internal/tar"
import { parse as parseYaml } from "yaml"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { setupExitCodes, writeSetupError, writeSetupJson } from "./envelope.ts"

import type { AgentPluginsVersion, PluginDocumentKind, PluginParseResult, PluginReport } from "@vite-hub/internal/agent-plugins/format"
import type { ViteHubCliCommand, ViteHubCliContext } from "@vite-hub/internal/cli"

/** The files of a plugin package by path from its root, such as the result of `pluginFiles()`. */
export type PluginPackageFiles = ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>

function pluginFileMap(files: PluginPackageFiles): ReadonlyMap<string, Uint8Array> {
  const isFileMap = (value: PluginPackageFiles): value is ReadonlyMap<string, Uint8Array> => types.isMap(value)
  return isFileMap(files) ? files : new Map(Object.entries(files))
}

/** A problem of the package, in `file`. */
export interface PluginPackageReport extends PluginReport {
  file: string
}

/** What {@link validatePluginPackage} found. The package is valid when it has no report. */
export interface PluginValidation {
  valid: boolean
  name?: string
  version?: string
  specVersion?: AgentPluginsVersion
  skills: string[]
  mcpServers: string[]
  /** The hook events of `hooks.json`. */
  hooks: string[]
  /** The package files that `hooks.json` and `mcp.json` start as `./<path>`. `emitPlugin` makes them executable. */
  executables: string[]
  reports: PluginPackageReport[]
}

const decoder = new TextDecoder()
const pngSignature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
const skillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function skillProblem(folder: string, markdown: string): string | undefined {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown)?.[1]
  let fields: unknown
  try {
    fields = frontmatter === undefined ? undefined : parseYaml(frontmatter)
  }
  catch {
    return "The frontmatter is not YAML."
  }
  const record: Record<string, unknown> = isPlainRecord(fields) ? fields : {}
  const { description, name } = record
  if (typeof name !== "string" || name.length > 64 || !skillNamePattern.test(name)) return "The frontmatter needs a `name` of lowercase letters, digits, and single hyphens, at most 64 characters."
  if (name !== folder) return `The frontmatter \`name\` is ${JSON.stringify(name)}, but the folder is ${JSON.stringify(folder)}.`
  if (typeof description !== "string" || !description.trim() || description.length > 1024) return "The frontmatter needs a `description` of 1 to 1024 characters."
  return optionalSkillFieldProblem(record)
}

/**
 * Check a package against Agent Plugins 1.0.0 and 1.1.0: `plugin.json`, the fixed locations, each Skill, `mcp.json`,
 * `hooks.json`, the files of `./` commands, and `assets/`. `reports` lists `extra` first, such as the problems of
 * reading the package.
 */
export function validatePluginPackage(input: PluginPackageFiles, extra: readonly PluginPackageReport[] = [], modes?: ReadonlyMap<string, number>): PluginValidation {
  const files: ReadonlyMap<string, Uint8Array> = pluginFileMap(input)
  const reports = [...extra]
  const result: PluginValidation = { executables: [], hooks: [], mcpServers: [], reports, skills: [], valid: false }
  const report = (file: string, code: string, message: string, path: PluginReport["path"] = []) => reports.push({ code, file, message, path })

  function document<TValue>(kind: PluginDocumentKind, file: string, parse: (value: unknown) => PluginParseResult<TValue>): TValue | undefined {
    const bytes = files.get(file)
    if (!bytes) return undefined
    const json = parsePluginJson(kind, decoder.decode(bytes))
    const parsed = json.value === undefined ? { reports: json.reports, value: undefined } : parse(json.value)
    reports.push(...parsed.reports.map(item => ({ file, ...item })))
    return parsed.value
  }

  function command(file: string, value: string, path: PluginReport["path"]): void {
    if (!value.startsWith("./")) return
    const resolved = resolvePluginRelativePath(value, resolve("/plugin"))
    const key = resolved && relative(resolved.base, resolved.path).split(sep).join("/")
    if (key && files.has(key)) {
      result.executables.push(key)
      const mode = modes?.get(key)
      if (mode !== undefined && !(mode & 0o111)) report(file, `${file === "mcp.json" ? "mcp" : "hooks"}.command-not-executable`, `The file at ${JSON.stringify(value)} is not executable.`, path)
    }
    else report(file, `${file === "mcp.json" ? "mcp" : "hooks"}.command-missing`, `The package has no file at ${JSON.stringify(value)}.`, path)
  }

  if (!files.has("plugin.json")) report("plugin.json", "manifest.missing", "The package has no plugin.json at its root.")
  const manifest = document("plugin", "plugin.json", parsePluginManifest)
  if (!manifest) return result
  const { specVersion } = manifest
  Object.assign(result, { name: manifest.manifest.name, specVersion, ...manifest.manifest.version === undefined ? {} : { version: manifest.manifest.version } })

  const paths = [...files.keys()]
  for (const path of paths) {
    for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
      if (files.has(path.slice(0, slash))) {
        report(path, "package.path-conflict", "A parent directory is also a file.")
        break
      }
    }
    if (!isSafeRelativePath(path)) report(path, "package.path-escapes-root", "The package needs a safe relative path.")
  }
  for (const [location, component, directory] of [["skills", "skills", true], ["mcp.json", "mcp", false], ["hooks.json", "hooks", false]] as const) {
    const isDirectory = paths.some(path => path.startsWith(`${location}/`))
    if (directory ? files.has(location) : isDirectory) report(location, `${component}.location-invalid`, `Expected ${JSON.stringify(location)} to be a ${directory ? "directory" : "file"}. Clients do not load the component type.`)
  }

  for (const name of new Set(paths.flatMap(path => /^skills\/([^/]+)\/SKILL\.md$/.exec(path)?.[1] ?? []))) {
    const file = `skills/${name}/SKILL.md`
    const problem = skillProblem(name, decoder.decode(files.get(file)))
    if (problem) report(file, "skills.skill-invalid", `${problem} Clients skip the Skill.`, ["skills", name])
    else result.skills.push(name)
  }

  const mcp = document("mcp", "mcp.json", value => parsePluginMcp(value, { manifestVersion: specVersion }))
  for (const [name, server] of Object.entries(mcp?.servers ?? {})) {
    result.mcpServers.push(name)
    if (server.type === "stdio") command("mcp.json", server.command, ["mcpServers", name, "command"])
  }

  const hooks = document("hooks", "hooks.json", value => parsePluginHooks(value, { manifestVersion: specVersion }))
  for (const [event, handlers = []] of Object.entries(hooks?.hooks ?? {})) {
    result.hooks.push(event)
    for (const [index, handler] of handlers.entries()) command("hooks.json", handler.command, ["hooks", event, index, "command"])
  }

  for (const path of paths.filter(path => path.startsWith("assets/"))) {
    if (!/^assets\/icon\.[a-z0-9]+$/.test(path)) report(path, "assets.path-unknown", "Agent Plugins defines no file at this path of `assets/`. Put extension files in the extension directory.")
    else if (path === "assets/icon.png" && !pngSignature.every((byte, index) => files.get(path)?.[index] === byte)) report(path, "assets.icon-not-png", "assets/icon.png is not a PNG image.")
  }

  result.executables = [...new Set(result.executables)]
  return { ...result, valid: reports.length === 0 }
}

function componentDirectory(file: string): PluginPackageReport {
  return { code: file === "mcp.json" ? "mcp.location-invalid" : "hooks.location-invalid", file, message: `Expected ${JSON.stringify(file)} to be a file. Clients do not load the component type.`, path: [] }
}

interface PluginSource {
  files: Map<string, Uint8Array>
  modes: Map<string, number>
  reports: PluginPackageReport[]
}

async function readPluginDirectory(directory: string): Promise<PluginSource> {
  const root = await realpath(directory)
  const files = new Map<string, Uint8Array>()
  const modes = new Map<string, number>()
  const reports: PluginPackageReport[] = []
  const visited = new Set([root])
  const walk = async (relative: string): Promise<void> => {
    for (const name of (await readdir(join(root, relative))).sort()) {
      const path = relative ? `${relative}/${name}` : name
      const resolved = await realpath(join(root, path))
      if (!resolved.startsWith(`${root}${sep}`)) {
        reports.push({ code: "package.path-escapes-root", file: path, message: "The path resolves outside the plugin root. Clients deny access to it.", path: [] })
        continue
      }
      const stats = await stat(resolved)
      if (stats.isFile()) {
        files.set(path, await readFile(resolved))
        modes.set(path, stats.mode)
      }
      else if (stats.isDirectory() && !visited.has(resolved)) {
        if (path === "mcp.json" || path === "hooks.json") {
          reports.push(componentDirectory(path))
          continue
        }
        visited.add(resolved)
        await walk(path)
        visited.delete(resolved)
      }
    }
  }
  await walk("")
  return { files, modes, reports }
}

async function readPluginArchive(archive: Uint8Array<ArrayBuffer>): Promise<PluginSource> {
  const entries = unwrapTarFiles(await readTarGzip(archive, true))
  const files = new Map<string, Uint8Array>()
  const modes = new Map<string, number>()
  const reports: PluginPackageReport[] = []
  for (const { path, bytes, directory, mode } of entries) {
    if (directory) {
      const file = path.replace(/\/$/, "")
      if (file === "mcp.json" || file === "hooks.json") reports.push(componentDirectory(file))
      continue
    }
    if (isSafeRelativePath(path)) {
      files.set(path, bytes)
      modes.set(path, mode)
    }
    else reports.push({ code: "package.path-escapes-root", file: path, message: "The archive path leaves the plugin root. Clients reject it.", path: [] })
  }
  return { files, modes, reports }
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return `sha256:${Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("")}`
}

async function fetchPluginArchive(from: string, context: Pick<ViteHubCliContext, "fetch">): Promise<Uint8Array<ArrayBuffer>> {
  const unavailable = (problem: string) => cliErrorDiagnostics.CLI_PLUGIN_SOURCE_UNAVAILABLE({ problem, url: from })
  const get = async (url: URL) => {
    const response = await (context.fetch ?? fetch)(url, { signal: AbortSignal.timeout(30_000) })
    if (!response.ok) throw unavailable(`${url.href} answered ${response.status}.`)
    return response
  }
  const url = new URL(from)
  if (/\.(?:tar\.gz|tgz)$/.test(url.pathname)) return new Uint8Array(await (await get(url)).arrayBuffer())
  if (!url.pathname.endsWith("/")) url.pathname = `${url.pathname}/`
  const indexUrl = new URL(".well-known/agent-plugin/index.json", url)
  const index: unknown = await (await get(indexUrl)).json().catch(() => undefined)
  const { digest, name } = isPlainRecord(index) ? index : {}
  if (typeof name !== "string" || typeof digest !== "string") throw unavailable(`${indexUrl.href} has no plugin \`name\` and \`digest\`.`)
  const archive = new Uint8Array(await (await get(new URL(`${encodeURIComponent(name)}.tar.gz`, indexUrl))).arrayBuffer())
  const actual = await sha256(archive)
  if (actual !== digest) throw unavailable(`The archive has the digest ${actual}, but index.json lists ${digest}.`)
  return archive
}

/**
 * The package at a directory, a `.tar.gz` file, a URL that ends in `.tar.gz` or `.tgz`, or an app origin, with the
 * problems of reading it. For an origin, maybe with a base path, the archive is the one that
 * `/.well-known/agent-plugin/index.json` names, checked against its digest. A link or an archive path that leaves the
 * root is reported and not read, and a single wrapper folder of an archive is removed, as `agentPlugins()` does.
 */
export async function readPluginPackage(source: string, context: Pick<ViteHubCliContext, "cwd" | "fetch">): Promise<PluginSource> {
  if (/^https?:\/\//i.test(source)) return await readPluginArchive(await fetchPluginArchive(source, context))
  const path = resolve(context.cwd, source)
  const stats = await stat(path).catch(() => undefined)
  if (!stats) throw cliErrorDiagnostics.CLI_PLUGIN_SOURCE_UNAVAILABLE({ problem: `${path} does not exist.`, url: source })
  return stats.isDirectory() ? await readPluginDirectory(path) : await readPluginArchive(new Uint8Array(await readFile(path)))
}

/**
 * Validate a package and write it to `directory` when it is valid, with mode 755 for executable files and `./` commands.
 * `directory` must be missing or empty. Returns the validation; nothing is written when it is not valid.
 *
 * ```ts
 * await emitPlugin(pluginFiles(plugin, { origin: "https://app.example.com" }), "dist/plugin")
 * ```
 */
export async function emitPlugin(files: PluginPackageFiles, directory: string, extra: readonly PluginPackageReport[] = [], modes?: ReadonlyMap<string, number>): Promise<PluginValidation> {
  const entries = new Map<string, Uint8Array>(pluginFileMap(files))
  const validation = validatePluginPackage(entries, extra)
  if (!validation.valid) return validation
  const existing = await readdir(directory).catch((error: unknown) => {
    if (types.isNativeError(error) && "code" in error && error.code === "ENOENT") return []
    throw error
  })
  if (existing.length > 0) throw cliErrorDiagnostics.CLI_PLUGIN_OUT_NOT_EMPTY({ directory })
  const executables = new Set(validation.executables)
  for (const [path, bytes] of entries) {
    await mkdir(dirname(join(directory, path)), { recursive: true })
    await writeFile(join(directory, path), bytes, { flag: "wx", mode: executables.has(path) || ((modes?.get(path) ?? 0) & 0o111) !== 0 ? 0o755 : 0o644 })
  }
  return validation
}

function writeValidation(validation: PluginValidation, context: ViteHubCliContext, done: string): void {
  if (!validation.name) context.stdout.write("The package has no valid plugin.json.\n")
  else {
    const list = (items: readonly string[]) => items.length ? items.join(", ") : "none"
    context.stdout.write(`${validation.name}${validation.version ? ` ${validation.version}` : ""} (Agent Plugins ${validation.specVersion})\nskills: ${list(validation.skills)}\nMCP servers: ${list(validation.mcpServers)}\nhooks: ${list(validation.hooks)}\n`)
  }
  for (const report of validation.reports) context.stdout.write(`${report.file}${report.path.length ? ` ${report.path.join(".")}` : ""}: ${report.message} (${report.code})\n`)
  context.stdout.write(validation.valid ? done : `${validation.reports.length} problem${validation.reports.length === 1 ? "" : "s"}. The package is not valid.\n`)
}

const usage = "vitehub plugin emit --from <url> --out <dir> [--json]\n       vitehub plugin validate <dir|file.tar.gz|url> [--json]"

/**
 * `vitehub plugin`: `emit` writes the plugin package that an app serves to a directory, and `validate` checks a
 * package. Both exit with 1 when the package is not valid.
 */
export const pluginCommand: ViteHubCliCommand = {
  description: "Emit or validate an Agent Plugins package. `emit` writes the package served by `servePlugin()` to a directory. `validate` checks a directory, `.tar.gz`, or URL against Agent Plugins 1.0.0 and 1.1.0. Exits with 1 when the package is not valid. Does not load the project config.",
  name: "plugin",
  run: async (args, context) => {
    const json = args.includes("--json")
    try {
      let parsed
      try {
        parsed = parseArgs({ allowPositionals: true, args, options: { from: { type: "string" }, help: { short: "h", type: "boolean" }, json: { type: "boolean" }, out: { type: "string" } }, strict: true })
      }
      catch (error: unknown) {
        throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] ${types.isNativeError(error) ? error.message : String(error)} Usage: ${usage}` })
      }
      const { positionals: [action, ...rest], values } = parsed
      if (values.help || action === undefined) {
        context.stdout.write(`Usage: ${usage}\n\n${pluginCommand.description}\n`)
        return setupExitCodes.done
      }
      const misuse = action === "emit" ? (!values.from || !values.out || rest.length > 0) : action === "validate" ? (rest.length !== 1 || values.from !== undefined || values.out !== undefined) : true
      if (misuse) throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] \`vitehub plugin ${action}\` got other arguments than it takes. Usage: ${usage}` })
      const source = await readPluginPackage(action === "emit" ? values.from! : rest[0]!, context)
      const out = values.out === undefined ? undefined : resolve(context.cwd, values.out)
      const validation = out ? await emitPlugin(source.files, out, source.reports, source.modes) : validatePluginPackage(source.files, source.reports, source.modes)
      if (json) writeSetupJson(context, { ...validation, ...(out && validation.valid ? { out } : {}) })
      else writeValidation(validation, context, out ? `Wrote ${out}.\n` : "The package is valid.\n")
      return validation.valid ? setupExitCodes.done : setupExitCodes.error
    }
    catch (error: unknown) {
      return writeSetupError(context, json, error)
    }
  },
  usage,
}
