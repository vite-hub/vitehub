import { mcpDiscoveryFetch } from "@vite-hub/internal/mcp-discovery"
import { auth, discoverOAuthServerInfo, extractWWWAuthenticateParams, UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { McpError, ResultSchema } from "@modelcontextprotocol/sdk/types.js"

import { consoleErrorDiagnostics } from "./error-diagnostics.ts"
import { allowPrivateVariable, isPrivateHost } from "./project-url.ts"

import type { OAuthClientProvider, OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js"
import type { OAuthClientMetadata } from "@modelcontextprotocol/sdk/shared/auth.js"
import type { ConsoleMcpRecords, PendingAuthorization, StoredConnection } from "./mcp-client-records.ts"
import type { ConsoleMcpCandidate, ConsoleMcpConnection, ConsoleMcpConnectResult, ConsoleMcpIdentity, ConsoleMcpListKind, ConsoleMcpOutcome, ConsoleMcpOverview, ConsoleMcpPage, ConsoleMcpServerInfo } from "@vite-hub/internal/console-mcp"

const consoleMcpErrorCodes = ["CONSOLE_CONFLICT", "CONSOLE_MCP_AUTHORIZATION_FAILED", "CONSOLE_MCP_LIST_TOO_LONG", "CONSOLE_MCP_SIGN_IN_NOT_SAVED", "CONSOLE_MCP_SIGNED_OUT", "CONSOLE_MCP_UNREACHABLE", "CONSOLE_NOT_FOUND", "CONSOLE_REQUEST_INVALID"] as const

type ConsoleMcpErrorCode = typeof consoleMcpErrorCodes[number]
type ConsoleMcpChallenge = ReturnType<typeof extractWWWAuthenticateParams>

/** A failure of an MCP client operation. Its `data.status` is the HTTP status, and its code is the one that the Console page reads. */
export type ConsoleMcpError = ReturnType<typeof consoleErrorDiagnostics[ConsoleMcpErrorCode]> & { challenge?: ConsoleMcpChallenge }

/** Build the diagnostic of a failed MCP client operation. */
export function consoleMcpError(status: number, code: Exclude<ConsoleMcpErrorCode, "CONSOLE_MCP_LIST_TOO_LONG">, message: string): ConsoleMcpError {
  return consoleErrorDiagnostics[code]({ message, status })
}

/** Whether `error` is the failure of an MCP client operation. */
export function isConsoleMcpError(error: unknown): error is ConsoleMcpError {
  return consoleErrorDiagnostics.is(error) && consoleMcpErrorCodes.some(code => code === error.code)
}

/** An app whose MCP server the overview can suggest: a project of the active team of the person. */
export interface ConsoleMcpApp {
  label: string | null
  url: string
}

/** Who calls, and where the records live. The Console route builds it for each request. */
export interface ConsoleMcpScope {
  userId: string
  /** The apps of the person's active team. The overview probes each one for an MCP server. */
  apps: () => Promise<readonly ConsoleMcpApp[]>
  /** Where authorization servers send the browser back, `<Console origin>/mcp-client/callback`. */
  redirectUrl: string
  /** Allow private and loopback hosts, and plain HTTP to them, as `VITEHUB_CONSOLE_ALLOW_PRIVATE=true` does. */
  allowPrivate: boolean
  /** The fetch that reaches MCP and OAuth servers. On Node, the Console route gives one that refuses private addresses at connect time. */
  fetch: typeof fetch
  records: ConsoleMcpRecords
}

interface UrlPolicy {
  allowPrivate: boolean
  fetch: typeof fetch
}

interface ConnectionRuntime {
  clientOperation?: Promise<void>
  closing?: boolean
  connection?: StoredConnection
  operation?: Promise<void>
}

interface AppResource {
  authorizationServer?: string
  name?: string
  url: string
}

const discovered = new Map<string, { at: number, resource: AppResource | undefined }>()
const discovering = new Map<string, Promise<AppResource | undefined>>()
const connectionRuntimes = new Map<string, ConnectionRuntime>()
const completingAuthorizations = new Set<string>()

const pendingLifetimeMs = 10 * 60_000
const discoveryLifetimeMs = 60_000
const maximumDiscoveredOrigins = 256
const requestTimeoutMs = 30_000
const callTimeoutMs = 120_000
const maximumConnections = 20
const maximumApps = 20
const maximumPages = 20
const clientInfo = { name: "vitehub-console", title: "ViteHub Console", version: "1.0.0" }

function isObjectInstance(value: unknown): value is Record<string, unknown> {
  return value instanceof Object && !Array.isArray(value)
}

function consoleMcpServerUrl(value: string, policy: UrlPolicy): URL {
  let url: URL
  try {
    url = new URL(value.trim())
  }
  catch {
    throw consoleMcpError(400, "CONSOLE_REQUEST_INVALID", "Enter the full URL of an MCP endpoint, such as https://example.com/mcp.")
  }
  if (url.username || url.password || url.hash) throw consoleMcpError(400, "CONSOLE_REQUEST_INVALID", "The MCP URL cannot contain credentials or a fragment.")
  const local = isPrivateHost(url.hostname)
  if (local && !policy.allowPrivate) {
    throw consoleMcpError(400, "CONSOLE_REQUEST_INVALID", `${url.hostname} is a private address, and this Console reaches only public servers. Use a public HTTPS URL, such as a tunnel, or set ${allowPrivateVariable}=true on a Console that runs next to the server.`)
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw consoleMcpError(400, "CONSOLE_REQUEST_INVALID", "Use an HTTPS URL. Plain HTTP works only for private hosts on a Console that allows them.")
  }
  return url
}

const redirectStatuses = new Set([301, 302, 303, 307, 308])
const credentialHeaders = ["authorization", "cookie", "mcp-session-id", "proxy-authorization"]

function hasCredentials(request: Request): boolean {
  return (request.method !== "GET" && request.method !== "HEAD") || credentialHeaders.some(name => request.headers.has(name))
}

function withTimeout(timeoutMs: number, policy: UrlPolicy): typeof fetch {
  const send = policy.fetch
  return async (input, init) => {
    let request = new Request(input, init)
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)])
    for (let redirects = 0; ; redirects++) {
      signal.throwIfAborted()
      consoleMcpServerUrl(request.url, policy)
      const response = await send(request.clone(), { redirect: "manual", signal })
      const location = response.headers.get("location")
      if (!redirectStatuses.has(response.status) || location === null || request.redirect === "manual") return response
      await response.body?.cancel()
      if (request.redirect === "error") throw consoleMcpError(502, "CONSOLE_MCP_UNREACHABLE", "The server returned a redirect.")
      if (redirects >= 20) throw consoleMcpError(502, "CONSOLE_MCP_UNREACHABLE", "Too many redirects from the MCP or OAuth server.")
      const target = consoleMcpServerUrl(new URL(location, request.url).href, policy)
      if (target.origin !== new URL(request.url).origin && hasCredentials(request)) {
        throw consoleMcpError(502, "CONSOLE_MCP_UNREACHABLE", `The server redirected a request with credentials to another origin, ${target.origin}. Use the final URL.`)
      }
      const headers = new Headers(request.headers)
      if (((response.status === 301 || response.status === 302) && request.method === "POST") || (response.status === 303 && request.method !== "GET" && request.method !== "HEAD")) {
        for (const name of ["content-encoding", "content-language", "content-location", "content-type"]) headers.delete(name)
        request = new Request(target, { headers, method: "GET", redirect: request.redirect, signal })
      }
      else {
        request = new Request(new Request(target, request), { headers })
      }
    }
  }
}

