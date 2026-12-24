import { hasAgentToolStandardSchema } from "../tool-schema.ts"
import { defineCapability, workspaceMaterializationPathsSymbol } from "../capability-runtime.ts"
import { isRuntimeObject, isRuntimeRecord } from "./runtime-type.ts"
import { ViteHubError } from "@vite-hub/runtime"
import { safeAgentTelemetryMetadata } from "./agent-telemetry.ts"
import { loadAiSdk } from "./ai-sdk-runtime.ts"
import { colocatedAgentSkillsContextKey } from "./colocated-agent-skills.ts"
import { mcpSkillsInspectionValue, mcpSkillsRoot, mcpSkillsWorkspaceContribution, readMcpSkills } from "./mcp-skills.ts"
import type { McpSkill } from "./mcp-skills.ts"

import type {
  AgentCapabilityDefinition,
  AgentCapabilityInspectionDefinition,
  AgentCapabilityRequirement,
  AgentInspectionValue,
  AgentCapabilityRuntimeContext,
  AgentRuntimeConfig,
  AgentToolDefinition,
  AgentToolSet,
  MaybePromise,
} from "../types.ts"
import type { McpAvailabilityWarning, McpClient, McpClientConfig, McpConnectionServerConfig, McpFailureKind, McpToolFingerprints, McpToolOverride, McpToolOverrides } from "../mcp/types.ts"
import type { WorkspaceName } from "@vite-hub/workspace"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { agentInspectedInvocationContextKey } from "../invocation-context.ts"

interface McpToolDrift {
  added: string[]
  changed: string[]
  removed: string[]
}

/** Connection that governs the MCP transport. The runtime owns access and approval. */
export interface McpToolServerConnection {
  name: string
}

export interface ResolvedMcpToolServer {
  cancelDiscovery?: () => void
  connection: McpClient | McpClientConfig
  connectionBinding?: McpToolServerConnection
  integrity?: McpToolFingerprints
  owned?: boolean
  /** Read the Agent Skills that the server serves as `skill://` resources. Default: `true`. */
  skills?: boolean
  /** Expose only these server tools. */
  tools?: readonly string[]
}

/** The Connection that carries the requests of an MCP server config. */
export interface McpServerConnection {
  /** The provider's `mcp` endpoint, read only when the config has no `transport.url`. */
  endpoint: () => Promise<string | undefined>
  fetch: (input: string | URL, init?: Pick<RequestInit, "headers" | "method" | "redirect" | "signal"> & { body?: string }) => Promise<Response>
  name: string
}

type McpHttpTransportConfig = Extract<McpClientConfig["transport"], { url: string }>

export interface McpToolServerDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> {
  name: string
  resolve: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<ResolvedMcpToolServer | false | null | undefined>
}

export interface McpToolCapabilityOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> {
  id: string
  degradeUnavailable?: boolean
  inspection?: AgentCapabilityInspectionDefinition
  integrityLabel: string
  invalidServerMessage: string
  metadata?: Record<string, unknown>
  unavailableNotice?: boolean | ((servers: string[], warnings: McpAvailabilityWarning[]) => string)
  requires?: AgentCapabilityRequirement[]
  /** The servers, or a function that gives them for each Invocation. */
  servers: McpToolServerDefinition<TRuntimeConfig, Name>[] | ((context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => McpToolServerDefinition<TRuntimeConfig, Name>[])
  /** Leave out a server that fails to resolve or connect, and pass it the error, instead of failing the Invocation. */
  onServerFailure?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>, server: string, error: unknown) => void
  toolOverrides?: McpToolOverrides
  toolName: (serverName: string, toolName: string) => string
}

function mcpToolDefinitionDriftError(server: string, drift: McpToolDrift, integrityLabel: string) {
  const summarize = (names: string[]) => names.slice(0, 12).map(name => name.slice(0, 128))
  const publicDrift = {
    added: summarize(drift.added),
    changed: summarize(drift.changed),
    removed: summarize(drift.removed),
  }
  const format = (names: string[], total: number) => names.length
    ? `${names.map(name => JSON.stringify(name)).join(", ")}${total > names.length ? `, and ${total - names.length} more` : ""}`
    : "none"
  const publicServer = server.slice(0, 256)
  return new ViteHubError("MCP_TOOL_DEFINITION_DRIFT", `[vitehub] MCP tool-definition drift for server "${publicServer}". Added: ${format(publicDrift.added, drift.added.length)}. Changed: ${format(publicDrift.changed, drift.changed.length)}. Removed: ${format(publicDrift.removed, drift.removed.length)}. Review the server tools before updating ${integrityLabel}.`, {
    details: { server: publicServer, ...publicDrift },
  })
}

