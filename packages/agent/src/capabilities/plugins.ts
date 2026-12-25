/*
 * The `agentPlugins()` Capability: load Agent Plugins packages into an Agent.
 *
 * Each entry of `plugins` is a source: a local directory, a Workspace Source such as `github()`, or `pluginArchive()`.
 * For each Invocation the Capability opens each source, loads the plugin, and gives the Skills of the plugin to the
 * Agent under `.agents/skills/<name>/`, the same location that `mcp()` uses for the Skills of an MCP server. It keeps
 * the loaded plugins (`getLoadedPlugins`) and their hooks, which the Driver runs (`getPluginHooks`), connects the
 * MCP servers of the plugins and adds their tools, records the reports of each part that it ignored or could not
 * connect (`getPluginReports`), and sets the inspection state. It closes the MCP clients, server processes and hook
 * host when the Invocation ends.
 *
 * A plugin that is rejected stops the Invocation with an `AGENT_PLUGIN_*` diagnostic. A remote source that is not
 * pinned stops the definition of the Agent.
 */
import { isRecord } from "@vite-hub/internal/object"
import * as v from "valibot"

import { defineCapability, workspaceMaterializationPathsSymbol } from "../capability-runtime.ts"
import { colocatedAgentSkillsContextKey } from "../internal/colocated-agent-skills.ts"
import { mcpSkillsRoot, mcpSkillsWorkspaceContribution } from "../internal/mcp-skills.ts"
import { activeAgentInvocationScope } from "../internal/invocation-scope.ts"
import { createPluginHooks } from "../internal/plugin-hook-host.ts"
import { getPluginHooks, setPluginHooks } from "../internal/plugin-hooks.ts"
import { getLoadedPlugins, loadPlugin, setLoadedPlugins } from "../internal/plugin-loader.ts"
import { definePluginMcp, openPluginHostSession } from "../internal/plugin-mcp.ts"
import { openPluginSource, pluginArchiveKind, resolvePluginSource } from "../internal/plugin-source.ts"
import { pluginDiagnostics } from "../plugin-diagnostics.ts"

import type { LoadedPlugin, PluginComponentSwitches } from "../internal/plugin-loader.ts"
import type { PluginMcpServerOptions } from "../internal/plugin-mcp.ts"
import type { AgentPluginSource, OpenedPluginSource, PluginArchiveSource } from "../internal/plugin-source.ts"
import type { AgentCapabilityDefinition, AgentRunInput } from "../types.ts"
import type { PluginReport } from "@vite-hub/internal/agent-plugins"

export type { AgentPluginSource, PluginArchiveSource, PluginComponentSwitches, PluginMcpServerOptions }

export interface AgentPluginOptions {
  source: AgentPluginSource
  /** Set a component type to `false` to leave it out. Each component type is on by default. */
  components?: PluginComponentSwitches
  /** Options for the MCP servers of the plugin, by server name. */
  mcp?: Record<string, PluginMcpServerOptions>
}

export interface AgentPluginsCapabilityOptions {
  /** The plugins by key. The key names the plugin in diagnostics, reports, and its data directory. */
  plugins: Record<string, AgentPluginSource | AgentPluginOptions>
  /** The directory that holds remote plugin roots and plugin data. The default is `.vitehub/data`. */
  dataDir?: string
}

/** One part of a plugin that the loader ignored. Read the list with `getPluginReports(input)`. */
export interface AgentPluginReport extends PluginReport {
  /** The key of the plugin in `agentPlugins({ plugins })`. */
  plugin: string
}

const pluginReportsContextKey = "vitehub.plugins.reports"

const pluginReportSchema = v.object({
  code: v.string(),
  message: v.string(),
  path: v.array(v.union([v.string(), v.number()])),
  plugin: v.string(),
})

/** A plugin source that is a served `.tar.gz` archive. `integrity` is the digest of the archive: `sha256-<base64>`,
 * or `sha256:<hex>` as the `index.json` of `servePlugin()` lists it. */
export function pluginArchive(options: { url: string, integrity?: string }): PluginArchiveSource {
  return { integrity: options.integrity, kind: pluginArchiveKind, url: options.url }
}

/** Return the plugin reports recorded in an Agent run input. */
export function getPluginReports(input: AgentRunInput): AgentPluginReport[] {
  const reports = isRecord(input.context) ? input.context[pluginReportsContextKey] : undefined
  if (!Array.isArray(reports)) return []
  return reports.flatMap((report) => {
    const parsed = v.safeParse(pluginReportSchema, report)
    return parsed.success ? [parsed.output] : []
  })
}

function nativePluginKeys(driver: unknown): ReadonlySet<string> {
  return new Set(isRecord(driver) && driver.kind === "provider" && driver.provider === "claude-code" && Array.isArray(driver.plugins) ? driver.plugins : [])
}