function randomId(bytes = 16): string {
  const values = crypto.getRandomValues(new Uint8Array(bytes))
  return btoa(String.fromCharCode(...values)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function jwtClaims(token: string | undefined): Record<string, unknown> | undefined {
  const payload = token?.split(".")[1]
  if (!payload) return undefined
  try {
    const binary = atob(payload.replaceAll("-", "+").replaceAll("_", "/"))
    const claims: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, character => character.charCodeAt(0))))
    return isObjectInstance(claims) ? claims : undefined
  }
  catch {
    return undefined
  }
}

function identityFrom(claims: Record<string, unknown> | undefined): ConsoleMcpIdentity | undefined {
  if (!claims) return undefined
  const identity: ConsoleMcpIdentity = {}
  const subject = text(claims.sub)
  const name = text(claims.name) ?? text(claims.preferred_username)
  const email = text(claims.email)
  const picture = text(claims.picture)
  if (subject) identity.subject = subject
  if (name) identity.name = name
  if (email) identity.email = email
  if (picture?.startsWith("https://")) identity.picture = picture
  return Object.keys(identity).length ? identity : undefined
}

async function readIdentity(scope: ConsoleMcpScope, connection: StoredConnection): Promise<ConsoleMcpIdentity | undefined> {
  const tokens = connection.oauth?.tokens
  if (!tokens) return undefined
  const fromIdToken = identityFrom(jwtClaims(tokens.id_token))
  if (fromIdToken?.name || fromIdToken?.email) return fromIdToken
  const userinfo = text(connection.oauth?.discovery?.authorizationServerMetadata?.userinfo_endpoint)
  if (userinfo) {
    const response = await withTimeout(requestTimeoutMs, scope)(userinfo, { headers: { accept: "application/json", authorization: `Bearer ${tokens.access_token}` } }).catch(() => undefined)
    const claims: unknown = response?.ok ? await response.json().catch(() => undefined) : undefined
    const identity = identityFrom(isObjectInstance(claims) ? claims : undefined)
    if (identity) return { ...fromIdToken, ...identity }
  }
  return fromIdToken ?? identityFrom(jwtClaims(tokens.access_token))
}

function clientKey(connection: StoredConnection, oauth: NonNullable<StoredConnection["oauth"]>): string {
  return `${oauth.discovery?.authorizationServerUrl ?? new URL(connection.url).origin}\n${oauth.redirectUrl}\n${connection.url}`
}

