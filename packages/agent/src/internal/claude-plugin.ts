/*
 * Native Agent Plugins for Claude Code, for `claudeCodeDriver({ plugins })`.
 *
 * Claude Code does not read an Agent Plugins package as it is: it needs `.claude-plugin/plugin.json`, reads hooks in its
 * own format, and keeps the host user's plugins and its built-in plugins on. `stageClaudePlugins` writes one wrapper
 * directory for each plugin that `agentPlugins()` loaded: a native manifest that points at a generated MCP file and a
 * generated hooks file, and the valid Skills of the plugin. It does not copy the plugin root. MCP servers and hook
 * handlers run from the loaded root through a shim, which gives them the plugin root as working directory and only
 * `PATH`, `HOME`, `LANG`, `TMPDIR`, `PLUGIN_ROOT` and `PLUGIN_DATA` (plus the `env` of a stdio server), and maps hook
 * input and output between Claude Code and the specification. A `./` command or a `cwd` that resolves outside its base
 * directory is left out with a report on the plugin, as `agentPlugins()` does.
 *
 * The launch gets a `--plugin-dir` for each wrapper, a settings file that turns the built-in plugins off, and a
 * private, empty `CLAUDE_CONFIG_DIR`, so Claude Code loads only the named plugins.
 */
import { mkdir, realpath, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { expandStdioServer, resolveContainedPath } from "@vite-hub/internal/agent-plugins"
import { mapWithLimit } from "@vite-hub/internal/concurrency"

import { nativePluginShim, nativePluginShimFile, type NativeShimProcess } from "./native-plugin-shim.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { resolvePluginCommand } from "./plugin-stdio-transport.ts"
import { shellQuote } from "@vite-hub/internal/shell-quote"

import type { PluginHookEvent, PluginMcpServer } from "@vite-hub/internal/agent-plugins"
import type { LoadedPlugin } from "./plugin-loader.ts"

/** The plugins that Claude Code 2.1 enables by default, even with `--bare`. */
export const claudeBuiltinPlugins = [
  "cc-plugin-agents-md@builtin",
  "cc-plugin-plugin-authoring@builtin",
  "cc-plugin-privacy@builtin",
  "cc-plugin-telemetry@builtin",
  "cc-plugin-verbs@builtin",
] as const

export interface StagedClaudePlugins {
  /** Arguments for the `claude` launch. */
  launchArgs: string
  /** The private `CLAUDE_CONFIG_DIR`. */
  configDir: string
}

const toolEvents: ReadonlySet<PluginHookEvent> = new Set(["PreToolUse", "PostToolUse"])

export function validateClaudePluginArgs(callerArgs: readonly string[] = [], environmentPluginDirs?: string) {
  if (environmentPluginDirs || callerArgs.some(arg => /^--(?:plugin-dir(?:-no-mcp)?|plugin-url|settings)(?:=|$)/.test(arg))) {
    throw agentDiagnostics.AGENT_PLUGIN_DRIVER_UNSUPPORTED({ driver: "claudeCodeDriver", problem: "Remove --plugin-dir, --plugin-dir-no-mcp, --plugin-url, --settings and CLAUDE_CODE_PLUGIN_DIRS. The plugins option supplies its own settings file." })
  }
}

/** Stage the wrappers of `plugins` under `directory`, which must be private to the Invocation. */
export async function stageClaudePlugins(plugins: readonly LoadedPlugin[], directory: string, callerArgs: readonly string[] = [], environmentPluginDirs?: string): Promise<StagedClaudePlugins> {
  validateClaudePluginArgs(callerArgs, environmentPluginDirs)
  const shim = join(directory, nativePluginShimFile)
  const configDir = join(directory, "config")
  const settings = join(directory, "settings.json")
  await mkdir(configDir, { mode: 0o700, recursive: true })
  const enabledPlugins: Record<string, boolean> = Object.fromEntries(claudeBuiltinPlugins.map(id => [id, false]))
  for (const plugin of plugins) enabledPlugins[`${plugin.manifest.name}@inline`] = true
  await Promise.all([
    writeFile(shim, nativePluginShim),
    writeFile(settings, JSON.stringify({ enabledPlugins })),
  ])
  const pluginDirs = await mapWithLimit(plugins, 16, plugin => stagePlugin(plugin, join(directory, "plugins", plugin.key), shim))
  return {
    configDir,
    launchArgs: [...pluginDirs.map(dir => `--plugin-dir ${JSON.stringify(dir)}`), `--settings ${JSON.stringify(settings)}`].join(" "),
  }
}

async function stagePlugin(plugin: LoadedPlugin, dir: string, shim: string): Promise<string> {
  const native = join(dir, ".claude-plugin")
  const processesFile = join(native, "vitehub-processes.json")
  await Promise.all([
    mkdir(native, { recursive: true }),
    mkdir(plugin.data, { recursive: true }),
  ])
  const directories = { root: plugin.root, data: await realpath(plugin.data) }
  const processes: NativeShimProcess[] = []
  const shimArgs = (mode: "hook" | "mcp", spec: Omit<NativeShimProcess, "mode">) => [shim, processesFile, String(processes.push({ ...spec, mode }) - 1)]
  const report = async (code: string, message: string, path: Array<string | number>) => {
    const entry = { code, message, path }
    plugin.reports.push(entry)
    await plugin.publishReport?.(entry)
  }

  const skillDirs = new Set<string>()
  const skillWrites: Array<{ content: string | Uint8Array, path: string }> = []
  for (const skill of plugin.skills) {
    for (const file of skill.files) {
      const path = join(dir, "skills", skill.name, file.path)
      skillDirs.add(dirname(path))
      skillWrites.push({ content: file.content, path })
    }
  }
  await mapWithLimit([...skillDirs], 16, dirPath => mkdir(dirPath, { recursive: true }))
  await mapWithLimit(skillWrites, 16, ({ content, path }) => writeFile(path, content))

  const mcpServers: Array<[string, unknown]> = []
  for (const [name, server] of Object.entries(plugin.mcp?.servers ?? {})) {
    const entry = await nativeMcpServer(server, directories, spec => ({ command: process.execPath, args: shimArgs("mcp", spec) }))
    if (entry) mcpServers.push([name, entry])
    else await report("mcp.server-invalid", `MCP server "${name}" has a command or cwd that resolves outside its base directory. Claude Code does not get it.`, ["mcpServers", name])
  }

  const hooks: Array<[string, unknown]> = []
  for (const [name, handlers = []] of Object.entries(plugin.hooks?.hooks ?? {})) {
    // SAFETY: parsePluginHooks keeps only members whose name is a hook event.
    const event = name as PluginHookEvent
    const commands: string[] = []
    for (const [index, handler] of handlers.entries()) {
      const command = await resolvePluginCommand(handler.command, plugin.root, realpath)
      if (!command) {
        await report("hooks.handler-invalid", `The command of handler ${index} of ${event} resolves outside the plugin root. Claude Code does not get it.`, ["hooks", event, index])
        continue
      }
      const args = shimArgs("hook", { args: [...handler.args ?? []], command, cwd: plugin.root, data: directories.data, env: {}, event, root: plugin.root })
      commands.push([process.execPath, ...args].map(shellQuote).join(" "))
    }
    if (commands.length) hooks.push([event, [{ ...(toolEvents.has(event) ? { matcher: "*" } : {}), hooks: commands.map(command => ({ type: "command", command })) }]])
  }

  const hasMcp = mcpServers.length > 0
  const hasHooks = hooks.length > 0
  const { description, name, version } = plugin.manifest
  await Promise.all([
    ...(hasMcp ? [writeFile(join(native, "mcp.json"), JSON.stringify({ mcpServers: Object.fromEntries(mcpServers) }))] : []),
    ...(hasHooks ? [writeFile(join(native, "hooks.json"), JSON.stringify({ hooks: Object.fromEntries(hooks) }))] : []),
    writeFile(processesFile, JSON.stringify({ allow: "silent", processes })),
    writeFile(join(native, "plugin.json"), JSON.stringify({
      name,
      ...(version ? { version } : {}),
      ...(description ? { description } : {}),
      ...(hasMcp ? { mcpServers: "./.claude-plugin/mcp.json" } : {}),
      ...(hasHooks ? { hooks: "./.claude-plugin/hooks.json" } : {}),
    })),
  ])
  return dir
}

async function nativeMcpServer(
  server: PluginMcpServer,
  directories: { root: string, data: string },
  viaShim: (spec: Omit<NativeShimProcess, "mode">) => { command: string, args: string[] },
): Promise<Record<string, unknown> | undefined> {
  if (server.type !== "stdio") return { type: server.type === "sse" ? "sse" : "http", url: server.url, ...(server.headers ? { headers: server.headers } : {}) }
  const expanded = expandStdioServer(server, directories)
  const [command, cwd] = await Promise.all([
    resolvePluginCommand(server.command, directories.root, realpath),
    expanded.cwd ? resolveContainedPath(expanded.cwd, realpath).catch(() => undefined) : undefined,
  ])
  if (!command || !cwd) return
  return { type: "stdio", ...viaShim({ args: expanded.args, command, cwd, data: directories.data, env: expanded.env, root: directories.root }) }
}