function isMcpClient(value: unknown): value is McpClient {
  return isRuntimeRecord(value)
    && typeof value.tools === "function"
    && typeof value.close === "function"
}

function isMcpClientConfig(value: unknown): value is McpClientConfig {
  return isRuntimeObject(value)
    && "transport" in value
}

const secretKeyPattern = /authorization|api[-_ ]?key|cookie|secret|token|password|credential/i

function sanitizeMetadataUrl(value: string | URL): string {
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    return String(value)
  }
  url.username = ""
  url.password = ""
  url.search = ""
  url.hash = ""
  return url.href
}

export function sanitizeMcpMetadata(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === "function") return "[function]"
  if (typeof value === "string") return sanitizeMetadataUrl(value)
  if (!isRuntimeObject(value)) return value
  if (value instanceof URL) return sanitizeMetadataUrl(value)
  if (seen.has(value)) return "[circular]"
  seen.add(value)
  if (Array.isArray(value)) return value.map(item => sanitizeMcpMetadata(item, seen))
  const output: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    output[key] = secretKeyPattern.test(key) ? "[redacted]" : sanitizeMcpMetadata(item, seen)
  }
  return output
}

async function assertMcpToolIntegrity(server: string, tools: Record<string, unknown>, baseline: McpToolFingerprints, integrityLabel: string): Promise<void> {
  const aiSdk = await loadAiSdk()
  if (typeof aiSdk.fingerprintTools !== "function" || typeof aiSdk.detectToolDrift !== "function") {
    throw agentDiagnostics.AGENT_R0561({ message: `[vitehub] ${integrityLabel} requires ai 7.0.19 or newer.` })
  }
  // SAFETY: MCP client tool discovery returns AI SDK tool definitions, while the public adapter keeps their generic shape opaque.
  const current = await aiSdk.fingerprintTools(tools as never)
  const drift = aiSdk.detectToolDrift(current, baseline)
  if (drift.added.length || drift.changed.length) {
    throw mcpToolDefinitionDriftError(server, drift, integrityLabel)
  }
}

function mcpFailureStatus(error: unknown): number | undefined {
  if (!isRuntimeRecord(error)) return undefined
  const sseStatus = error.name === "MCPClientError" && typeof error.message === "string"
    ? /^MCP SSE Transport Error: (\d{3}) /.exec(error.message)?.[1]
    : undefined
  const statusCode = Number(error.statusCode ?? error.status ?? sseStatus)
  return Number.isInteger(statusCode) && statusCode >= 400 && statusCode <= 599 ? statusCode : undefined
}

const connectionAvailabilityCodes = new Set([
  "CONNECTIONS_NEEDS_RECONNECT",
  "CONNECTIONS_NOT_CONNECTED",
  "CONNECTIONS_PROVIDER_FAILED",
  "CONNECTIONS_UNAVAILABLE",
])

const connectionCodesThatNeedSignIn = new Set(["CONNECTIONS_NEEDS_RECONNECT", "CONNECTIONS_NOT_CONNECTED"])

function connectionFailureCode(error: unknown, seen = new Set<unknown>()): string | undefined {
  if (!isRuntimeRecord(error) || seen.has(error)) return undefined
  seen.add(error)
  if (typeof error.code === "string" && connectionAvailabilityCodes.has(error.code)) return error.code
  return connectionFailureCode(error.cause, seen)
}