function oauthProvider(scope: ConsoleMcpScope, connection: StoredConnection, options: { onAuthorize?: () => void, signInScopes?: string[] } = {}): OAuthClientProvider {
  const oauth = connection.oauth!
  const pending = (): PendingAuthorization => oauth.pending ??= { expiresAt: Date.now() + pendingLifetimeMs, state: randomId() }
  const metadata: OAuthClientMetadata = {
    client_name: "ViteHub Console",
    client_uri: "https://vitehub.dev/docs/console/mcp-client",
    grant_types: ["authorization_code", "refresh_token"],
    redirect_uris: [oauth.redirectUrl],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }
  return {
    get clientMetadata() {
      return metadata
    },
    get redirectUrl() {
      return oauth.redirectUrl
    },
    clientInformation: async () => {
      const client = oauth.client ??= await scope.records.client(clientKey(connection, oauth))
      if (options.signInScopes && client && "scope" in client && typeof client.scope === "string") {
        const registered = new Set(client.scope.split(" "))
        if (options.signInScopes.some(value => !registered.has(value))) return undefined
      }
      return client
    },
    codeVerifier: () => {
      const verifier = oauth.pending?.verifier
      if (!verifier) throw consoleMcpError(409, "CONSOLE_MCP_AUTHORIZATION_FAILED", "This sign-in has no PKCE verifier. Start it again.")
      return verifier
    },
    discoveryState: () => {
      options.onAuthorize?.()
      return oauth.discovery
    },
    invalidateCredentials: async (credentials) => {
      if (credentials === "all" || credentials === "client") {
        const registered = await scope.records.client(clientKey(connection, oauth))
        if (registered?.client_id === oauth.client?.client_id && registered?.client_secret === oauth.client?.client_secret) await scope.records.removeClient(clientKey(connection, oauth))
        delete oauth.client
      }
      if (credentials === "all" || credentials === "tokens") oauth.tokens = undefined
      if (credentials === "all" || credentials === "verifier") delete pending().verifier
      if (credentials === "all" || credentials === "discovery") oauth.discovery = undefined
    },
    redirectToAuthorization: (url) => {
      const validated = consoleMcpServerUrl(url.href, scope)
      const current = pending()
      if (current.prompt) validated.searchParams.set("prompt", [current.prompt, ...(validated.searchParams.get("prompt")?.split(" ") ?? [])].filter((value, index, all) => all.indexOf(value) === index).join(" "))
      current.url = validated.href
    },
    saveClientInformation: async (information) => {
      oauth.client = information
      await scope.records.saveClient(clientKey(connection, oauth), information)
    },
    saveCodeVerifier: (verifier) => {
      pending().verifier = verifier
    },
    saveDiscoveryState: (state) => {
      oauth.discovery = state
    },
    saveTokens: (tokens) => {
      oauth.tokens = tokens
      oauth.receivedAt = Date.now()
      oauth.revision = randomId(12)
    },
    state: () => pending().state,
    tokens: () => oauth.tokens,
  }
}

function serverInfo(client: Client, protocolVersion: string | undefined): ConsoleMcpServerInfo | undefined {
  const version = client.getServerVersion()
  if (!version) return undefined
  const capabilities = client.getServerCapabilities() ?? {}
  const details: Record<string, unknown> = version
  const icons = Array.isArray(details.icons) ? details.icons : []
  const icon = icons.map(entry => isObjectInstance(entry) ? text(entry.src) : undefined).find(source => source?.startsWith("https://") || source?.startsWith("http://") || source?.startsWith("data:image/"))
  const info: ConsoleMcpServerInfo = {
    capabilities: {
      completions: Boolean(capabilities.completions),
      logging: Boolean(capabilities.logging),
      prompts: Boolean(capabilities.prompts),
      resources: Boolean(capabilities.resources),
      tools: Boolean(capabilities.tools),
    },
    name: version.name,
  }
  const optional = { description: text(details.description), icon, instructions: text(client.getInstructions()), protocolVersion, title: text(version.title), version: text(version.version), websiteUrl: text(details.websiteUrl) }
  for (const [key, value] of Object.entries(optional)) if (value) Object.assign(info, { [key]: value })
  return info
}

function isSignedOut(error: unknown): error is ConsoleMcpError {
  return isConsoleMcpError(error) && error.code === "CONSOLE_MCP_SIGNED_OUT"
}

interface ClientOptions { timeoutMs?: number }

function runtimeOf(id: string): ConnectionRuntime {
  let runtime = connectionRuntimes.get(id)
  if (!runtime) connectionRuntimes.set(id, runtime = {})
  return runtime
}

function releaseRuntime(id: string, runtime: ConnectionRuntime): void {
  if (!runtime.closing && !runtime.operation && !runtime.clientOperation && connectionRuntimes.get(id) === runtime) connectionRuntimes.delete(id)
}

function assertOpen(runtime: ConnectionRuntime | undefined): void {
  if (runtime?.closing) throw consoleMcpError(404, "CONSOLE_NOT_FOUND", "This MCP connection was disconnected.")
}

function serialize<T>(id: string, slot: "clientOperation" | "operation", run: (runtime: ConnectionRuntime) => Promise<T>): Promise<T> {
  const runtime = runtimeOf(id)
  const operation = (runtime[slot] ?? Promise.resolve()).then(() => run(runtime))
  const settled = operation.then(() => {}, () => {})
  runtime[slot] = settled
  void settled.then(() => {
    if (runtime[slot] === settled) delete runtime[slot]
    releaseRuntime(id, runtime)
  })
  return operation
}

function withClientOperation<T>(connection: StoredConnection, run: () => Promise<T>): Promise<T> {
  return serialize(connection.id, "clientOperation", async (runtime) => {
    assertOpen(runtime)
    runtime.connection = connection
    const value = await run()
    assertOpen(runtime)
    return value
  })
}

function withClient<T>(scope: ConsoleMcpScope, connection: StoredConnection, run: (client: Client) => Promise<T>, options: ClientOptions = {}): Promise<T> {
  return withClientOperation(connection, () => runClient(scope, connection, run, options))
}