function reportUnmediatedHooks(plugin: LoadedPlugin, driver: unknown): void {
  if (!plugin.hooks || plugin.native || !isRecord(driver) || driver.kind !== "provider") return
  if (driver.provider === "codex" && Array.isArray(driver.plugins) && driver.plugins.includes(plugin.key)) return
  for (const event of ["PreToolUse", "PostToolUse"] as const) {
    if (!Object.hasOwn(plugin.hooks.hooks, event)) continue
    const { message } = pluginDiagnostics.AGENT_PLUGIN_HOOKS_UNMEDIATED({ event, plugin: plugin.key, provider: String(driver.provider) })
    plugin.reports.push({ code: "hooks.unmediated", message, path: ["hooks", event] })
  }
}

function isPluginOptions(entry: AgentPluginSource | AgentPluginOptions): entry is AgentPluginOptions {
  return isRecord(entry) && "source" in entry && !("mount" in entry)
}

/** Load Agent Plugins packages into the Agent: their Skills, and the parsed `mcp.json` and `hooks.json`. */
export function agentPlugins(options: AgentPluginsCapabilityOptions): AgentCapabilityDefinition {
  const capabilityId = crypto.randomUUID()
  const entries = Object.entries(options.plugins).map(([key, entry]) => {
    if (!/^[\w-][\w.-]*$/.test(key)) {
      throw pluginDiagnostics.AGENT_PLUGIN_SOURCE_INVALID({ plugin: key, problem: "The key can contain only letters, digits, `_`, `-`, and `.`, and cannot start with `.`." })
    }
    const { components, mcp, source } = isPluginOptions(entry) ? entry : { components: undefined, mcp: undefined, source: entry }
    const servers = components?.mcp !== false && mcp
      ? Object.fromEntries(Object.entries(mcp).map(([name, server]) => [name, { connection: server.connection }]))
      : undefined
    return { components, key, mcp: servers, source: resolvePluginSource(key, source) }
  })
  const usesConnections = entries.some(entry => entry.mcp && Object.values(entry.mcp).some(server => server.connection !== undefined))
  const opened = new Map<string, Promise<OpenedPluginSource>>()
  const loadedImmutable = new Map<string, Promise<LoadedPlugin>>()
  const hostByInvocation = new WeakMap<object, { close: () => Promise<void> }>()
  const mcpActive = new WeakSet<object>()
  const mcp = definePluginMcp({ servers: new Map(entries.flatMap(entry => entry.mcp ? [[entry.key, entry.mcp]] : [])) })

  const capability = defineCapability({
    id: "agent-plugins",
    inspection: {
      label: "Plugins",
      view: {
        root: "root",
        elements: {
          root: { type: "Stack", props: {}, children: ["empty", "plugins"] },
          empty: { type: "Text", props: { text: { $state: "/empty" } } },
          plugins: { type: "Stack", props: {}, repeat: { statePath: "/plugins", key: "name" }, children: ["plugin"] },
          plugin: { type: "Section", props: { title: { $item: "/name" } }, children: ["package", "skills", "mcp", "hooks", "reports"] },
          package: { type: "KeyValue", props: { label: "Plugin", value: { $item: "/plugin" } } },
          skills: { type: "KeyValue", props: { label: "Skills", value: { $item: "/skills" } } },
          mcp: { type: "KeyValue", props: { label: "MCP servers", value: { $item: "/mcpServers" } } },
          hooks: { type: "KeyValue", props: { label: "Hook handlers", value: { $item: "/hookHandlers" } } },
          reports: { type: "KeyValue", props: { label: "Reports", value: { $item: "/reportSummary" } } },
        },
      },
    },
    metadata: { plugins: entries.map(entry => entry.key) },
    ...(usesConnections ? { requires: [{ primitive: "connections" }] } : {}),
    async resolve(context) {
      const agent = context.agentIdentity?.name ?? "agent"
      const root = activeAgentInvocationScope() === undefined
      const native = nativePluginKeys(context.agentDriver)
      const plugins: LoadedPlugin[] = await Promise.all(entries.map(async ({ components, key, mcp: servers, source }) => {
        if (native.has(key) && servers && Object.values(servers).some(server => server.connection !== undefined)) {
          throw pluginDiagnostics.AGENT_PLUGIN_DRIVER_UNSUPPORTED({ driver: "claudeCodeDriver", problem: `Plugin "${key}" uses an MCP Connection that only ViteHub can apply.` })
        }
        const cacheKey = `${agent}\0${key}`
        const immutable = source.kind === "archive" || (source.kind === "source" && source.source.name === "github")
        const load = async () => {
          let pending = opened.get(cacheKey)
          if (!pending) {
            pending = openPluginSource({ agent, dataDir: options.dataDir, key, source })
            opened.set(cacheKey, pending)
            pending.catch(() => opened.delete(cacheKey))
          }
          return await loadPlugin({ ...await pending, components, key })
        }
        let pendingLoad = loadedImmutable.get(cacheKey)
        if (!pendingLoad) {
          pendingLoad = load()
          if (immutable) {
            loadedImmutable.set(cacheKey, pendingLoad)
            pendingLoad.catch(() => loadedImmutable.delete(cacheKey))
          }
        }
        const plugin = immutable ? structuredClone(await pendingLoad) : await pendingLoad
        if (!root && plugin.hooks) {
          delete plugin.hooks.hooks.SessionStart
          delete plugin.hooks.hooks.Stop
        }
        return { ...plugin, native: native.has(key) }
      }))
      const driver = context.agentDriver
      const drivers = isRecord(driver) && Array.isArray(driver.fallbacks) ? [driver, ...driver.fallbacks] : [driver]
      for (const plugin of plugins) {
        for (const candidate of drivers) reportUnmediatedHooks(plugin, candidate)
      }
      setLoadedPlugins(context.context, plugins)
      let sharedHost: ReturnType<typeof openPluginHostSession> | undefined
      const getHost = () => {
        if (!sharedHost) {
          sharedHost = openPluginHostSession(undefined)
          sharedHost.catch(() => { sharedHost = undefined })
        }
        return sharedHost
      }
      hostByInvocation.set(context.context, { close: async () => { await (await sharedHost?.catch(() => undefined))?.close() } })
      if (plugins.some(plugin => !plugin.native && plugin.mcp && Object.keys(plugin.mcp.servers).length)) {
        mcpActive.add(context.context)
        await mcp.resolve(context, getHost)
      }

      const refreshInspection = async () => await context.inspection.set({
        empty: plugins.length ? "" : "No plugins configured.",
        plugins: plugins.map(plugin => ({
          hookHandlers: plugin.hooks ? Object.values(plugin.hooks.hooks).flat().length : 0,
          mcpServers: plugin.mcp ? Object.keys(plugin.mcp.servers).length : 0,
          name: plugin.key,
          plugin: `${plugin.manifest.name}@${plugin.manifest.version ?? "unversioned"} (Agent Plugins ${plugin.specVersion})`,
          reportSummary: plugin.reports.map(report => `${report.code}: ${report.message}`).join("\n") || "None",
          reports: plugin.reports.map(report => ({ code: report.code, message: report.message, path: report.path.join("/") })),
          skillCount: plugin.skills.length,
          skills: plugin.skills.map(skill => skill.name).join(", ") || "None",
          specVersion: plugin.specVersion,
          version: plugin.manifest.version ?? "",
        })),
      })
      const reports = plugins.flatMap(plugin => plugin.reports.map(report => ({ ...report, plugin: plugin.key })))
      const input = context.input.get()
      const published = [...getPluginReports(input), ...reports]
      const hooks = createPluginHooks(plugins, async (plugin, report) => {
        published.push({ ...report, plugin })
        await refreshInspection()
      }, getHost)
      if (hooks) {
        hooks.root = root
        hooks.sessionScope = JSON.stringify([capabilityId, agent, context.run?.origin, context.invoker.kind, context.invoker.id])
        setPluginHooks(context.context, hooks)
      }
      const nativePlugins = plugins.filter(plugin => plugin.native)
      for (const plugin of nativePlugins) {
        plugin.publishReport = async (report) => {
          published.push({ ...report, plugin: plugin.key })
          await refreshInspection()
        }
      }
      if (hooks || reports.length || nativePlugins.length) {
        context.input.set({ ...input, context: { ...(isRecord(input.context) ? input.context : {}), [pluginReportsContextKey]: published } })
      }
      await refreshInspection()
    },
    async workspace(context) {
      const servers = getLoadedPlugins(context.context).filter(plugin => !plugin.native).map(plugin => ({ server: plugin.key, skills: plugin.skills }))
      return await mcpSkillsWorkspaceContribution(servers, context.workspaceDefinition, context.workspaceMaterializationPaths, context.context.get(colocatedAgentSkillsContextKey), "plugin.skills")
    },
    async close(context) {
      const hooks = getPluginHooks(context.context)
      hooks?.releaseStartup?.()
      try {
        await Promise.all([mcpActive.has(context.context) && mcp.close(context), hooks?.close()])
      }
      finally {
        await hostByInvocation.get(context.context)?.close()
      }
    },
  })
  return Object.assign(capability, { [workspaceMaterializationPathsSymbol]: [mcpSkillsRoot] })
}