function mcpFailureKind(error: unknown, seen = new Set<unknown>()): McpFailureKind | undefined {
  if (!isRuntimeRecord(error) || seen.has(error)) return undefined
  seen.add(error)
  if (error.name === "AbortError") return undefined
  if (error.name === "UnauthorizedError") return "credential"
  if (error.name === "MCPClientError" && typeof error.code === "number") return undefined
  if (typeof error.code === "string" && connectionAvailabilityCodes.has(error.code)) {
    return connectionCodesThatNeedSignIn.has(error.code) ? "credential" : "availability"
  }
  const status = mcpFailureStatus(error)
  if (status === 401) return "credential"
  if (status === 403) return "permission"
  if (status !== undefined) return "availability"
  if (error.name === "MCPClientError" && typeof error.message === "string") {
    if (/\baborted\b/.test(error.message)) return undefined
    if (/^(?:MCP client initialization|Request) timed out after \d+(?:\.\d+)?ms$/.test(error.message)) return "availability"
  }
  if (error.name === "TimeoutError") return "availability"
  if (typeof error.code === "string" && ["ECONNREFUSED", "ECONNRESET", "EPIPE", "ConnectionRefused", "ConnectionClosed", "FailedToOpenSocket", "ETIMEDOUT", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_SOCKET"].includes(error.code)) return "availability"
  if (error.cause !== undefined) return mcpFailureKind(error.cause, seen)
  return error.name === "TypeError" && error.message === "fetch failed" ? "availability" : undefined
}

const mcpFailureMessages = {
  availability: "The MCP server could not be reached or did not respond successfully.",
  credential: "The MCP server needs to be reconnected.",
  permission: "Check the MCP server permissions or scopes.",
} satisfies Record<McpFailureKind, string>

interface McpLeftOutServer {
  connection: boolean
  warning: McpAvailabilityWarning
}

function mcpLeftOutServer(server: string, phase: McpAvailabilityWarning["phase"], kind: McpFailureKind, error: unknown, connection: boolean): McpLeftOutServer {
  const statusCode = mcpFailureStatus(error)
  const code = connectionFailureCode(error)
  return {
    connection: connection || code !== undefined,
    warning: {
      server,
      phase,
      kind,
      ...(statusCode ? { statusCode } : {}),
      ...(code ? { code } : {}),
      message: mcpFailureMessages[kind],
    },
  }
}

function mcpLeftOutStatus({ kind, statusCode, code }: McpAvailabilityWarning): string {
  const label = kind === "credential" ? "Needs reconnecting" : kind === "permission" ? "Access denied" : "Unavailable"
  const reasons = [statusCode ? `HTTP ${statusCode}` : undefined, code].filter(Boolean)
  return `${label}${reasons.length ? ` (${reasons.join(", ")})` : ""}`
}

function recordMcpLeftOutServer(context: AgentCapabilityRuntimeContext, { warning }: McpLeftOutServer): void {
  console.warn(JSON.stringify({ event: "mcp.server.left_out", ...warning }))
  const input = context.input.get()
  const currentContext = isRuntimeRecord(input.context) && !Array.isArray(input.context)
    ? input.context
    : {}
  const currentWarnings = Array.isArray(currentContext["vitehub.mcp.warnings"])
    ? currentContext["vitehub.mcp.warnings"]
    : []
  context.input.set({
    ...input,
    context: {
      ...currentContext,
      "vitehub.mcp.warnings": [...currentWarnings, warning],
    },
  })
}

function defaultMcpUnavailableNotices(leftOut: McpLeftOutServer[], consoleUrl: string | undefined): string[] {
  if (consoleUrl) return [`> ⚠️ Some tools were unavailable, so I answered without them. Details: ${consoleUrl}`]
  const credential = leftOut.filter(server => server.warning.kind === "credential")
  const permission = leftOut.filter(server => server.warning.kind === "permission")
  const availability = leftOut.filter(server => server.warning.kind === "availability")
  const notices: string[] = []
  if (credential.length) {
    const names = credential.map(server => server.warning.server).join(", ")
    const where = credential.every(server => server.connection) ? " in the Console" : ""
    notices.push(credential.length === 1
      ? `> ⚠️ ${names} needs to be reconnected${where}, so I answered without its tools.`
      : `> ⚠️ ${names} need to be reconnected${where}, so I answered without their tools.`)
  }
  if (permission.length) {
    const names = permission.map(server => server.warning.server).join(", ")
    const whose = permission.length === 1 ? "its" : "their"
    notices.push(`> ⚠️ Access to ${names} was denied. Check ${whose} permissions or scopes. I answered without ${whose} tools.`)
  }
  if (availability.length) {
    notices.push(`> ⚠️ ${availability.map(server => server.warning.server).join(", ")} tools were temporarily unavailable. I answered with the remaining context.`)
  }
  return notices
}

async function mcpNoticeConsoleUrl(context: AgentCapabilityRuntimeContext): Promise<string | undefined> {
  const invocation = context.context.get(agentInspectedInvocationContextKey)
  if (!isRuntimeRecord(invocation) || typeof invocation.agentName !== "string" || typeof invocation.runId !== "string") return
  const { runInvocationReference } = await import("../invocations.ts")
  return (await runInvocationReference(invocation.agentName, { runId: invocation.runId }))?.consoleUrl
}

async function readMcpRequestBody(request: Request): Promise<string> {
  if (!request.signal) return request.text()
  if (request.signal.aborted) throw request.signal.reason ?? new DOMException("The operation was aborted.", "AbortError")
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(request.signal.reason ?? new DOMException("The operation was aborted.", "AbortError"))
    request.signal.addEventListener("abort", onAbort, { once: true })
    void request.text().then(
      body => {
        request.signal.removeEventListener("abort", onAbort)
        resolve(body)
      },
      error => {
        request.signal.removeEventListener("abort", onAbort)
        reject(error)
      },
    )
  })
}