async function runClient<T>(scope: ConsoleMcpScope, connection: StoredConnection, run: (client: Client) => Promise<T>, options: ClientOptions = {}): Promise<T> {
  let authorizing = false
  let challenge: ConsoleMcpChallenge | undefined
  const fetchWithTimeout = withTimeout(options.timeoutMs ?? requestTimeoutMs, scope)
  const headers = connection.bearer ? { authorization: `Bearer ${connection.bearer}` } : {}
  const discovery = mcpDiscoveryFetch(fetchWithTimeout)
  const transport = new StreamableHTTPClientTransport(new URL(connection.url), {
    ...(connection.auth === "oauth" ? { authProvider: oauthProvider(scope, connection, { onAuthorize: () => { authorizing = true } }) } : {}),
    ...(Object.keys(headers).length ? { requestInit: { headers } } : {}),
    fetch: async (input, init) => {
      const response = await discovery.fetch(input, init)
      if (response.status === 401) challenge = extractWWWAuthenticateParams(response)
      return response
    },
  })
  const client = new Client(clientInfo, { capabilities: {}, jsonSchemaValidator: { getValidator: () => input => ({ data: input as never, errorMessage: undefined, valid: true }) } })
  try {
    await client.connect(transport, { timeout: requestTimeoutMs })
    connection.protocolVersion = discovery.protocolVersion ?? transport.protocolVersion
    connection.server = serverInfo(client, connection.protocolVersion) ?? connection.server
    const value = await run(client)
    connection.status = "connected"
    delete connection.error
    connection.usedAt = Date.now()
    return value
  }
  catch (error) {
    if (error instanceof UnauthorizedError || (error instanceof StreamableHTTPError && error.code === 401)) {
      if (connection.oauth?.pending) delete connection.oauth.pending
      connection.status = "signed-out"
      connection.error = { bearer: "The server rejected this token.", none: "The server asks for credentials.", oauth: "The server rejected the grant. Sign in again." }[connection.auth]
      throw Object.assign(consoleMcpError(409, "CONSOLE_MCP_SIGNED_OUT", connection.error), { challenge })
    }
    if (error instanceof McpError || isConsoleMcpError(error)) throw error
    connection.status = "failed"
    if (authorizing) {
      if (connection.oauth?.pending && !connection.oauth.pending.url) delete connection.oauth.pending
      connection.error = `OAuth sign-in could not start: ${failureMessage(error)}`
      throw consoleMcpError(502, "CONSOLE_MCP_AUTHORIZATION_FAILED", connection.error)
    }
    connection.error = failureMessage(error)
    throw consoleMcpError(502, "CONSOLE_MCP_UNREACHABLE", connection.error)
  }
  finally {
    await transport.terminateSession().catch(() => {})
    await transport.close().catch(() => {})
  }
}

function failureMessage(error: unknown): string {
  if (error instanceof StreamableHTTPError) return error.code === 404 ? "The URL does not serve MCP. Check the endpoint path, such as /mcp." : `The server answered HTTP ${error.code ?? "error"}.`
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "The server did not answer in time."
  const message = error instanceof Error ? error.message : String(error)
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(message)) return "The server cannot be reached."
  return message.slice(0, 300) || "The MCP handshake failed."
}

function describe(connection: StoredConnection): ConsoleMcpConnection {
  const tokens = connection.oauth?.tokens
  const described: ConsoleMcpConnection = {
    auth: connection.auth,
    createdAt: new Date(connection.createdAt).toISOString(),
    id: connection.id,
    label: connection.label,
    status: connection.status,
    url: connection.url,
  }
  if (connection.error) described.error = connection.error
  if (connection.identity) described.identity = connection.identity
  if (connection.server) described.server = connection.server
  if (connection.usedAt) described.usedAt = new Date(connection.usedAt).toISOString()
  if (connection.bearer) described.grant = { hint: connection.bearer.slice(-4), refreshable: false, scopes: [] }
  if (tokens) {
    const issuer = text(connection.oauth?.discovery?.authorizationServerMetadata?.issuer) ?? text(connection.oauth?.discovery?.authorizationServerUrl)
    described.grant = {
      ...(tokens.expires_in && connection.oauth?.receivedAt ? { expiresAt: new Date(connection.oauth.receivedAt + tokens.expires_in * 1000).toISOString() } : {}),
      ...(issuer ? { issuer } : {}),
      refreshable: Boolean(tokens.refresh_token),
      scopes: tokens.scope?.split(" ").filter(Boolean) ?? [],
    }
  }
  return described
}

function prune(connection: StoredConnection, now = Date.now()): boolean {
  const pending = connection.oauth?.pending
  if (!pending || pending.expiresAt > now) return false
  delete connection.oauth!.pending
  if (connection.status === "authorizing") {
    connection.status = connection.oauth?.tokens ? "signed-out" : "failed"
    connection.error = "The sign-in did not finish in time. Start it again."
  }
  return true
}

async function save(scope: ConsoleMcpScope, connection: StoredConnection): Promise<boolean> {
  return !connectionRuntimes.get(connection.id)?.closing && scope.records.save(connection)
}

