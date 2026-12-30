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

import { shellQuote } from "@vite-hub/internal/shell-quote"
import type { PluginHookEvent } from "@vite-hub/internal/agent-plugins"
import { nativePluginShim, nativePluginShimFile, type NativeShimConfig, type NativeShimProcess } from "./native-plugin-shim.ts"
import { pluginDiagnostics } from "../plugin-diagnostics.ts"

import type { LoadedPlugin } from "./plugin-loader.ts"

const run = promisify(execFile)

/** The marketplace that holds the staged plugins in the Codex Home. */
export const codexPluginMarketplace = "vitehub"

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
  const { hooks, shim } = codexNativeHooks(plugin)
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

function parseJsonLine(line: string): unknown {
  try {
    return JSON.parse(line)
  }
  catch {
    return undefined
  }
}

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
      const parsed = v.safeParse(hooksListMessageSchema, parseJsonLine(line))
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
