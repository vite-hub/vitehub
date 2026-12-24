/*
 * Install loaded Agent Plugins into a private Codex Home for `codexDriver({ plugins })`.
 *
 * Codex does not read an Agent Plugins package as it is: it needs `.codex-plugin/plugin.json`, hooks in
 * `hooks/hooks.json`, a marketplace, and a trusted hash for each hook. `installCodexPlugins` stages a copy of each
 * plugin root in that layout, adds the staged marketplace with the Codex CLI, installs each plugin, and trusts the
 * hooks that Codex lists for these plugins. ViteHub keeps the Skills and MCP servers of the plugins, so the portable
 * root sits outside the native discovery paths. Each portable hook handler runs through a shim that maps the native
 * Codex input and output to the portable ones. The caller passes a Codex Home that belongs to the run.
 *
 * Codex lists hooks through `hooks/list` of its app server, which stops when its input closes. Its `currentHash` is
 * `<handler hash>/<plugin hash>`, and Codex trusts a hook whose `trusted_hash` is the handler hash.
 */
import { execFile, spawn } from "node:child_process"
import { cp, mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { promisify } from "node:util"

import { isPathInside } from "@vite-hub/internal/paths"
import * as v from "valibot"

import { pluginDiagnostics } from "../plugin-diagnostics.ts"

import type { LoadedPlugin } from "./plugin-loader.ts"

const run = promisify(execFile)

/** The marketplace that holds the staged plugins in the Codex Home. */
export const codexPluginMarketplace = "vitehub"

const toolEvents = new Set(["PreToolUse", "PostToolUse"])

/** The Node.js script that runs one portable handler for one native Codex hook: `<event> <index>`. */
export const codexHookShim = `import { spawn } from "node:child_process"
import { mkdirSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const fail = () => process.exit(1)
const directory = dirname(realpathSync(fileURLToPath(import.meta.url)))
const root = join(directory, "root")
const [event, index] = process.argv.slice(2)
const config = JSON.parse(readFileSync(join(directory, "codex-hooks.json"), "utf8"))
const handler = Object.hasOwn(config.hooks, event) ? config.hooks[event][Number(index)] : undefined
if (!handler) fail()
let command = handler.command
if (command.startsWith("./")) {
  command = resolve(root, command)
  let real
  try { real = realpathSync(command) }
  catch { fail() }
  if (!real.startsWith(root + sep)) fail()
}
const args = (handler.args ?? []).map(arg => arg.replace(/\\$\\{PLUGIN_(ROOT|DATA)\\}/g, (_, name) => name === "ROOT" ? root : config.data))
let raw = ""
for await (const chunk of process.stdin.setEncoding("utf8")) raw += chunk
const native = JSON.parse(raw)
const fields = { UserPromptSubmit: ["prompt"], PreToolUse: ["tool_use_id", "tool_name", "tool_input"], PostToolUse: ["tool_use_id", "tool_name", "tool_input", "tool_result"], Stop: ["continuation_active"] }
const portable = { ...native, tool_result: native.tool_response, continuation_active: native.stop_hook_active }
const input = { hook_event_name: event, session_id: native.session_id, cwd: native.cwd }
for (const key of Object.hasOwn(fields, event) ? fields[event] : []) if (portable[key] !== undefined) input[key] = portable[key]
mkdirSync(config.data, { recursive: true })
const env = { PLUGIN_ROOT: root, PLUGIN_DATA: config.data }
for (const key of ["PATH", "HOME", "LANG", "TMPDIR"]) if (process.env[key] !== undefined) env[key] = process.env[key]
const child = spawn(command, args, { cwd: root, env, stdio: ["pipe", "pipe", "inherit"] })
child.on("error", fail)
child.stdin.on("error", () => {})
child.stdin.end(JSON.stringify(input))
const chunks = []
let bytes = 0
child.stdout.on("data", chunk => {
  bytes += chunk.length
  if (bytes > 1048576) child.kill("SIGKILL")
  else chunks.push(chunk)
})
const [code] = await new Promise(done => child.on("close", (...result) => done(result)))
if (code !== 0 || bytes > 1048576) fail()
const stdout = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
if (/^[ \\t\\n\\r]*$/.test(stdout)) process.exit(0)
let output
try { output = JSON.parse(stdout) }
catch { fail() }
const keys = output !== null && typeof output === "object" && !Array.isArray(output) ? Object.keys(output).sort().join() : ""
const text = value => typeof value === "string" && value.length > 0
const context = keys === "additional_context" && text(output.additional_context) && event !== "PreToolUse" && event !== "Stop"
const deny = keys === "decision,reason" && output.decision === "deny" && text(output.reason)
let result
if (context) result = { hookSpecificOutput: { hookEventName: event, additionalContext: output.additional_context } }
else if (event === "PreToolUse" && keys === "decision" && output.decision === "allow") result = { hookSpecificOutput: { hookEventName: event, permissionDecision: "allow" } }
else if (event === "PreToolUse" && deny) result = { hookSpecificOutput: { hookEventName: event, permissionDecision: "deny", permissionDecisionReason: output.reason } }
else if (event === "UserPromptSubmit" && deny) result = { decision: "block", reason: output.reason }
else if (event === "Stop" && keys === "decision,reason" && output.decision === "continue" && text(output.reason)) result = { decision: "block", reason: output.reason }
else fail()
process.stdout.write(JSON.stringify(result))
`

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** The native `hooks/hooks.json` of a plugin: one Codex hook per portable handler, each through the shim. */
export function codexNativeHooks(hooks: NonNullable<LoadedPlugin["hooks"]>, node = process.execPath) {
  const native: Record<string, unknown[]> = {}
  for (const [event, handlers] of Object.entries(hooks.hooks)) {
    native[event] = handlers.map((_handler, index) => ({
      ...(toolEvents.has(event) ? { matcher: "*" } : {}),
      hooks: [{ type: "command", command: `${shellQuote(node)} "\${PLUGIN_ROOT}/.vitehub/codex-hook-shim.mjs" ${event} ${index}` }],
    }))
  }
  return { hooks: native }
}

async function stagePlugin(plugin: LoadedPlugin, target: string, signal: AbortSignal): Promise<void> {
  const { description, name, version } = plugin.manifest
  await mkdir(join(target, ".codex-plugin"), { recursive: true })
  await writeFile(join(target, ".codex-plugin", "plugin.json"), JSON.stringify({ name, version: version ?? "0.0.0", ...(description ? { description } : {}) }))
  if (!plugin.hooks) return
  await mkdir(join(target, "hooks"), { recursive: true })
  const root = await realpath(plugin.root)
  await cp(root, join(target, ".vitehub", "root"), {
    recursive: true,
    dereference: true,
    async filter(source) {
      signal.throwIfAborted()
      const resolved = await realpath(source).catch(() => undefined)
      return resolved !== undefined && (resolved === root || isPathInside(root, resolved))
    },
  })
  await writeFile(join(target, "hooks", "hooks.json"), JSON.stringify(codexNativeHooks(plugin.hooks)))
  await writeFile(join(target, ".vitehub", "codex-hooks.json"), JSON.stringify({ data: plugin.data, hooks: plugin.hooks.hooks }))
  await writeFile(join(target, ".vitehub", "codex-hook-shim.mjs"), codexHookShim)
}

const codexHookSchema = v.object({ key: v.string(), pluginId: v.nullish(v.string()), currentHash: v.string() })
const hooksListMessageSchema = v.object({
  id: v.unknown(),
  result: v.optional(v.object({ data: v.array(v.object({ hooks: v.array(codexHookSchema) })) })),
  error: v.optional(v.object({ message: v.optional(v.string()) })),
})

type CodexHook = v.InferOutput<typeof codexHookSchema>

async function listCodexHooks(codex: string, cwd: string, env: Record<string, string>, signal: AbortSignal): Promise<CodexHook[]> {
  const child = spawn(codex, ["app-server"], { cwd, env, signal, stdio: ["pipe", "pipe", "ignore"] })
  let inputError: Error | undefined
  child.on("error", () => undefined)
  child.stdin.on("error", (error) => {
    inputError = error
    child.kill()
  })
  try {
    child.stdin.write([
      { id: 1, method: "initialize", params: { clientInfo: { name: "vitehub", version: "0" } } },
      { method: "initialized" },
      { id: 2, method: "hooks/list", params: { cwds: [cwd] } },
    ].map(message => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`).join(""))
    for await (const line of createInterface({ input: child.stdout })) {
      const parsed = v.safeParse(hooksListMessageSchema, JSON.parse(line))
      if (!parsed.success || parsed.output.id !== 2) continue
      const { error, result } = parsed.output
      if (!result) throw pluginDiagnostics.AGENT_PLUGIN_CODEX_HOOKS_UNLISTED({ problem: error?.message ?? "hooks/list failed" })
      return result.data.flatMap(entry => entry.hooks)
    }
    throw pluginDiagnostics.AGENT_PLUGIN_CODEX_HOOKS_UNLISTED({ problem: inputError?.message ?? "it closed before it answered." })
  }
  finally {
    child.kill()
  }
}

export interface InstallCodexPluginsOptions {
  plugins: readonly LoadedPlugin[]
  /** The Codex executable. */
  codex: string
  /** The Codex Home of the run. The environment of the Codex commands sets `CODEX_HOME` to it. */
  home: string
  /** The directory that holds the staged marketplace. */
  stage: string
  cwd: string
  env: Record<string, string>
  signal?: AbortSignal
}

/** Stage, install, and enable the plugins in the Codex Home, and trust their hooks. */
export async function installCodexPlugins(options: InstallCodexPluginsOptions): Promise<void> {
  const { codex, cwd, home, plugins, stage } = options
  const env = { ...options.env, CODEX_HOME: home }
  const signal = AbortSignal.any([AbortSignal.timeout(60_000), ...(options.signal ? [options.signal] : [])])
  const fail = (plugin: string, error: unknown) => pluginDiagnostics.AGENT_PLUGIN_CODEX_INSTALL_FAILED({ plugin, problem: error instanceof Error ? error.message : String(error) })
  const names = new Set<string>()
  for (const plugin of plugins) {
    const name = plugin.manifest.name
    if (names.has(name)) throw fail(plugin.key, `More than one selection uses the Codex plugin name "${name}". Select each name once.`)
    names.add(name)
  }
  signal.throwIfAborted()
  await mkdir(join(stage, ".agents", "plugins"), { recursive: true })
  for (const plugin of plugins) {
    signal.throwIfAborted()
    await stagePlugin(plugin, join(stage, "plugins", plugin.manifest.name), signal)
  }
  signal.throwIfAborted()
  await writeFile(join(stage, ".agents", "plugins", "marketplace.json"), JSON.stringify({
    name: codexPluginMarketplace,
    plugins: plugins.map(({ manifest: { name } }) => ({ name, source: { source: "local", path: `./plugins/${name}` }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" } })),
  }))
  await run(codex, ["plugin", "marketplace", "add", stage], { cwd, env, signal }).catch((error: unknown) => { throw fail(plugins[0]!.key, error) })
  for (const plugin of plugins) {
    await run(codex, ["plugin", "add", `${plugin.manifest.name}@${codexPluginMarketplace}`, "--json"], { cwd, env, signal }).catch((error: unknown) => { throw fail(plugin.key, error) })
  }
  if (!plugins.some(plugin => plugin.hooks)) return
  const hooks = await listCodexHooks(codex, cwd, env, signal).catch((error: unknown) => { throw fail(plugins[0]!.key, error) })
  const trusted = plugins.flatMap((plugin) => {
    const id = `${plugin.manifest.name}@${codexPluginMarketplace}`
    const expected = Object.values(plugin.hooks?.hooks ?? {}).flat().length
    const listed = hooks.filter(hook => hook.pluginId === id)
    if (listed.length !== expected || new Set(listed.map(hook => hook.key)).size !== expected) {
      throw pluginDiagnostics.AGENT_PLUGIN_CODEX_HOOKS_UNLISTED({ problem: `Expected ${expected} distinct hooks for "${id}", received ${listed.length} entries.` })
    }
    return listed.map(hook => `\n[hooks.state.${JSON.stringify(hook.key)}]\ntrusted_hash = ${JSON.stringify(hook.currentHash.split("/")[0])}\n`)
  })
  const config = join(home, "config.toml")
  await writeFile(config, `${await readFile(config, "utf8")}${trusted.join("")}`)
}