async function saveKeepingRotatedTokens(scope: ConsoleMcpScope, connection: StoredConnection, revisionWhenRead: string | undefined): Promise<boolean> {
  if (await save(scope, connection)) return true
  const oauth = connection.oauth
  if (!oauth?.tokens || oauth.revision === revisionWhenRead) return false
  for (let attempt = 0; attempt < 5; attempt++) {
    if (connectionRuntimes.get(connection.id)?.closing) return false
    const current = await scope.records.connection(connection.userId, connection.id)
    const stored = current?.oauth
    if (!current || !stored || stored.pending || stored.revision !== revisionWhenRead) return false
    if (!stored.tokens) {
      current.status = connection.status
      if (connection.error) current.error = connection.error
      else delete current.error
    }
    stored.tokens = oauth.tokens
    stored.revision = oauth.revision
    if (oauth.receivedAt) stored.receivedAt = oauth.receivedAt
    if (await save(scope, current)) return true
  }
  throw consoleMcpError(409, "CONSOLE_MCP_SIGN_IN_NOT_SAVED", "Other requests kept changing this MCP connection, so the Console could not save the sign-in that it refreshed. The MCP server may have run the call.")
}

async function owned(scope: ConsoleMcpScope): Promise<StoredConnection[]> {
  const connections = await scope.records.connections(scope.userId)
  await Promise.all(connections.filter(connection => prune(connection)).map(connection => save(scope, connection)))
  return connections.sort((left, right) => left.createdAt - right.createdAt)
}

async function connectionOf(scope: ConsoleMcpScope, id: string): Promise<StoredConnection> {
  const connection = await scope.records.connection(scope.userId, id)
  if (!connection) throw consoleMcpError(404, "CONSOLE_NOT_FOUND", "This MCP connection does not exist. It was disconnected.")
  assertOpen(connectionRuntimes.get(connection.id))
  if (prune(connection)) await save(scope, connection)
  return connection
}

async function withConnection<T>(scope: ConsoleMcpScope, id: string, change: (connection: StoredConnection) => Promise<T>): Promise<T> {
  return serialize(id, "operation", async (runtime) => {
    assertOpen(runtime)
    const connection = await connectionOf(scope, id)
    runtime.connection = connection
    const state = connection.oauth?.pending?.state
    const revision = connection.oauth?.revision
    let value: T
    try {
      value = await change(connection)
      assertOpen(runtime)
    }
    catch (error) {
      await saveKeepingRotatedTokens(scope, connection, revision)
      throw error
    }
    if (!await saveKeepingRotatedTokens(scope, connection, revision) && connection.oauth?.pending?.state !== state) throw consoleMcpError(409, "CONSOLE_CONFLICT", "Another request changed this MCP connection at the same time, so the sign-in was not saved. Try again.")
    return value
  })
}

async function probeAppResource(origin: string, scope: ConsoleMcpScope): Promise<AppResource | undefined> {
  let resource: AppResource | undefined
  const response = await withTimeout(5_000, scope)(`${origin}/.well-known/oauth-protected-resource`, { headers: { accept: "application/json" } }).catch(() => undefined)
  const metadata: unknown = response?.ok ? await response.json().catch(() => undefined) : undefined
  if (isObjectInstance(metadata)) {
    const announced = text(metadata.resource)
    const url = announced && URL.canParse(announced) ? new URL(announced) : undefined
    if (url && url.origin === origin) {
      const authorizationServers = Array.isArray(metadata.authorization_servers) ? metadata.authorization_servers : []
      const authorizationServer = text(authorizationServers[0])
      const name = text(metadata.resource_name)
      resource = { url: url.href, ...(authorizationServer ? { authorizationServer } : {}), ...(name ? { name } : {}) }
    }
  }
  return resource
}

async function discoverAppResource(origin: string, scope: ConsoleMcpScope): Promise<AppResource | undefined> {
  const cached = discovered.get(origin)
  if (cached && Date.now() - cached.at < discoveryLifetimeMs) {
    discovered.delete(origin)
    discovered.set(origin, cached)
    return cached.resource
  }
  const inflightKey = `${scope.allowPrivate ? "1" : "0"}\0${origin}`
  const inflight = discovering.get(inflightKey)
  if (inflight) return inflight
  const probe = probeAppResource(origin, scope).then((resource) => {
    if (discovering.get(inflightKey) === probe) {
      discovered.delete(origin)
      if (discovered.size >= maximumDiscoveredOrigins) {
        const oldest = discovered.keys().next().value
        if (oldest !== undefined) discovered.delete(oldest)
      }
      discovered.set(origin, { at: Date.now(), resource })
    }
    return resource
  }).finally(() => {
    if (discovering.get(inflightKey) === probe) discovering.delete(inflightKey)
  })
  discovering.set(inflightKey, probe)
  return probe
}

function candidateOf(app: ConsoleMcpApp, resource: AppResource): ConsoleMcpCandidate {
  return { label: resource.name ?? app.label ?? new URL(app.url).host, url: resource.url, ...(resource.authorizationServer ? { authorizationServer: resource.authorizationServer } : {}) }
}

async function discoverAppServers(scope: ConsoleMcpScope): Promise<ConsoleMcpCandidate[]> {
  const apps = (await scope.apps()).slice(0, maximumApps)
  const resources = await Promise.all(apps.map(app => discoverAppResource(new URL(app.url).origin, scope)))
  const servers = new Map<string, ConsoleMcpCandidate>()
  resources.forEach((resource, index) => {
    if (!resource || servers.has(resource.url)) return
    servers.set(resource.url, candidateOf(apps[index]!, resource))
  })
  return [...servers.values()]
}

