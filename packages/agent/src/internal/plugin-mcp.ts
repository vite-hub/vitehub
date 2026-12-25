/*
 * Connects the MCP servers of loaded plugins (Agent Plugins specification 1.1.0, sections 7.2 and 9).
 *
 * Each valid server of each plugin becomes one server of an MCP tool capability, whose tools are named
 * `plugin_<plugin>_<server>_<tool>`. A stdio server runs through a trusted-host `SandboxSession` that the Invocation
 * opens on first use. Its `cwd` and a `./` command must stay in their base directory after links are resolved. An HTTP
 * or SSE server gets its configured headers only where the request has no header of the same name, and only on the
 * origin of its `url`: a redirect or an SSE endpoint on another origin is refused. A server can name a Connection,
 * which then carries its requests. A server that is invalid, cannot run on this host, or fails to start or connect is
 * left out with a report on its plugin. The other servers and components keep working.
 */
import type { PluginRemoteMcpServer, PluginStdioMcpServer } from "@vite-hub/internal/agent-plugins"
import type { SandboxSession } from "@vite-hub/sandbox"
import type { McpClientConfig } from "../mcp/types.ts"
import type { AgentCapabilityRuntimeContext } from "../types.ts"
import type { ResolvedMcpToolServer } from "./mcp-tool-capability.ts"
import type { LoadedPlugin } from "./plugin-loader.ts"
import type { PluginStdioTransport } from "./plugin-stdio-transport.ts"

import { join } from "node:path"

import { expandStdioServer, resolveContainedPath } from "@vite-hub/internal/agent-plugins"

import { withMcpConnection } from "../capabilities/mcp.ts"
import { pluginDiagnostics } from "../plugin-diagnostics.ts"
import { defineMcpToolCapability, withMcpInitializationCompatibility } from "./mcp-tool-capability.ts"
import { getLoadedPlugins } from "./plugin-loader.ts"
import { createPluginStdioTransport, resolvePluginCommand } from "./plugin-stdio-transport.ts"

export interface PluginMcpServerOptions {
  /** The Connection that carries the requests of an HTTP or SSE server. */
  connection: string
}

export interface PluginHostSession {
  session: SandboxSession
  path: (hostPath: string) => string
  realpath: (hostPath: string) => Promise<string>
}

interface PluginMcpInvocation {
  servers: Map<string, { plugin: LoadedPlugin, server: string, transport?: PluginStdioTransport }>
  dataDirs: Map<string, Promise<string>>
  getHost?: () => ReturnType<typeof openPluginHostSession>
  host?: ReturnType<typeof openPluginHostSession>
}

const maxRedirects = 5

/** The MCP servers of the plugins that `agentPlugins()` loaded for an Invocation. */
export function definePluginMcp(options: { servers: ReadonlyMap<string, Readonly<Record<string, PluginMcpServerOptions>>> }) {
  const invocations = new WeakMap<AgentCapabilityRuntimeContext, PluginMcpInvocation>()
  const capability = defineMcpToolCapability({
    id: "agent-plugins",
    integrityLabel: "plugin MCP",
    invalidServerMessage: "[vitehub] A plugin MCP server gave no MCP client config.",
    servers(context) {
      const invocation = invocations.get(context)!
      return getLoadedPlugins(context.context).filter(plugin => !plugin.native).flatMap(plugin => Object.entries(plugin.mcp?.servers ?? {}).map(([server, config]) => {
        const name = `${plugin.key}/${server}`
        const serverOptions = options.servers.get(plugin.key)
        const connection = serverOptions && Object.hasOwn(serverOptions, server) ? serverOptions[server]!.connection : undefined
        const entry: { plugin: LoadedPlugin, server: string, transport?: PluginStdioTransport } = { plugin, server }
        invocation.servers.set(name, entry)
        return {
          name,
          resolve: async (): Promise<ResolvedMcpToolServer | false> => config.type === "stdio"
            ? await stdioServer(context, invocation, entry, config)
            : await remoteServer(context, name, config, connection),
        }
      }))
    },
    onServerFailure(context, name, error) {
      const entry = invocations.get(context)?.servers.get(name)
      if (!entry) return
      const exit = entry.transport?.exit
      entry.plugin.reports.push({
        code: "mcp.server-unavailable",
        message: `MCP server "${entry.server}" could not connect: ${failureReason(error)}${exit ? ` (${exit})` : ""}`,
        path: ["mcpServers", entry.server],
      })
    },
    toolName: (server, tool) => `plugin_${server}_${tool}`.replace(/\W/g, "_"),
  })

  return {
    async resolve(context: AgentCapabilityRuntimeContext, getHost?: () => ReturnType<typeof openPluginHostSession>): Promise<void> {
      invocations.set(context, { dataDirs: new Map(), getHost, servers: new Map() })
      await capability.resolve!(context)
    },
    async close(context: AgentCapabilityRuntimeContext): Promise<void> {
      const invocation = invocations.get(context)
      const host = invocation?.getHost ? undefined : invocation?.host
      invocations.delete(context)
      try {
        await capability.close?.(context)
      }
      finally {
        await (await host?.catch(() => undefined))?.close()
      }
    },
  }
}

