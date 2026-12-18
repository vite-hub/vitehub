/*
 * Install loaded Agent Plugins into a private Codex Home for `codexDriver({ plugins })`.
 *
 * Codex does not read an Agent Plugins package as it is: it needs `.codex-plugin/plugin.json`, hooks in
 * `hooks/hooks.json`, a marketplace, and a trusted hash for each hook. `installCodexPlugins` stages a copy of each
 * plugin root in that layout, adds the staged marketplace with the Codex CLI, installs each plugin, and trusts the
 * hooks that Codex lists for these plugins. Codex runs only the hooks: ViteHub keeps loading the Skills and MCP servers
 * of the plugins (`LoadedPlugin.native`), so the copy leaves them out and Codex does not load them twice. Each portable
 * hook handler runs through the native plugin shim, which maps the native Codex input and output to the portable ones.
 * Codex installs plugins by name, so two plugins with one `name` are refused. The caller passes a Codex Home that
 * belongs to the run.
 *
 * Codex lists hooks through `hooks/list` of its app server, which stops when its input closes. Its `currentHash` is
 * `<handler hash>/<plugin hash>`, and Codex trusts a hook whose `trusted_hash` is the handler hash.
 */
import { execFile, spawn } from "node:child_process"
import { cp, mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import { join, relative } from "node:path"
import { createInterface } from "node:readline"
import { promisify } from "node:util"

import { isPathInside } from "@vite-hub/internal/paths"
import * as v from "valibot"

import { pluginDiagnostics } from "../plugin-diagnostics.ts"
import { nativePluginShim, nativePluginShimFile } from "./native-plugin-shim.ts"
import { shellQuote } from "./pull-request-checkout.ts"

import type { PluginHookEvent } from "@vite-hub/internal/agent-plugins"
import type { NativeShimConfig, NativeShimProcess } from "./native-plugin-shim.ts"
import type { LoadedPlugin } from "./plugin-loader.ts"

const run = promisify(execFile)

/** The marketplace that holds the staged plugins in the Codex Home. */
export const codexPluginMarketplace = "vitehub"

const excluded = new Set(["plugin.json", "hooks.json", "mcp.json", "skills", ".mcp.json", ".codex-plugin", ".claude-plugin", join("hooks", "hooks.json"), ".vitehub"])

const toolEvents = new Set(["PreToolUse", "PostToolUse"])

/** The native `hooks/hooks.json` of a plugin and the processes of its shim: one Codex hook per portable handler. */
export function codexNativeHooks(plugin: Pick<LoadedPlugin, "data" | "hooks">, node = process.execPath): { hooks: Record<string, unknown[]>, shim: NativeShimConfig } {
  const native: Record<string, unknown[]> = {}
  const processes: NativeShimProcess[] = []
  for (const [event, handlers] of Object.entries(plugin.hooks?.hooks ?? {})) {
    // SAFETY: parsePluginHooks keeps only members whose name is a hook event.
    const hookEvent = event as PluginHookEvent
    native[event] = handlers.map((handler) => {
      const index = processes.push({ args: [...handler.args ?? []], command: handler.command, data: plugin.data, event: hookEvent, mode: "hook" }) - 1
      return {
        ...(toolEvents.has(event) ? { matcher: "*" } : {}),
        hooks: [{ type: "command", command: `${shellQuote(node)} "\${PLUGIN_ROOT}/.vitehub/${nativePluginShimFile}" "\${PLUGIN_ROOT}/.vitehub/processes.json" ${index}` }],
      }
    })
  }
  return { hooks: native, shim: { allow: "output", processes } }
}

async function stagePlugin(plugin: LoadedPlugin, target: string): Promise<void> {
  const root = await realpath(plugin.root)
  await cp(root, target, {
    recursive: true,
    dereference: true,
    async filter(source) {
      if (excluded.has(relative(root, source))) return false
      const resolved = await realpath(source).catch(() => undefined)
      return resolved !== undefined && (resolved === root || isPathInside(root, resolved))
    },
  })
  const { description, name, version } = plugin.manifest
  await mkdir(join(target, ".codex-plugin"), { recursive: true })
  await writeFile(join(target, ".codex-plugin", "plugin.json"), JSON.stringify({ name, version: version ?? "0.0.0", ...(description ? { description } : {}) }))
  if (!plugin.hooks) return
  const { hooks, shim } = codexNativeHooks(plugin)
  await mkdir(join(target, "hooks"), { recursive: true })
  await mkdir(join(target, ".vitehub"), { recursive: true })
  await writeFile(join(target, "hooks", "hooks.json"), JSON.stringify({ hooks }))
  await writeFile(join(target, ".vitehub", "processes.json"), JSON.stringify(shim))
  await writeFile(join(target, ".vitehub", nativePluginShimFile), nativePluginShim)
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
  child.on("error", () => undefined)
  try {
    child.stdin.write([
      { id: 1, method: "initialize", params: { clientInfo: { name: "vitehub", version: "0" } } },
      { method: "initialized" },
      { id: 2, method: "hooks/list", params: { cwds: [cwd] } },
    ].map(message => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`).join(""))
    for await (const line of createInterface({ input: child.stdout })) {
      const parsed = v.safeParse(hooksListMessageSchema, parseJsonLine(line))
      if (!parsed.success || parsed.output.id !== 2) continue
      const { error, result } = parsed.output
      if (!result) throw pluginDiagnostics.AGENT_PLUGIN_CODEX_HOOKS_UNLISTED({ problem: error?.message ?? "hooks/list failed" })
      return result.data.flatMap(entry => entry.hooks)
    }
    throw pluginDiagnostics.AGENT_PLUGIN_CODEX_HOOKS_UNLISTED({ problem: "it closed before it answered." })
  }
  finally {
    child.kill()
  }
}

function parseJsonLine(line: string): unknown {
  try {
    return JSON.parse(line)
  }
  catch {
    return undefined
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
  const names = new Map<string, string>()
  for (const plugin of plugins) {
    const other = names.get(plugin.manifest.name)
    if (other !== undefined) throw fail(plugin.key, `plugin "${other}" has the same name, "${plugin.manifest.name}", and Codex installs plugins by name.`)
    names.set(plugin.manifest.name, plugin.key)
  }
  await mkdir(join(stage, ".agents", "plugins"), { recursive: true })
  await Promise.all(plugins.map(plugin => stagePlugin(plugin, join(stage, "plugins", plugin.manifest.name))))
  await writeFile(join(stage, ".agents", "plugins", "marketplace.json"), JSON.stringify({
    name: codexPluginMarketplace,
    plugins: plugins.map(({ manifest: { name } }) => ({ name, source: { source: "local", path: `./plugins/${name}` }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" } })),
  }))
  await run(codex, ["plugin", "marketplace", "add", stage], { cwd, env, signal }).catch((error: unknown) => { throw fail(plugins[0]!.key, error) })
  for (const plugin of plugins) {
    await run(codex, ["plugin", "add", `${plugin.manifest.name}@${codexPluginMarketplace}`, "--json"], { cwd, env, signal }).catch((error: unknown) => { throw fail(plugin.key, error) })
  }
  if (!plugins.some(plugin => plugin.hooks)) return
  const ids = new Set(plugins.map(plugin => `${plugin.manifest.name}@${codexPluginMarketplace}`))
  const hooks = await listCodexHooks(codex, cwd, env, signal).catch((error: unknown) => { throw fail(plugins[0]!.key, error) })
  const trusted = hooks.filter(hook => hook.pluginId && ids.has(hook.pluginId))
    .map(hook => `\n[hooks.state.${JSON.stringify(hook.key)}]\ntrusted_hash = ${JSON.stringify(hook.currentHash.split("/")[0])}\n`)
  const config = join(home, "config.toml")
  await writeFile(config, `${await readFile(config, "utf8")}${trusted.join("")}`)
}

