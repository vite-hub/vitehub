import type {
  AgentCapabilityRuntimeContext,
  AgentRuntimeConfig,
  MaybePromise,
} from "../types.ts"
import type { JSONSchema7 } from "json-schema"
import type { WorkspaceName } from "@vite-hub/workspace"
import type { MCPClientConfig as AiSdkMcpClientConfig } from "@ai-sdk/mcp"

export interface McpClient {
  close: () => MaybePromise<void>
  /** Instructions that the server returns when the client connects. */
  instructions?: string
  serverInfo?: unknown
  tools: () => MaybePromise<Record<string, unknown>>
}

export interface McpClientConfig extends AiSdkMcpClientConfig {
  /**
   * Name of a Connection in `server/connections/`. The Connection sends the `Authorization` header,
   * checks access for each request, and records activity. It replaces `transport.fetch`.
   * Requires an `http` or `sse` transport config without `authProvider`.
   */
  connection?: string
  initializationOptions?: {
    signal?: AbortSignal
    timeout?: number
  }
  protocolVersionDiscovery?: boolean
  /**
   * Connect the server only for Invocations that one of these Channels starts, by its key in the
   * Agent's `channels`. Other Invocations, including Invocations without a Channel, leave the server
   * out without an unavailable notice. Default: every Invocation.
   */
  channels?: readonly string[]
  /** Expose only these tools, by their name on the server. Default: every tool. */
  tools?: readonly string[]
  /**
   * Install the Agent Skills that the server serves as `skill://<name>/<path>` resources into the
   * Invocation's Workspace at `.agents/skills/<name>/`. The Agent's own Skill with the same name wins.
   * Default: `true`.
   */
  skills?: boolean
}

/**
 * An MCP server reached through a Connection. Without `transport.url`, the server is the `mcp`
 * endpoint that the Connection's provider declares, over HTTP. `transport` can still add `headers`.
 */
export interface McpConnectionServerConfig extends Omit<McpClientConfig, "connection" | "transport"> {
  /** Name of a Connection in `server/connections/`. */
  connection: string
  /**
   * Leave the server out, without an unavailable notice, while its Connection was never connected or
   * was revoked. A Connection that needs reconnecting is still left out, with a reconnect notice.
   */
  optional?: boolean
  transport?: {
    type?: "http" | "sse"
    url?: string
    headers?: Record<string, string>
  }
}

export type McpServerConfig<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> =
  | McpClient
  | McpClientConfig
  | McpConnectionServerConfig
  | false
  | null
  | undefined
  | ((context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<McpClient | McpClientConfig | McpConnectionServerConfig | false | null | undefined>)

export type McpToolFingerprints = Record<string, string>

/** Object JSON Schema accepted for an MCP input override. Standard Schema transforms are not supported. */
export type McpToolInputSchema = JSONSchema7 & { type: "object", "~standard"?: never }

/**
 * Application-owned corrections to a remote MCP tool contract.
 *
 * MCP servers are authoritative for execution, but an application may need to
 * pin a description or schema when a server publishes an incomplete contract.
 * Overrides are applied after discovery and before the tool reaches a Driver.
 */
export interface McpToolOverride {
  description?: string
  /** JSON Schema describes the arguments sent to the remote server unchanged. */
  inputSchema?: McpToolInputSchema
  /**
   * What a Workflow retry does with an interrupted call of this tool. See `replay` of a tool definition.
   * This value wins over the `readOnlyHint` and `idempotentHint` annotations of the server.
   */
  replay?: "safe" | "never"
  title?: string
}

/** Tool overrides keyed by configured server name and original MCP tool name. */
export type McpToolOverrides = Record<string, Record<string, McpToolOverride>>

export interface McpCapabilityOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> {
  integrity?: Record<string, McpToolFingerprints>
  /**
   * Application-owned descriptions, schemas, and replay policies for discovered tools. Use this
   * when an MCP server's advertised contract is incomplete, unstable, or wrong. The
   * override does not change the arguments sent to the remote server.
   */
  toolOverrides?: McpToolOverrides
  /**
   * MCP servers by name. In an Agent that `extends` another, `servers`, `integrity`, and
   * `toolOverrides` merge by server name into the parent's `mcp()` Capability, and the child's entry
   * wins. Set a server to `false` to remove an inherited server. Options that the child leaves unset,
   * such as `unavailableNotice`, are inherited.
   */
  servers: Record<string, McpServerConfig<TRuntimeConfig, Name>>
  /** Set to `false` to replace the parent's `mcp()` Capability instead of extending it. Default: `true`. */
  inherit?: boolean
  /**
   * Append a notice to the final chat reply when a server is left out.
   * `true` uses the default text, with one line per failure kind.
   * A function receives the left-out server names and their warnings.
   */
  unavailableNotice?: boolean | ((servers: string[], warnings: McpAvailabilityWarning[]) => string)
}

/**
 * Why a server was left out. `credential`: the server or its Connection rejected the credential
 * (HTTP 401, an SDK `UnauthorizedError`, `CONNECTIONS_NEEDS_RECONNECT`, or
 * `CONNECTIONS_NOT_CONNECTED`), so a person must reconnect it. `permission`: HTTP 403, so a person
 * should check permissions or scopes. `availability`: any other HTTP error,
 * a network failure, a timeout, or a Connection provider failure, which can pass on its own.
 */
export type McpFailureKind = "availability" | "credential" | "permission"

/** One MCP server that was left out of an Invocation. Read the list with `getMcpWarnings(input)`. */
export interface McpAvailabilityWarning {
  phase: "discovery" | "resolve"
  server: string
  kind: McpFailureKind
  statusCode?: number
  /** The Connection error code, such as `CONNECTIONS_NEEDS_RECONNECT`, when the server's Connection failed. */
  code?: string
  /** A ViteHub-authored summary of the failure, without upstream error text. */
  message?: string
}
