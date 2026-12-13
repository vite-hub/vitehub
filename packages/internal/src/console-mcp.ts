/**
 * The Console server and browser share these MCP responses and the OAuth callback path.
 * Responses describe grants without exposing tokens or the full session ID.
 */
export const consoleMcpCallbackPath = "/mcp-client/callback"

/**
 * How a connection proves who it is:
 * - `oauth`: the MCP authorization flow (RFC 9728 discovery, client registration, PKCE).
 * - `bearer`: a token that the person pasted, such as a personal API key.
 * - `none`: the server does not ask for credentials.
 * - `console`: the Console session of each request. Only the built-in ViteHub MCP server receives it.
 */
export type ConsoleMcpAuth = "bearer" | "console" | "none" | "oauth"

/**
 * - `connected`: the last request worked.
 * - `authorizing`: OAuth sign-in started and the browser has not come back yet.
 * - `signed-out`: the server rejects the grant. Sign in again.
 * - `failed`: the server could not be reached, or it failed the MCP handshake.
 */
export type ConsoleMcpStatus = "authorizing" | "connected" | "failed" | "signed-out"

/** Who the server knows the connection as, from the OpenID Connect ID token or the access token. */
export interface ConsoleMcpIdentity {
  email?: string
  name?: string
  picture?: string
  subject?: string
}

export interface ConsoleMcpServerInfo {
  capabilities: { completions: boolean, logging: boolean, prompts: boolean, resources: boolean, tools: boolean }
  description?: string
  icon?: string
  instructions?: string
  name: string
  protocolVersion?: string
  title?: string
  version?: string
  websiteUrl?: string
}

/** The grant of a connection, without the token. */
export interface ConsoleMcpGrant {
  /** When the access token expires, as an ISO date. */
  expiresAt?: string
  /** The last four characters of a pasted token, so two tokens can be told apart. */
  hint?: string
  /** The OAuth authorization server. */
  issuer?: string
  refreshable: boolean
  scopes: string[]
}

export interface ConsoleMcpConnection {
  auth: ConsoleMcpAuth
  createdAt: string
  /** Why the last request failed. */
  error?: string
  grant?: ConsoleMcpGrant
  id: string
  identity?: ConsoleMcpIdentity
  label: string
  /** The server is on the origin of the project's app, such as the app's own `/mcp`. */
  sameOrigin: boolean
  server?: ConsoleMcpServerInfo
  /** The end of the MCP session id. Stateless servers have no session. */
  session?: string
  status: ConsoleMcpStatus
  /** The MCP endpoint. */
  url: string
  usedAt?: string
}

/** An MCP server on the app's origin that the app announces in its RFC 9728 metadata. */
export interface ConsoleMcpCandidate {
  /** `console`: ViteHub MCP, which the Console connects to with the session of the person. */
  auth?: "console"
  /** The OAuth authorization server that the metadata names. */
  authorizationServer?: string
  label: string
  url: string
}

export interface ConsoleMcpOverview {
  connections: ConsoleMcpConnection[]
  servers: ConsoleMcpCandidate[]
  /**
   * The Console uses the app's own sign-in. Signing in as someone else at an authorization server on this origin would
   * also sign the Console in as them.
   */
  sharedSession: boolean
}

export interface ConsoleMcpConnectResult {
  /** Open this URL to sign in. Absent when the connection did not need OAuth. */
  authorizationUrl?: string
  connection: ConsoleMcpConnection
}

/** A finished OAuth sign-in: the connection, and the team of its project, so the page can open that project. */
export interface ConsoleMcpCompletion {
  connection: ConsoleMcpConnection
  teamId: string
}

/** All items of a list that an MCP server returns, from all its pages. The items are as the server sent them. */
export interface ConsoleMcpPage {
  items: Record<string, unknown>[]
}

export type ConsoleMcpListKind = "prompts" | "resource-templates" | "resources" | "tools"

/** The answer of one request: the result, or the JSON-RPC error that the server returned instead. */
export interface ConsoleMcpOutcome {
  durationMs: number
  error?: { code: number, data?: unknown, message: string }
  result?: Record<string, unknown>
}

type ConsoleMcpAnswer = ConsoleMcpOutcome & { connection: ConsoleMcpConnection }

/** What each operation of the MCP section returns. `@vite-hub/console` answers them. */
export interface ConsoleMcpResults {
  "mcp-client.call": ConsoleMcpAnswer
  "mcp-client.complete": ConsoleMcpCompletion
  "mcp-client.connect": ConsoleMcpConnectResult
  "mcp-client.disconnect": { revoked: boolean, sessionEnded: boolean }
  "mcp-client.items": ConsoleMcpPage & { connection: ConsoleMcpConnection }
  "mcp-client.list": ConsoleMcpOverview
  "mcp-client.prompt": ConsoleMcpAnswer
  "mcp-client.read": ConsoleMcpAnswer
  "mcp-client.reconnect": ConsoleMcpConnectResult
}
