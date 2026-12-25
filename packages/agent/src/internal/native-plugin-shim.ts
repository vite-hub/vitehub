/*
 * The shim through which Codex and Claude Code start the hook handlers and stdio MCP servers of a native plugin
 * (Agent Plugins specification 1.1.0, sections 7.3.3 and 9.1).
 *
 * The harness runs `node <shim> <processes.json> <index>`. The file holds `{ allow, processes }`. The shim starts one
 * process with `PATH`, `HOME`, `LANG` and `TMPDIR` from the harness, then the configured `env`, then `PLUGIN_ROOT` and
 * `PLUGIN_DATA`, and creates `PLUGIN_DATA` first. A `./` command resolves in the plugin root and must stay there after
 * links are resolved. Without a `root`, the plugin root is the `root` directory beside the file, which is
 * where Codex copies a staged plugin.
 *
 * A hook handler gets the portable input of its event, and its output maps back to the native output that both harnesses
 * read. A handler that fails, runs past 60 seconds, writes more than 1 MiB, or writes output that the event does not
 * allow makes the shim exit with 1, which both harnesses report without blocking. It never exits with 2, which blocks.
 * `allow: "output"` maps an `allow` of `PreToolUse` to a native allow; `"silent"` gives no output, so the permission
 * rules of the harness still apply.
 */
import type { PluginHookEvent } from "@vite-hub/internal/agent-plugins"

export interface NativeShimProcess {
  mode: "hook" | "mcp"
  event?: PluginHookEvent
  /** A bare command, an absolute path, or a `./` path in the plugin root. */
  command: string
  /** A hook handler gets `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` expanded by the shim. MCP arguments come expanded. */
  args: string[]
  /** The working directory. The default is the plugin root. */
  cwd?: string
  env?: Record<string, string>
  root?: string
  data: string
}

export interface NativeShimConfig {
  allow: "output" | "silent"
  processes: NativeShimProcess[]
  /** The time limit of a hook handler. The default is 60 seconds. */
  timeout?: number
}

export const nativePluginShimFile = "vitehub-plugin-shim.mjs"

export const nativePluginShim = String.raw`import { spawn } from "node:child_process"
import { mkdirSync, readFileSync, realpathSync } from "node:fs"
import { dirname, resolve, sep } from "node:path"

const fail = (message) => { process.stderr.write("[vitehub] " + message + "\n"); process.exit(1) }
const [file, index] = process.argv.slice(2)
const config = JSON.parse(readFileSync(file, "utf8"))
const entry = config.processes[Number(index)]
if (!entry) fail("No plugin process " + index + ".")
const root = entry.root ?? realpathSync(resolve(dirname(file), "root"))
let command = entry.command
if (command.startsWith("./")) {
  let real
  try { real = realpathSync(resolve(root, command)) }
  catch { fail("The command " + command + " does not exist.") }
  if (!real.startsWith(root + sep)) fail("The command " + command + " resolves outside the plugin root.")
  command = real
}
mkdirSync(entry.data, { recursive: true })
const env = Object.create(null)
for (const name of ["PATH", "HOME", "LANG", "TMPDIR"]) if (process.env[name] !== undefined) env[name] = process.env[name]
for (const [name, value] of Object.entries(entry.env ?? {})) env[name] = value
env.PLUGIN_ROOT = root
env.PLUGIN_DATA = entry.data
const cwd = entry.cwd ?? root

if (entry.mode === "mcp") {
  const child = spawn(command, entry.args, { cwd, env, stdio: "inherit" })
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal))
  child.on("error", error => fail(String(error)))
  child.on("exit", code => process.exit(code ?? 1))
}
else {
  const event = entry.event
  const args = entry.args.map(arg => arg.replace(/\$\{PLUGIN_(ROOT|DATA)\}/g, (_, name) => name === "ROOT" ? root : entry.data))
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  const native = JSON.parse(Buffer.concat(chunks).toString("utf8"))
  const input = { hook_event_name: event, session_id: native.session_id, cwd: native.cwd }
  if (event === "UserPromptSubmit") input.prompt = typeof native.prompt === "string" ? native.prompt : ""
  if (event === "PreToolUse" || event === "PostToolUse") Object.assign(input, { tool_use_id: native.tool_use_id, tool_name: native.tool_name, tool_input: native.tool_input ?? null })
  if (event === "PostToolUse") input.tool_result = native.tool_response ?? null
  if (event === "Stop") input.continuation_active = native.stop_hook_active === true
  const limit = 1048576
  const timeout = config.timeout ?? 60000
  const grouped = process.platform !== "win32"
  const child = spawn(command, args, { cwd, env, detached: grouped, stdio: ["pipe", "pipe", "inherit"] })
  const kill = signal => {
    if (grouped && child.pid) {
      try { process.kill(-child.pid, signal) } catch {}
    }
    else child.kill(signal)
  }
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => kill(signal))
  const stop = reason => {
    kill("SIGKILL")
    child.stdout.destroy()
    child.stdin.destroy()
    fail(reason)
  }
  const timer = setTimeout(() => stop("The hook handler ran longer than " + timeout + " ms."), timeout)
  const output = []
  let size = 0
  child.stdout.on("data", (chunk) => {
    size += chunk.length
    if (size > limit) stop("The hook handler wrote more than 1 MiB.")
    else output.push(chunk)
  })
  child.stdin.on("error", () => {})
  child.stdin.end(JSON.stringify(input))
  const code = await new Promise(done => { child.on("error", () => done(-1)); child.on("close", done) })
  clearTimeout(timer)
  if (code !== 0) fail("The hook handler exited with " + code + ".")
  let text
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(output)) }
  catch { fail("The hook handler wrote invalid UTF-8.") }
  if (/^[ \t\n\r]*$/.test(text)) process.exit(0)
  let result
  try { result = JSON.parse(text) }
  catch { fail("The hook handler wrote output that is not JSON.") }
  const keys = result !== null && typeof result === "object" && !Array.isArray(result) ? Object.keys(result).sort().join(",") : ""
  const filled = value => typeof value === "string" && value.length > 0
  const context = keys === "additional_context" && filled(result.additional_context)
  const deny = keys === "decision,reason" && result.decision === "deny" && filled(result.reason)
  let mapped
  if (context && event !== "PreToolUse" && event !== "Stop") mapped = { hookSpecificOutput: { hookEventName: event, additionalContext: result.additional_context } }
  else if (deny && event === "UserPromptSubmit") mapped = { decision: "block", reason: result.reason }
  else if (deny && event === "PreToolUse") mapped = { hookSpecificOutput: { hookEventName: event, permissionDecision: "deny", permissionDecisionReason: result.reason } }
  else if (keys === "decision" && result.decision === "allow" && event === "PreToolUse") {
    if (config.allow !== "output") process.exit(0)
    mapped = { hookSpecificOutput: { hookEventName: event, permissionDecision: "allow" } }
  }
  else if (keys === "decision,reason" && result.decision === "continue" && filled(result.reason) && event === "Stop") mapped = { decision: "block", reason: result.reason }
  else fail("The hook handler wrote output that " + event + " does not allow.")
  process.stdout.write(JSON.stringify(mapped))
}
`