async function discoverOriginServer(scope: ConsoleMcpScope, origin: string): Promise<ConsoleMcpCandidate[]> {
  const app = (await scope.apps()).find(candidate => new URL(candidate.url).origin === origin)
  const resource = app && await discoverAppResource(origin, scope)
  return app && resource ? [candidateOf(app, resource)] : []
}

/**
 * The connections of the caller, and the MCP servers that the apps of the caller's active team announce. With `origin`,
 * only the server of the app on that origin, and the connections to it: the project page of that app reads this.
 */
export async function listConsoleMcp(scope: ConsoleMcpScope, input: { origin?: string | undefined } = {}): Promise<ConsoleMcpOverview> {
  const [ownedConnections, servers] = await Promise.all([
    owned(scope),
    input.origin === undefined ? discoverAppServers(scope) : discoverOriginServer(scope, input.origin),
  ])
  const connections = ownedConnections.map(describe)
  if (input.origin === undefined) return { connections, servers }
  return { connections: connections.filter(connection => servers.some(server => server.url === connection.url)), servers }
}

function signInScopes(discovery: OAuthDiscoveryState, requested: string | undefined): string[] {
  const scopes = new Set(requested ? requested.split(" ") : discovery.resourceMetadata?.scopes_supported)
  const supported = discovery.authorizationServerMetadata?.scopes_supported
  if (supported?.includes("openid")) {
    scopes.add("openid")
    if (supported.includes("profile")) scopes.add("profile")
    if (supported.includes("email")) scopes.add("email")
  }
  if (supported?.includes("offline_access")) scopes.add("offline_access")
  return [...scopes]
}

function startAuthorization(scope: ConsoleMcpScope, connection: StoredConnection, prompt: "login" | undefined, challenge?: ConsoleMcpChallenge): Promise<string> {
  return withClientOperation(connection, () => authorize(scope, connection, prompt, challenge))
}

async function authorize(scope: ConsoleMcpScope, connection: StoredConnection, prompt: "login" | undefined, challenge?: ConsoleMcpChallenge): Promise<string> {
  const oauth = connection.oauth!
  oauth.pending = { expiresAt: Date.now() + pendingLifetimeMs, state: randomId(), ...(prompt ? { prompt } : {}) }
  oauth.tokens = undefined
  oauth.revision = randomId(12)
  const fetchFn = withTimeout(requestTimeoutMs, scope)
  try {
    const known = oauth.discovery?.resourceMetadataUrl
    const resourceMetadataUrl = challenge?.resourceMetadataUrl ?? (known ? new URL(known) : undefined)
    const found = await discoverOAuthServerInfo(connection.url, { fetchFn, ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}) })
    oauth.discovery = { ...found, ...(resourceMetadataUrl ? { resourceMetadataUrl: resourceMetadataUrl.href } : {}) }
    const scopes = signInScopes(oauth.discovery, challenge?.scope)
    const result = await auth(oauthProvider(scope, connection, { signInScopes: scopes }), {
      fetchFn,
      serverUrl: connection.url,
      ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
      ...(scopes.length ? { scope: scopes.join(" ") } : {}),
    })
    if (result === "REDIRECT" && oauth.pending.url) {
      connection.status = "authorizing"
      delete connection.error
      return oauth.pending.url
    }
    throw consoleMcpError(502, "CONSOLE_MCP_AUTHORIZATION_FAILED", "The authorization server did not start a sign-in.")
  }
  catch (error) {
    delete oauth.pending
    connection.status = "failed"
    connection.error = `OAuth sign-in could not start: ${failureMessage(error)}`
    throw consoleMcpError(502, "CONSOLE_MCP_AUTHORIZATION_FAILED", connection.error)
  }
}

/**
 * Connect to an MCP server. A pasted `token` is sent as a bearer token. Without one, the Console first connects without
 * credentials; a server that answers `401` starts the MCP authorization flow, and the result names the URL to open.
 */
export async function connectConsoleMcp(scope: ConsoleMcpScope, input: { label?: string | undefined, prompt?: "login" | undefined, server: string, token?: string | undefined }): Promise<ConsoleMcpConnectResult> {
  const url = consoleMcpServerUrl(input.server, scope)
  const token = text(input.token)
  if ((await owned(scope)).length >= maximumConnections) throw consoleMcpError(409, "CONSOLE_CONFLICT", `The Console keeps ${maximumConnections} MCP connections per person. Disconnect one first.`)
  const connection: StoredConnection = {
    auth: token ? "bearer" : "none",
    ...(token ? { bearer: token } : {}),
    createdAt: Date.now(),
    id: `mcp_${randomId(12)}`,
    label: text(input.label)?.slice(0, 80) ?? url.host + (url.pathname === "/" ? "" : url.pathname),
    labelled: Boolean(text(input.label)),
    status: "failed",
    url: url.href,
    userId: scope.userId,
  }
  try {
    await withClient(scope, connection, async () => {})
    await save(scope, connection)
    return { connection: describe(connection) }
  }
  catch (error) {
    if (!isSignedOut(error) || connection.auth !== "none") throw error
    connection.auth = "oauth"
    connection.oauth = { redirectUrl: scope.redirectUrl }
    try {
      return { authorizationUrl: await startAuthorization(scope, connection, input.prompt, error.challenge), connection: describe(connection) }
    }
    finally {
      await save(scope, connection)
    }
  }
}