async function stdioServer(
  context: AgentCapabilityRuntimeContext,
  invocation: PluginMcpInvocation,
  entry: { plugin: LoadedPlugin, server: string, transport?: PluginStdioTransport },
  config: PluginStdioMcpServer,
): Promise<ResolvedMcpToolServer | false> {
  const { plugin, server } = entry
  const report = (code: string, message: string, field?: string) => {
    plugin.reports.push({ code, message, path: ["mcpServers", server, ...(field ? [field] : [])] })
    return false as const
  }
  if (!plugin.processHost) return report("mcp.transport-unsupported", `MCP server "${server}" is a stdio server, and this host cannot start processes.`)
  const host = await (invocation.getHost ? invocation.getHost() : (invocation.host ??= openPluginHostSession(context.abortSignal)))
  let dataDir = invocation.dataDirs.get(plugin.data)
  if (!dataDir) {
    dataDir = host.session.fs.mkdir(host.path(plugin.data), { recursive: true }).then(() => host.realpath(plugin.data))
    invocation.dataDirs.set(plugin.data, dataDir)
  }
  const directories = { root: plugin.root, data: await dataDir }
  const expanded = expandStdioServer(config, directories)
  const realpath = (target: string) => target === plugin.root ? Promise.resolve(plugin.root) : target === plugin.data ? Promise.resolve(directories.data) : host.realpath(target)
  const [cwd, command] = await Promise.all([
    expanded.cwd ? resolveContainedPath(expanded.cwd, realpath).catch(() => undefined) : undefined,
    resolvePluginCommand(config.command, plugin.root, realpath),
  ])
  if (!cwd) return report("mcp.server-invalid", `The cwd of MCP server "${server}" does not resolve to a directory in its base directory.`, "cwd")
  if (!command) return report("mcp.server-invalid", `The command of MCP server "${server}" does not resolve to a file in the plugin root.`, "command")
  entry.transport = createPluginStdioTransport(host.session, { args: expanded.args, command, cwd: host.path(cwd), directories, env: expanded.env })
  const transport = entry.transport
  return { connection: withMcpInitializationCompatibility({ transport }), cancelDiscovery: () => void transport.close(), skills: false }
}

/** Open the trusted-host Sandbox session that runs the processes of plugins. Paths in it are host paths. */
export async function openPluginHostSession(signal: AbortSignal | undefined): Promise<PluginHostSession & { close: () => Promise<void> }> {
  // SAFETY: The split specifier keeps the optional Sandbox package out of the bundle; it resolves to @vite-hub/sandbox.
  const { useSandbox } = await import("@vite-hub/" + "sandbox") as typeof import("@vite-hub/sandbox")
  const [error, session] = await useSandbox(undefined, { cwd: "/", driver: "trusted-host" }).open({ signal })
  if (error) throw error
  const path = (hostPath: string) => join(session.cwd, hostPath)
  return {
    close: () => session.close(),
    path,
    async realpath(hostPath) {
      if (!session.fs.realpath) throw pluginDiagnostics.AGENT_PLUGIN_SANDBOX_UNSUPPORTED({ problem: "cannot resolve real paths" })
      return await session.fs.realpath(path(hostPath))
    },
    session,
  }
}