function withoutServerOptions(config: McpClientConfig | McpConnectionServerConfig): Omit<McpClientConfig, "connection" | "tools" | "transport"> {
  const rest: Record<string, unknown> = { ...config }
  delete rest.channels
  delete rest.connection
  delete rest.optional
  delete rest.skills
  delete rest.tools
  delete rest.transport
  // SAFETY: Only the ViteHub server options and the transport were removed from an MCP client config.
  return rest as Omit<McpClientConfig, "connection" | "tools" | "transport">
}

/** Drop the ViteHub server options (`connection`, `optional`, `skills`, `tools`) before the MCP client reads a config. */
export function mcpClientConfig(config: McpClientConfig): McpClientConfig {
  return { ...withoutServerOptions(config), transport: config.transport }
}

/**
 * Check the transport of a server config that names a Connection, before the Connection is used.
 * Returns the transport options. A missing transport means the provider's `mcp` endpoint over HTTP.
 */
export function connectionMcpTransport(server: string, config: McpClientConfig | McpConnectionServerConfig): Record<string, unknown> {
  const transport: unknown = config.transport
  if (transport === undefined) return { type: "http" }
  const type = isRuntimeRecord(transport) ? transport.type ?? "http" : undefined
  if (!isRuntimeRecord(transport) || (type !== "http" && type !== "sse") || transport.authProvider !== undefined
    || typeof transport.start === "function" || (transport.url !== undefined && typeof transport.url !== "string")) {
    throw agentDiagnostics.AGENT_R0082({ message: `[vitehub] MCP server "${server}" uses a connection, so it requires an http or sse transport config without authProvider.` })
  }
  return { ...transport, type }
}

/**
 * Connect a server config that names a Connection. Without `transport.url`, the server is the
 * Connection's `mcp` endpoint over HTTP. Each request goes through the Connection's `fetch`, which
 * adds the credential, checks access, and records activity.
 */
export async function connectionMcpServerConfig(server: string, config: McpClientConfig | McpConnectionServerConfig, connection: McpServerConnection): Promise<McpClientConfig> {
  const configured = connectionMcpTransport(server, config)
  const url = typeof configured.url === "string" ? configured.url : await connection.endpoint()
  if (typeof url !== "string") {
    throw agentDiagnostics.AGENT_R0082({ message: `[vitehub] MCP server "${server}" uses Connection "${connection.name}", which declares no mcp endpoint. Set the provider's mcp or transport.url.` })
  }
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const target = new Request(input, init)
    const body = target.method === "GET" || target.method === "HEAD" ? undefined : await readMcpRequestBody(target)
    return connection.fetch(target.url, {
      body,
      headers: target.headers,
      method: target.method,
      redirect: target.redirect,
      signal: target.signal,
    })
  }
  // SAFETY: connectionMcpTransport() establishes an http or sse transport config without authProvider, and the URL is a string.
  const transport = { ...configured, fetch, url } as McpHttpTransportConfig
  return { ...withoutServerOptions(config), transport }
}

function allowedMcpTools(tools: Record<string, unknown>, allowed: readonly string[] | undefined): Record<string, unknown> {
  if (!allowed) return tools
  return Object.fromEntries(Object.entries(tools || {}).filter(([name]) => allowed.includes(name)))
}

/** Send `initialize` first unless a config opts in to protocol discovery. */
export function withMcpInitializationCompatibility(connection: McpClient | McpClientConfig): McpClient | McpClientConfig {
  if (isMcpClient(connection) || !isMcpClientConfig(connection)) return connection
  return {
    ...connection,
    protocolVersionDiscovery: connection.protocolVersionDiscovery ?? false,
  }
}