interface CompleteInput {
  code?: string | undefined
  error?: string | undefined
  errorDescription?: string | undefined
  iss?: string | undefined
  state: string
}

/** Finish the sign-in that the authorization server sent the browser back from, and return its connection. */
export async function completeConsoleMcp(scope: ConsoleMcpScope, input: CompleteInput): Promise<ConsoleMcpConnection> {
  const connection = (await owned(scope)).find(candidate => candidate.oauth?.pending?.state === input.state)
  if (!connection?.oauth?.pending || completingAuthorizations.has(input.state)) throw consoleMcpError(404, "CONSOLE_MCP_AUTHORIZATION_FAILED", "This sign-in is not known. It expired, finished already, or was started by someone else. Start it again.")
  completingAuthorizations.add(input.state)
  try {
    return await withConnection(scope, connection.id, async (current) => {
      if (current.oauth?.pending?.state !== input.state) throw consoleMcpError(404, "CONSOLE_MCP_AUTHORIZATION_FAILED", "This sign-in is not known. Start it again.")
      return finishSignIn(scope, current, input)
    })
  }
  finally {
    completingAuthorizations.delete(input.state)
  }
}

async function finishSignIn(scope: ConsoleMcpScope, connection: StoredConnection, input: CompleteInput): Promise<ConsoleMcpConnection> {
  const oauth = connection.oauth!
  const pending = oauth.pending!
  if (input.error || !input.code) {
    delete oauth.pending
    connection.status = oauth.tokens ? "signed-out" : "failed"
    connection.error = input.error === "access_denied" ? "The sign-in was denied." : `The authorization server returned ${text(input.error) ?? "no code"}${input.errorDescription ? `: ${input.errorDescription.slice(0, 200)}` : "."}`
    throw consoleMcpError(400, "CONSOLE_MCP_AUTHORIZATION_FAILED", connection.error)
  }
  const metadata: Record<string, unknown> = { ...oauth.discovery?.authorizationServerMetadata }
  const missingIssuer = metadata.authorization_response_iss_parameter_supported === true && !input.iss
  if (missingIssuer || (input.iss !== undefined && input.iss !== metadata.issuer)) {
    delete oauth.pending
    connection.status = "failed"
    connection.error = missingIssuer ? "The authorization server did not return its issuer." : "The sign-in came back from another authorization server."
    throw consoleMcpError(400, "CONSOLE_MCP_AUTHORIZATION_FAILED", connection.error)
  }
  const code = input.code
  return withClientOperation(connection, async () => {
    try {
      const result = await auth(oauthProvider(scope, connection), { authorizationCode: code, fetchFn: withTimeout(requestTimeoutMs, scope), serverUrl: connection.url })
      if (result !== "AUTHORIZED") throw consoleMcpError(502, "CONSOLE_MCP_AUTHORIZATION_FAILED", "The authorization server did not issue a token.")
    }
    catch (error) {
      delete oauth.pending
      connection.status = "failed"
      connection.error = `The token exchange failed: ${failureMessage(error)}`
      throw consoleMcpError(502, "CONSOLE_MCP_AUTHORIZATION_FAILED", connection.error)
    }
    if (pending === oauth.pending) delete oauth.pending
    const identity = await readIdentity(scope, connection)
    if (identity) connection.identity = identity
    else delete connection.identity
    if (!connection.labelled) connection.label = connection.identity?.name ?? connection.identity?.email ?? connection.label
    await runClient(scope, connection, async () => {})
    return describe(connection)
  })
}

/** Sign in again, or open a new MCP session. OAuth connections return the URL to open. */
export async function reconnectConsoleMcp(scope: ConsoleMcpScope, input: { id: string, prompt?: "login" | undefined }): Promise<ConsoleMcpConnectResult> {
  return withConnection(scope, input.id, async (connection) => {
    if (connection.auth === "oauth" && (input.prompt || connection.status === "signed-out" || connection.status === "authorizing" || !connection.oauth?.tokens)) {
      return { authorizationUrl: await startAuthorization(scope, connection, input.prompt), connection: describe(connection) }
    }
    try {
      await withClient(scope, connection, async () => {})
    }
    catch (error) {
      if (!isSignedOut(error) || connection.auth !== "oauth") throw error
      return { authorizationUrl: await startAuthorization(scope, connection, input.prompt, error.challenge), connection: describe(connection) }
    }
    return { connection: describe(connection) }
  })
}

async function revoke(scope: ConsoleMcpScope, connection: StoredConnection): Promise<boolean> {
  const oauth = connection.oauth
  const metadata: Record<string, unknown> = { ...oauth?.discovery?.authorizationServerMetadata }
  const endpoint = text(metadata.revocation_endpoint)
  const client = oauth?.client ?? (oauth ? await scope.records.client(clientKey(connection, oauth)) : undefined)
  if (!oauth?.tokens || !endpoint || !client) return false
  const tokens = [[oauth.tokens.refresh_token, "refresh_token"], [oauth.tokens.access_token, "access_token"]] as const
  let revoked = false
  for (const [token, hint] of tokens) {
    if (!token) continue
    const body = new URLSearchParams({ client_id: client.client_id, token, token_type_hint: hint })
    if (client.client_secret) body.set("client_secret", client.client_secret)
    const response = await withTimeout(requestTimeoutMs, scope)(endpoint, { body, headers: { "content-type": "application/x-www-form-urlencoded" }, method: "POST" }).catch(() => undefined)
    revoked ||= Boolean(response?.ok)
  }
  return revoked
}