async function remoteServer(context: AgentCapabilityRuntimeContext, name: string, config: PluginRemoteMcpServer, connection: string | undefined): Promise<ResolvedMcpToolServer> {
  const transport = { type: config.type === "sse" ? "sse" as const : "http" as const, url: config.url }
  const bound = connection !== undefined ? await withMcpConnection(context, name, { connection, transport }) : null
  // SAFETY: withMcpConnection() returns an http or sse transport config with the URL of `transport`.
  const configured = (bound?.config.transport ?? transport) as Extract<McpClientConfig["transport"], { url: string }>
  const controller = new AbortController()
  const send = pluginRemoteFetch(config.url, config.headers ?? {}, configured.fetch ?? globalThis.fetch, controller.signal)
  const mcp: McpClientConfig = {
    ...bound?.config,
    transport: {
      ...configured,
      fetch: send,
    },
  }
  return { connection: withMcpInitializationCompatibility(mcp), cancelDiscovery: () => controller.abort(), ...(bound ? { connectionBinding: bound.binding } : {}), skills: false }
}

/**
 * A fetch that adds the configured headers that a request does not already have, follows redirects on the origin of
 * `url`, and refuses a request or a redirect to another origin, so that configured headers never leave their origin.
 */
export function pluginRemoteFetch(url: string, headers: Readonly<Record<string, string>>, fetch: typeof globalThis.fetch, discovery: AbortSignal): typeof globalThis.fetch {
  const origin = new URL(url).origin
  return async (input, init) => {
    const request = new Request(input, init)
    const lifetime = request.method === "DELETE" ? AbortSignal.timeout(5000) : discovery
    const signal = AbortSignal.any([request.signal, lifetime])
    let method = request.method
    let body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.text()
    const outgoing = new Headers(request.headers)
    for (const [name, value] of Object.entries(headers)) {
      if (!outgoing.has(name)) outgoing.set(name, value)
    }
    let target = new URL(request.url)
    for (let redirects = 0; ; redirects++) {
      if (target.origin !== origin) throw pluginDiagnostics.AGENT_PLUGIN_MCP_ORIGIN_REFUSED({ from: origin, kind: redirects ? "redirect" : "request", to: target.origin })
      const response = await fetch(target, { body, headers: outgoing, method, redirect: "manual", signal })
      const location = [301, 302, 303, 307, 308].includes(response.status) ? response.headers.get("location") : null
      if (location === null) return response
      await response.body?.cancel()
      if (redirects === maxRedirects) throw pluginDiagnostics.AGENT_PLUGIN_MCP_REDIRECT_LIMIT({ max: maxRedirects, url })
      if ((response.status === 303 && method !== "HEAD" && method !== "GET") || ((response.status === 301 || response.status === 302) && method === "POST")) {
        method = "GET"
        body = undefined
        for (const header of ["content-encoding", "content-language", "content-length", "content-location", "content-type"]) outgoing.delete(header)
      }
      target = new URL(location, target)
    }
  }
}

function failureReason(error: unknown): string {
  let current = error
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (current.message.includes("Refused a cross-origin redirect")) return "Refused a cross-origin redirect."
    if (current.message.includes("Endpoint origin does not match connection origin")) return "Endpoint origin does not match connection origin."
    if (current.name === "TimeoutError") return "Discovery timed out."
    if (current.message.includes("Duplicate MCP tool name")) return "A normalized tool name is already in use."
    current = current.cause
  }
  return "Check the server configuration and availability."
}
