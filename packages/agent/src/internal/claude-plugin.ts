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

import { expandPluginArgs, expandStdioServer, resolveContainedPath } from "@vite-hub/internal/agent-plugins"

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

interface ShimProcess {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  root: string
  data: string
  event?: PluginHookEvent
}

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
  const shim = join(directory, "vitehub-claude-plugin-shim.mjs")
  const configDir = join(directory, "config")
  const settings = join(directory, "settings.json")
  await mkdir(configDir, { mode: 0o700, recursive: true })
  await writeFile(shim, claudePluginShim)
  const enabledPlugins: Record<string, boolean> = Object.fromEntries(claudeBuiltinPlugins.map(id => [id, false]))
  for (const plugin of plugins) enabledPlugins[`${plugin.manifest.name}@inline`] = true
  await writeFile(settings, JSON.stringify({ enabledPlugins }))
  const pluginDirs = await Promise.all(plugins.map(plugin => stagePlugin(plugin, join(directory, "plugins", plugin.key), shim)))
  return {
    configDir,
    launchArgs: [...pluginDirs.map(dir => `--plugin-dir ${JSON.stringify(dir)}`), `--settings ${JSON.stringify(settings)}`].join(" "),
  }
}

async function stagePlugin(plugin: LoadedPlugin, dir: string, shim: string): Promise<string> {
  const native = join(dir, ".claude-plugin")
  const processesFile = join(native, "vitehub-processes.json")
  await mkdir(native, { recursive: true })
  await mkdir(plugin.data, { recursive: true })
  const directories = { root: plugin.root, data: await realpath(plugin.data) }
  const processes: ShimProcess[] = []
  const shimArgs = (mode: "hook" | "mcp", spec: ShimProcess) => [shim, mode, processesFile, String(processes.push(spec) - 1)]
  const report = async (code: string, message: string, path: Array<string | number>) => {
    const entry = { code, message, path }
    plugin.reports.push(entry)
    await plugin.publishReport?.(entry)
  }

  for (const skill of plugin.skills) {
    for (const file of skill.files) {
      const path = join(dir, "skills", skill.name, file.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, file.content)
    }
  }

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
      const args = shimArgs("hook", { args: expandPluginArgs(handler.args, directories), command, cwd: plugin.root, data: directories.data, env: {}, event, root: plugin.root })
      commands.push([process.execPath, ...args].map(shellQuote).join(" "))
    }
    if (commands.length) hooks.push([event, [{ ...(toolEvents.has(event) ? { matcher: "*" } : {}), hooks: commands.map(command => ({ type: "command", command })) }]])
  }

  const hasMcp = mcpServers.length > 0
  const hasHooks = hooks.length > 0
  if (hasMcp) await writeFile(join(native, "mcp.json"), JSON.stringify({ mcpServers: Object.fromEntries(mcpServers) }))
  if (hasHooks) await writeFile(join(native, "hooks.json"), JSON.stringify({ hooks: Object.fromEntries(hooks) }))
  await writeFile(processesFile, JSON.stringify(processes))
  const { description, name, version } = plugin.manifest
  await writeFile(join(native, "plugin.json"), JSON.stringify({
    name,
    ...(version ? { version } : {}),
    ...(description ? { description } : {}),
    ...(hasMcp ? { mcpServers: "./.claude-plugin/mcp.json" } : {}),
    ...(hasHooks ? { hooks: "./.claude-plugin/hooks.json" } : {}),
  }))
  return dir
}

async function nativeMcpServer(
  server: PluginMcpServer,
  directories: { root: string, data: string },
  viaShim: (spec: ShimProcess) => { command: string, args: string[] },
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

/**
 * The shim that Claude Code starts for each stdio MCP server and hook handler: `node shim <mode> <processes.json> <i>`.
 * A hook handler that fails, or writes output that the specification does not allow, makes the shim exit with 1, which
 * Claude Code reports without blocking. It never exits with 2, which blocks. `allow` of `PreToolUse` gives no output,
 * so the permission rules of Claude Code still apply.
 */
export const claudePluginShim = String.raw`import { spawn } from "node:child_process"
import { mkdirSync, readFileSync } from "node:fs"

const [mode, file, index] = process.argv.slice(2)
const entry = JSON.parse(readFileSync(file, "utf8"))[Number(index)]
mkdirSync(entry.data, { recursive: true })
const inherited = {}
for (const name of ["PATH", "HOME", "LANG", "TMPDIR"]) if (process.env[name] !== undefined) inherited[name] = process.env[name]
const env = { ...inherited, ...entry.env, PLUGIN_ROOT: entry.root, PLUGIN_DATA: entry.data }

if (mode === "mcp") {
  const child = spawn(entry.command, entry.args, { cwd: entry.cwd, env, stdio: "inherit" })
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal))
  child.on("error", error => { process.stderr.write(String(error) + "\n"); process.exit(1) })
  child.on("exit", code => process.exit(code ?? 1))
}
else {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  const native = JSON.parse(Buffer.concat(chunks).toString("utf8"))
  const event = entry.event
  const input = { hook_event_name: event, session_id: native.session_id, cwd: native.cwd }
  if (event === "UserPromptSubmit") input.prompt = native.prompt
  if (event === "PreToolUse" || event === "PostToolUse") Object.assign(input, { tool_use_id: native.tool_use_id, tool_name: native.tool_name, tool_input: native.tool_input })
  if (event === "PostToolUse") input.tool_result = native.tool_response
  if (event === "Stop") input.continuation_active = native.stop_hook_active === true
  const child = spawn(entry.command, entry.args, { cwd: entry.cwd, env, stdio: ["pipe", "pipe", "inherit"] })
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal))
  const output = []
  let size = 0
  child.stdout.on("data", chunk => { size += chunk.length; if (size <= 1048576) output.push(chunk); else child.kill() })
  child.stdin.on("error", () => {})
  child.stdin.end(JSON.stringify(input))
  const code = await new Promise(resolve => { child.on("error", () => resolve(1)); child.on("close", resolve) })
  const fail = message => { process.stderr.write("[vitehub] " + message + "\n"); process.exit(1) }
  if (code !== 0) fail("The hook handler exited with " + code + ".")
  if (size > 1048576) fail("The hook handler wrote more than 1 MiB.")
  const text = Buffer.concat(output).toString("utf8")
  if (/^[ \t\n\r]*$/.test(text)) process.exit(0)
  let result
  try { result = JSON.parse(text) } catch { fail("The hook handler wrote output that is not JSON.") }
  const keys = result && typeof result === "object" && !Array.isArray(result) ? Object.keys(result).sort().join(",") : ""
  const filled = value => typeof value === "string" && value.length > 0
  const context = keys === "additional_context" && filled(result.additional_context)
  const deny = keys === "decision,reason" && result.decision === "deny" && filled(result.reason)
  let mapped
  if (context && event !== "PreToolUse" && event !== "Stop") mapped = { hookSpecificOutput: { hookEventName: event, additionalContext: result.additional_context } }
  else if (deny && event === "UserPromptSubmit") mapped = { decision: "block", reason: result.reason }
  else if (deny && event === "PreToolUse") mapped = { hookSpecificOutput: { hookEventName: event, permissionDecision: "deny", permissionDecisionReason: result.reason } }
  else if (keys === "decision" && result.decision === "allow" && event === "PreToolUse") process.exit(0)
  else if (keys === "decision,reason" && result.decision === "continue" && filled(result.reason) && event === "Stop") mapped = { decision: "block", reason: result.reason }
  else fail("The hook handler wrote output that " + event + " does not allow.")
  process.stdout.write(JSON.stringify(mapped))
}
`