/** Revoke the OAuth tokens and forget the connection. Each operation already ended its MCP session, so `sessionEnded` is `false`. */
export async function disconnectConsoleMcp(scope: ConsoleMcpScope, input: { id: string }): Promise<{ revoked: boolean, sessionEnded: boolean }> {
  let connection = await connectionOf(scope, input.id)
  const runtime = runtimeOf(connection.id)
  runtime.closing = true
  try {
    await scope.records.remove(connection)
    await runtime.operation
    await runtime.clientOperation
    connection = runtime.connection ?? connection
    await scope.records.remove(connection)
    return { revoked: await revoke(scope, connection), sessionEnded: false }
  }
  finally {
    connectionRuntimes.delete(connection.id)
  }
}

const listMethods: Readonly<Record<ConsoleMcpListKind, { field: string, method: "prompts/list" | "resources/list" | "resources/templates/list" | "tools/list" }>> = {
  "prompts": { field: "prompts", method: "prompts/list" },
  "resource-templates": { field: "resourceTemplates", method: "resources/templates/list" },
  "resources": { field: "resources", method: "resources/list" },
  "tools": { field: "tools", method: "tools/list" },
}

/**
 * All tools, resources, resource templates, or prompts. One MCP session reads every page, because a cursor can belong
 * to its session. A list of more than 20 pages fails with `CONSOLE_MCP_LIST_TOO_LONG`.
 */
export async function listConsoleMcpItems(scope: ConsoleMcpScope, input: { id: string, kind: ConsoleMcpListKind }): Promise<ConsoleMcpPage & { connection: ConsoleMcpConnection }> {
  return withConnection(scope, input.id, async (connection) => {
    const { field, method } = listMethods[input.kind]
    const { cursor, items } = await withClient(scope, connection, async (client) => {
      try {
        const items: Record<string, unknown>[] = []
        let cursor: string | undefined
        for (let page = 0; page < maximumPages; page++) {
          const result = await client.request({ method, params: cursor ? { cursor } : {} }, ResultSchema, { timeout: requestTimeoutMs })
          const values: unknown = Reflect.get(result, field)
          if (Array.isArray(values)) items.push(...values.filter(isObjectInstance))
          cursor = text(Reflect.get(result, "nextCursor"))
          if (!cursor) break
        }
        return { cursor, items }
      }
      catch (error) {
        if (error instanceof McpError && error.code === -32601) return { cursor: undefined, items: [] }
        throw error
      }
    })
    if (cursor) throw consoleErrorDiagnostics.CONSOLE_MCP_LIST_TOO_LONG({ kind: input.kind })
    return { connection: describe(connection), items }
  })
}

async function outcome(scope: ConsoleMcpScope, id: string, request: { method: "prompts/get" | "resources/read" | "tools/call", params: Record<string, unknown> }, timeoutMs: number): Promise<ConsoleMcpOutcome & { connection: ConsoleMcpConnection }> {
  return withConnection(scope, id, async (connection) => {
    const startedAt = performance.now()
    try {
      const result = await withClient(scope, connection, client => client.request(request, ResultSchema, { maxTotalTimeout: timeoutMs, timeout: timeoutMs }), { timeoutMs })
      return { connection: describe(connection), durationMs: Math.round(performance.now() - startedAt), result }
    }
    catch (error) {
      if (!(error instanceof McpError)) throw error
      connection.status = "connected"
      return {
        connection: describe(connection),
        durationMs: Math.round(performance.now() - startedAt),
        error: { code: error.code, message: error.message.replace(/^(?:MCP error -?\d+: )+/, ""), ...(error.data === undefined ? {} : { data: error.data }) },
      }
    }
  })
}

/** Call a tool. The answer holds the result, or the JSON-RPC error of the server. */
export function callConsoleMcpTool(scope: ConsoleMcpScope, input: { arguments?: Record<string, unknown> | undefined, id: string, tool: string }): Promise<ConsoleMcpOutcome & { connection: ConsoleMcpConnection }> {
  return outcome(scope, input.id, { method: "tools/call", params: { arguments: input.arguments ?? {}, name: input.tool } }, callTimeoutMs)
}

/** Read a resource. */
export function readConsoleMcpResource(scope: ConsoleMcpScope, input: { id: string, uri: string }): Promise<ConsoleMcpOutcome & { connection: ConsoleMcpConnection }> {
  return outcome(scope, input.id, { method: "resources/read", params: { uri: input.uri } }, requestTimeoutMs)
}

/** Get a prompt with its arguments. */
export function getConsoleMcpPrompt(scope: ConsoleMcpScope, input: { arguments?: Record<string, string> | undefined, id: string, name: string }): Promise<ConsoleMcpOutcome & { connection: ConsoleMcpConnection }> {
  return outcome(scope, input.id, { method: "prompts/get", params: { arguments: input.arguments ?? {}, name: input.name } }, requestTimeoutMs)
}

/** Forget the sessions, sign-ins, and discovered servers of this process. Tests use it. */
export function resetConsoleMcp(): void {
  connectionRuntimes.clear()
  completingAuthorizations.clear()
  discovered.clear()
  discovering.clear()
}