export async function resolveMcpToolServer(
  resolved: ResolvedMcpToolServer,
  invalidServerMessage: string,
  createMcpClient?: (config: McpClientConfig) => Promise<McpClient>,
): Promise<{ client: McpClient, metadata: unknown, owned: boolean }> {
  if (isMcpClient(resolved.connection)) {
    return {
      client: resolved.connection,
      metadata: {
        client: true,
        serverInfo: sanitizeMcpMetadata(resolved.connection.serverInfo),
      },
      owned: resolved.owned !== false,
    }
  }
  if (isMcpClientConfig(resolved.connection)) {
    if (!createMcpClient) throw agentDiagnostics.AGENT_R0562({ message: invalidServerMessage })
    return {
      client: await createMcpClient(resolved.connection),
      metadata: sanitizeMcpMetadata(resolved.connection),
      owned: true,
    }
  }
  throw agentDiagnostics.AGENT_R0562({ message: invalidServerMessage })
}

async function discoverWithDeadline<T>(signal: AbortSignal | undefined, cancel: () => void, discover: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const timeout = AbortSignal.timeout(30_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  let abort!: () => void
  const stopped = new Promise<never>((_, reject) => { abort = () => reject(deadline.reason) })
  deadline.addEventListener("abort", abort, { once: true })
  try {
    deadline.throwIfAborted()
    return await Promise.race([discover(deadline), stopped])
  }
  catch (error) {
    cancel()
    throw error
  }
  finally {
    deadline.removeEventListener("abort", abort)
  }
}

export function defineMcpToolCapability<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
>(options: McpToolCapabilityOptions<TRuntimeConfig, Name>): AgentCapabilityDefinition<TRuntimeConfig, Name> {
  const clientsByContext = new WeakMap<AgentCapabilityRuntimeContext<TRuntimeConfig, Name>, Array<McpClient | undefined>>()
  const skillsByInvocation = new WeakMap<object, Array<{ server: string, skills: McpSkill[] }>>()
  const capability = defineCapability({
    id: options.id,
    ...(options.inspection ? { inspection: options.inspection } : {}),
    metadata: options.metadata,
    ...(options.requires ? { requires: options.requires } : {}),
    async resolve(context) {
      const configured = typeof options.servers === "function" ? options.servers(context) : options.servers
      const tools: AgentToolSet = {}
      const clients: Array<McpClient | undefined> = []
      const leftOut: McpLeftOutServer[] = []
      const leaveOut = (index: number, phase: McpAvailabilityWarning["phase"], kind: McpFailureKind, error: unknown, connectionName: string | undefined) => {
        const server = mcpLeftOutServer(configured[index]!.name, phase, kind, error, connectionName !== undefined)
        servers[index]!.status = mcpLeftOutStatus(server.warning)
        servers[index]!.kind = kind
        if (connectionName) servers[index]!.connectionName = connectionName
        leftOut.push(server)
        recordMcpLeftOutServer(context, server)
      }
      const servers: Array<Record<string, AgentInspectionValue>> = configured.map(server => ({ name: server.name, status: "Not resolved" }))
      const publishInspection = async () => {
        if (options.inspection) await context.inspection.set({ servers, empty: servers.length ? "" : "No MCP servers configured." })
      }
      clientsByContext.set(context, clients)
      await publishInspection()
      const definitions = await Promise.allSettled(configured.map(async server => await server.resolve(context)))
      for (const [index, definition] of definitions.entries()) {
        servers[index]!.status = definition.status === "rejected" ? "Resolution failed" : definition.value ? "Not discovered" : "Skipped"
        if (definition.status !== "fulfilled" || !definition.value) continue
        if (isMcpClient(definition.value.connection) && definition.value.owned !== false) {
          clients[index] = definition.value.connection
        }
      }
      let hardFailure: PromiseRejectedResult | undefined
      for (const [index, definition] of definitions.entries()) {
        if (definition.status !== "rejected") continue
        const kind = options.degradeUnavailable ? mcpFailureKind(definition.reason) : undefined
        if (kind) leaveOut(index, "resolve", kind, definition.reason, undefined)
        else if (options.onServerFailure) options.onServerFailure(context, configured[index]!.name, definition.reason)
        else {
          hardFailure ??= definition
        }
      }
      await publishInspection()
      if (hardFailure) throw hardFailure.reason
      const needsMcpRuntime = definitions.some(result => result.status === "fulfilled"
        && result.value
        && !isMcpClient(result.value.connection)
        && isMcpClientConfig(result.value.connection))
      const mcpRuntime = needsMcpRuntime ? await import("@ai-sdk/mcp") : undefined
      const results = await Promise.allSettled(configured.map(async (server, index) => {
        const definition = definitions[index]
        if (definition?.status !== "fulfilled") return
        const serverDefinition = definition.value
        if (serverDefinition === false || serverDefinition === null || serverDefinition === undefined) return
        const discover = async (deadline?: AbortSignal) => {
          const { client, metadata, owned } = await resolveMcpToolServer(
            serverDefinition,
            options.invalidServerMessage,
            mcpRuntime ? config => mcpRuntime.createMCPClient(config) : undefined,
          )
          if (deadline?.aborted) {
            if (owned) await client.close()
            deadline.throwIfAborted()
          }
          if (owned) clients[index] = client
          const readSkills = serverDefinition.skills === false || !context.workspace
            ? undefined
            : readMcpSkills(client, context.abortSignal).catch((error: unknown) => ({ error }))
          const [discoveredTools, skills] = await Promise.all([client.tools(), readSkills])
          const serverTools = allowedMcpTools(discoveredTools, serverDefinition.tools)
          if (serverDefinition.integrity) {
            await assertMcpToolIntegrity(server.name, serverTools, serverDefinition.integrity, options.integrityLabel)
          }
          servers[index]!.connection = safeAgentTelemetryMetadata(metadata) ?? {}
          servers[index]!.skills = mcpSkillsInspectionValue(skills ?? (serverDefinition.skills === false ? "off" : "no-workspace"))
          return { binding: serverDefinition.connectionBinding, metadata, server, serverTools, skills: Array.isArray(skills) ? skills : [] }
        }
        const cancel = serverDefinition.cancelDiscovery
        if (!cancel) return await discover()
        return await discoverWithDeadline(context.abortSignal, () => {
          cancel()
          const client = clients[index]
          clients[index] = undefined
          if (client) void Promise.resolve().then(() => client.close()).catch(() => undefined)
        }, discover)
      }))
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected") {
          const kind = options.degradeUnavailable ? mcpFailureKind(result.reason) : undefined
          if (kind) {
            const definition = definitions[index]
            leaveOut(index, "discovery", kind, result.reason, definition?.status === "fulfilled" && definition.value ? definition.value.connectionBinding?.name : undefined)
          }
          else {
            servers[index]!.status = "Discovery failed"
            if (options.onServerFailure) options.onServerFailure(context, configured[index]!.name, result.reason)
            else hardFailure ??= result
          }
        }
        else if (result.value) servers[index]!.status = "Resolved"
      }
      await publishInspection()
      if (hardFailure) throw hardFailure.reason
      const configuredServerNames = new Set(configured.map(server => server.name))
      for (const [serverName, overrides] of Object.entries(options.toolOverrides ?? {})) {
        if (!configuredServerNames.has(serverName)) {
          throw agentDiagnostics.AGENT_R0981({ message: `mcp({ toolOverrides }) references unknown server "${serverName}".` })
        }
        for (const [toolName, override] of Object.entries(overrides)) {
          if (override.replay !== undefined && override.replay !== "safe" && override.replay !== "never") {
            throw agentDiagnostics.AGENT_R0983({ message: `mcp({ toolOverrides }) replay of tool "${toolName}" on MCP server "${serverName}" must be "safe" or "never".` })
          }
          if (override.inputSchema && hasAgentToolStandardSchema(override.inputSchema)) {
            throw agentDiagnostics.AGENT_R0983({ message: "mcp({ toolOverrides }) input schemas require plain JSON Schema without transforms." })
          }
          if (override.inputSchema !== undefined && (!isRuntimeRecord(override.inputSchema) || override.inputSchema.type !== "object")) {
            throw agentDiagnostics.AGENT_R0983({ message: "mcp({ toolOverrides }) input schemas require an object JSON Schema." })
          }
        }
      }
      for (const result of results) {
        if (result.status !== "fulfilled" || !result.value) continue
        const { server, serverTools } = result.value
        const serverOverrides = options.toolOverrides?.[server.name]
        for (const toolName of Object.keys(serverOverrides ?? {})) {
          if (!Object.hasOwn(serverTools || {}, toolName)) {
            throw agentDiagnostics.AGENT_R0982({ message: `mcp({ toolOverrides }) references unknown tool "${toolName}" on discovered MCP server "${server.name}".` })
          }
        }
      }
      if (options.unavailableNotice && leftOut.length) {
        const notices = options.unavailableNotice === true
          ? defaultMcpUnavailableNotices(leftOut, await mcpNoticeConsoleUrl(context))
          : [options.unavailableNotice(leftOut.map(server => server.warning.server), leftOut.map(server => server.warning))].filter(notice => notice.trim())
        if (notices.length) {
          const input = context.input.get()
          const inputContext = input.context && typeof input.context === "object" && !Array.isArray(input.context)
            // SAFETY: The object guard above establishes a record-shaped input context.
            ? input.context as Record<string, unknown>
            : {}
          const currentNotices = Array.isArray(inputContext["vitehub.chat.final-reply.notices"])
            ? inputContext["vitehub.chat.final-reply.notices"]
            : []
          context.input.set({
            ...input,
            context: { ...inputContext, "vitehub.chat.final-reply.notices": [...currentNotices, ...notices] },
          })
        }
      }
      for (const result of results) {
        if (result.status !== "fulfilled" || !result.value) continue
        const { binding, metadata, server, serverTools } = result.value
        const serverOverrides = options.toolOverrides?.[server.name]
        for (const [toolName, tool] of Object.entries(serverTools || {})) {
          // SAFETY: McpClient.tools() establishes that each discovered entry is an Agent tool definition.
          const definition = tool as AgentToolDefinition & { metadata?: Record<string, unknown> }
          const name = options.toolName(server.name, toolName)
          if (tools[name]) {
            const error = agentDiagnostics.AGENT_R0563({ message: `[vitehub] Duplicate MCP tool name "${name}" after normalization.` })
            if (!options.onServerFailure) throw error
            options.onServerFailure(context, server.name, error)
            continue
          }
          const override = serverOverrides && Object.hasOwn(serverOverrides, toolName)
            ? serverOverrides[toolName]
            : undefined
          tools[name] = {
            ...(mcpToolReplaysSafely(definition.metadata?.annotations) ? { replay: "safe" as const } : {}),
            ...definition,
            ...(override ? mcpToolOverride(override) : {}),
            metadata: {
              ...definition.metadata,
              ...(binding ? { connection: { name: binding.name, operation: "fetch" } } : {}),
              mcp: metadata,
              mcpServer: server.name,
              originalName: toolName,
            },
            name,

          }
        }
      }
      skillsByInvocation.set(context.context, results.flatMap(result => result.status === "fulfilled" && result.value?.skills.length
        ? [{ server: result.value.server.name, skills: result.value.skills }]
        : []))
      context.tools.add(tools)
    },
    async workspace(context) {
      const servers = skillsByInvocation.get(context.context)
      if (!servers?.length) return
      return await mcpSkillsWorkspaceContribution(servers, context.workspaceDefinition, context.workspaceMaterializationPaths, context.context.get(colocatedAgentSkillsContextKey))
    },
    async close(context) {
      const clients = clientsByContext.get(context) || []
      clientsByContext.delete(context)
      const errors: unknown[] = []
      const closes = await Promise.allSettled(clients.splice(0).reverse().map(async client => {
        await client?.close()
      }))
      for (const result of closes) if (result.status === "rejected") errors.push(result.reason)
      if (errors.length === 1) throw errors[0]
      if (errors.length > 1) throw new AggregateError(errors, "[vitehub] Multiple MCP clients failed to close.")
    },
  })
  return Object.assign(capability, { [workspaceMaterializationPathsSymbol]: [mcpSkillsRoot] })
}

function mcpToolReplaysSafely(annotations: unknown): boolean {
  return isRuntimeRecord(annotations) && (annotations.readOnlyHint === true || annotations.idempotentHint === true)
}

function mcpToolOverride(override: McpToolOverride): Pick<AgentToolDefinition, "description" | "inputSchema" | "replay" | "title"> {
  return {
    ...(override.description === undefined ? {} : { description: override.description }),
    ...(override.inputSchema === undefined ? {} : { inputSchema: override.inputSchema }),
    ...(override.replay === undefined ? {} : { replay: override.replay }),
    ...(override.title === undefined ? {} : { title: override.title }),
  }
}
