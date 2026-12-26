import { createServer } from "node:http"

import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest"

import { resetConsoleMcp } from "../src/mcp-client.ts"
import { databaseConsoleMcpRecords } from "../src/mcp-client-records.ts"
import { consoleMcpHandler, consoleMcpMaxRequestBytes } from "../src/mcp-client-rpc.ts"
import { jsonPost } from "./support/auth.ts"
import { consoleExampleOrigin, consoleTestSecret, openConsoleDatabase, seedConsole } from "./support/database.ts"

const session = vi.hoisted(() => ({ db: undefined as unknown, team: "team-1", user: "user-1" }))
vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: session.db }) }))
vi.mock("vite-hub/auth/server", () => ({
  withAuthorization: (_required: boolean, handler: (request: Request, authorization: unknown) => Promise<Response>) => (request: Request) =>
    handler(request, { session: { activeOrganizationId: session.team }, user: { email: `${session.user}@example.com`, id: session.user, name: "Person" } }),
}))
vi.mock("../src/outbound-fetch.ts", () => ({ consoleOutboundFetch: () => fetch }))
const { default: mcpRoute } = await import("../server/api/mcp-client/[name].ts")

import type { IncomingMessage, ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import type { ConsoleMcpResults } from "@vite-hub/internal/console-mcp"
import type { Result } from "whocalls"
import type { ConsoleMcpScope, completeConsoleMcp, connectConsoleMcp, listConsoleMcp } from "../src/mcp-client.ts"
import type { ConsoleMcpRecords } from "../src/mcp-client-records.ts"

const redirectUrl = `${consoleExampleOrigin}/mcp-client/callback`

let origin = ""
let requireOAuth = false
let authorizationScopes: string[] | undefined
let resourceScopes: string[] | undefined
const registrations: (string | undefined)[] = []
let rotateRefreshTokens = false
let keepRefreshTokens = false
let keptAccessTokens = 0
const refreshTokens = new Map<string, { person: string, used: boolean }>()
let toolPages = 2
const grants = new Map<string, string>()
const sessions = new Map<string, StreamableHTTPServerTransport>()
let initializeRequests = 0
let otherOriginRequests = 0
let toolCalls = 0

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString("utf8")
}

function json(response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value))
}

function fixtureServer(person: string): Server {
  const server = new Server({ name: "fixture", version: "1.0.0" }, { capabilities: { tools: {} } })
  const tools = [
    { description: "Repeat a text.", inputSchema: { properties: { text: { type: "string" as const } }, required: ["text"], type: "object" as const }, name: "echo" },
    { description: "Say who signed in.", inputSchema: { properties: {}, type: "object" as const }, name: "whoami" },
  ]
  server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    const sessionId = extra.sessionId
    if (!sessionId) return { tools }
    const cursor = request.params?.cursor
    if (cursor && !cursor.startsWith(`${sessionId}:`)) throw new McpError(ErrorCode.InvalidParams, "The cursor belongs to another session.")
    const page = cursor ? Number(cursor.slice(sessionId.length + 1)) : 0
    const tool = tools[page] ?? { ...tools[1], name: `tool-${page + 1}` }
    return { tools: [tool], ...(page + 1 < toolPages ? { nextCursor: `${sessionId}:${page + 1}` } : {}) }
  })
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    toolCalls++
    return { content: [{ text: request.params.name === "whoami" ? person : String(request.params.arguments?.text), type: "text" }] }
  })
  return server
}

async function handleSession(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = request.method === "POST" ? JSON.parse(await readBody(request)) as unknown : undefined
  const id = request.headers["mcp-session-id"]
  let transport = typeof id === "string" ? sessions.get(id) : undefined
  if (!transport) {
    if (typeof id === "string") return json(response, 404, { error: "unknown_session" })
    if (request.headers["mcp-method"] !== "server/discover") initializeRequests++
    const created = new StreamableHTTPServerTransport({ onsessionclosed: (sessionId) => { sessions.delete(sessionId) }, onsessioninitialized: (sessionId) => { sessions.set(sessionId, created) }, sessionIdGenerator: () => crypto.randomUUID() })
    await fixtureServer("anyone").connect(created)
    transport = created
  }
  await transport.handleRequest(request, response, body)
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? "/", origin)
  if (request.headers.host?.startsWith("localhost:")) otherOriginRequests++
  if (url.pathname === "/moved") return void response.writeHead(307, { location: `http://localhost:${url.port}/revoke` }).end()
  if (url.pathname === "/session-mcp") return handleSession(request, response)
  if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json(response, 200, { authorization_servers: [origin], resource: `${origin}/mcp`, resource_name: "Fixture", scopes_supported: resourceScopes })
  if (url.pathname === "/.well-known/oauth-authorization-server") {
    return json(response, 200, {
      authorization_endpoint: `${origin}/authorize`,
      code_challenge_methods_supported: ["S256"],
      issuer: origin,
      registration_endpoint: `${origin}/register`,
      response_types_supported: ["code"],
      revocation_endpoint: `${origin}/moved`,
      scopes_supported: authorizationScopes,
      token_endpoint: `${origin}/token`,
      token_endpoint_auth_methods_supported: ["none"],
      userinfo_endpoint: authorizationScopes?.includes("openid") ? `${origin}/userinfo` : undefined,
    })
  }
  if (url.pathname === "/register") {
    const registration: { scope?: string } = JSON.parse(await readBody(request))
    registrations.push(registration.scope)
    return json(response, 201, { ...registration, client_id: `client-${registrations.length}` })
  }
  if (url.pathname === "/userinfo") {
    const person = grants.get(request.headers.authorization?.replace(/^Bearer /, "") ?? "")
    return person ? json(response, 200, { sub: "subject-1", name: person, email: "person@example.com" }) : json(response, 401, {})
  }
  if (url.pathname === "/token") {
    const form = new URLSearchParams(await readBody(request))
    if (form.get("grant_type") === "refresh_token") {
      const grant = refreshTokens.get(form.get("refresh_token") ?? "")
      if (!grant || grant.used) return json(response, 400, { error: "invalid_grant" })
      if (keepRefreshTokens) {
        for (const [token, person] of grants) if (person === grant.person && token.startsWith("token-")) grants.delete(token)
        const token = `token-${grant.person}-kept-${++keptAccessTokens}`
        grants.set(token, grant.person)
        return json(response, 200, { access_token: token, expires_in: 3_600, token_type: "Bearer" })
      }
      grant.used = true
      return json(response, 200, issueTokens(grant.person))
    }
    const person = form.get("grant_type") === "authorization_code" ? grants.get(form.get("code") ?? "") : undefined
    if (!person || !form.get("code_verifier") || form.get("redirect_uri") !== redirectUrl) return json(response, 400, { error: "invalid_grant" })
    return json(response, 200, issueTokens(person))
  }
  if (url.pathname !== "/mcp") return json(response, 404, { error: "not_found" })
  const bearer = request.headers.authorization?.replace(/^Bearer /, "")
  const person = bearer ? grants.get(bearer) ?? (bearer === "pasted-token" ? "pasted" : undefined) : requireOAuth ? undefined : "anyone"
  if (!person) return json(response, 401, { error: "invalid_token" }, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  await fixtureServer(person).connect(transport)
  const body = request.method === "POST" ? JSON.parse(await readBody(request)) as unknown : undefined
  await transport.handleRequest(request, response, body)
}

function issueTokens(person: string): Record<string, unknown> {
  if (!rotateRefreshTokens) {
    grants.set(`token-${person}`, person)
    return { access_token: `token-${person}`, expires_in: 3_600, token_type: "Bearer" }
  }
  const generation = refreshTokens.size + 1
  grants.set(`token-${person}-${generation}`, person)
  refreshTokens.set(`refresh-${person}-${generation}`, { person, used: false })
  return { access_token: `token-${person}-${generation}`, expires_in: 3_600, refresh_token: `refresh-${person}-${generation}`, token_type: "Bearer" }
}

const http = createServer((request, response) => {
  handle(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(500).end()
  })
})

beforeAll(async () => {
  await new Promise<void>(done => http.listen(0, "127.0.0.1", done))
  origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
})

afterAll(() => new Promise<void>(done => http.close(() => done())))

afterEach(async () => {
  requireOAuth = false
  authorizationScopes = undefined
  resourceScopes = undefined
  registrations.length = 0
  rotateRefreshTokens = false
  keepRefreshTokens = false
  keptAccessTokens = 0
  toolPages = 2
  grants.clear()
  refreshTokens.clear()
  initializeRequests = 0
  otherOriginRequests = 0
  toolCalls = 0
  await Promise.all(Array.from(sessions.values(), transport => transport.close()))
  sessions.clear()
  resetConsoleMcp()
})

async function database(overrides: Partial<ConsoleMcpScope> = {}) {
  const { client, db, rows } = await openConsoleDatabase({
    seed: {
      teams: [["team-1", "Team", "team"]],
      users: [["user-1", "Person", "user-1@example.com", 1], ["user-2", "Person", "user-2@example.com", 1]],
      now: 0,
    },
  })
  for (const id of ["project-1", "project-2"]) await client.execute({ args: [id, `https://${id}.example.com`], sql: "INSERT INTO console_projects (id, team_id, url, key_sealed, public_key, created_by, created_at) VALUES (?, 'team-1', ?, 'sealed', 'public', 'user-1', 0)" })
  const records = databaseConsoleMcpRecords(db, consoleTestSecret)
  const scopeOf = (extra: Partial<ConsoleMcpScope> = {}): ConsoleMcpScope => ({ allowPrivate: true, apps: async () => [], fetch, records, redirectUrl, userId: "user-1", ...extra })
  const scope = scopeOf(overrides)
  return { client, db, records, rows, scope, scopeOf }
}

function mcpRequest(name: string, body: RequestInit["body"], init: RequestInit = {}): Request {
  return new Request(`${consoleExampleOrigin}/api/mcp-client/${name}`, { body, headers: { "content-type": "application/json" }, method: "POST", ...init })
}

async function call(scope: ConsoleMcpScope, name: string, input: unknown) {
  const response = await consoleMcpHandler(scope, consoleExampleOrigin).fetch(mcpRequest(name, JSON.stringify(input)))
  const result = await response.json() as Result
  if (!result.ok) return { error: { ...result.failure, status: response.status } }
  return { value: result.output }
}

function valueOf(result: { value?: unknown, error?: unknown }): Record<string, unknown> {
  if (!(result.value instanceof Object)) throw new Error(`The call failed: ${JSON.stringify(result.error)}`)
  return Object(result.value)
}

const fieldList = (items: unknown, key: string) => Array.from(Object(items), item => Object(item)[key])

async function completeOAuth(scope: ConsoleMcpScope, code: string, person = "Lucía") {
  const started = valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/mcp` }))
  grants.set(code, person)
  const state = new URL(String(started.authorizationUrl)).searchParams.get("state")
  return valueOf(await call(scope, "mcp-client.complete", { code, state }))
}

describe("Console MCP client", () => {
  it("connects to an MCP server from the Console server, lists its tools, and calls one", async () => {
    const { rows, scope } = await database()
    const connected = valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/mcp`, token: "pasted-token" }))
    const connection = Object(connected.connection)
    expect(connection).toMatchObject({ auth: "bearer", status: "connected", url: `${origin}/mcp` })
    const tools = valueOf(await call(scope, "mcp-client.items", { id: connection.id, kind: "tools" }))
    expect(fieldList(tools.items, "name")).toEqual(["echo", "whoami"])
    const echoed = valueOf(await call(scope, "mcp-client.call", { arguments: { text: "hello" }, id: connection.id, tool: "echo" }))
    expect(echoed.result).toMatchObject({ content: [{ text: "hello", type: "text" }] })
    const saved = await rows("SELECT user_id, sealed FROM console_mcp_connections")
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ user_id: "user-1" })
    expect(String(saved[0]!.sealed)).not.toContain("pasted-token")
    expect(String(saved[0]!.sealed)).not.toContain("127.0.0.1")
  })

  it("starts the OAuth sign-in with the callback on the Console origin and finishes it on the Console server", async () => {
    requireOAuth = true
    const { scope, scopeOf } = await database()
    const started = valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/mcp` }))
    const authorization = new URL(String(started.authorizationUrl))
    expect(authorization.origin + authorization.pathname).toBe(`${origin}/authorize`)
    expect(authorization.searchParams.get("redirect_uri")).toBe(redirectUrl)
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256")
    expect(authorization.searchParams.has("scope")).toBe(false)
    expect(Object(started.connection)).toMatchObject({ auth: "oauth", status: "authorizing" })
    grants.set("code-1", "Lucía")
    const state = authorization.searchParams.get("state")
    const other = await call(scopeOf({ userId: "user-2" }), "mcp-client.complete", { code: "code-1", state })
    expect(other.error).toMatchObject({ code: "CONSOLE_MCP_AUTHORIZATION_FAILED", status: 404 })
    const finished = valueOf(await call(scope, "mcp-client.complete", { code: "code-1", state }))
    expect(finished).toMatchObject({ auth: "oauth", status: "connected" })
    const answer = valueOf(await call(scope, "mcp-client.call", { id: finished.id, tool: "whoami" }))
    expect(answer.result).toMatchObject({ content: [{ text: "Lucía", type: "text" }] })
  })

  it("requests the account name and email from the issuer when the MCP resource lists no scopes", async () => {
    requireOAuth = true
    authorizationScopes = ["openid", "profile", "email", "offline_access", "admin"]
    const { scope } = await database()
    const started = valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/mcp` }))
    const params = new URL(String(started.authorizationUrl)).searchParams
    expect(params.get("scope")).toBe("openid profile email offline_access")
    expect(registrations).toEqual([params.get("scope")])
    grants.set("code-1", "Lucía")
    const account = valueOf(await call(scope, "mcp-client.complete", { code: "code-1", state: params.get("state") }))
    expect(account.identity).toEqual({ subject: "subject-1", name: "Lucía", email: "person@example.com" })
  })

  it("keeps the resource scopes and requests only the OpenID scopes the issuer supports", async () => {
    requireOAuth = true
    resourceScopes = ["tools:read", "openid"]
    authorizationScopes = ["openid", "profile", "admin"]
    const { scope } = await database()
    const started = valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/mcp` }))
    expect(new URL(String(started.authorizationUrl)).searchParams.get("scope")).toBe("tools:read openid profile")
    const next = valueOf(await call(scope, "mcp-client.reconnect", { id: Object(started.connection).id, prompt: "login" }))
    expect(new URL(String(next.authorizationUrl)).searchParams.get("client_id")).toBe("client-1")
    expect(registrations).toEqual(["tools:read openid profile"])
  })

  it("replaces a registration limited to offline access when signing in again", async () => {
    requireOAuth = true
    authorizationScopes = ["profile", "email", "offline_access"]
    const { scope } = await database()
    const started = valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/mcp` }))
    authorizationScopes = ["openid", "email", "offline_access"]
    const next = valueOf(await call(scope, "mcp-client.reconnect", { id: Object(started.connection).id, prompt: "login" }))
    expect(registrations).toEqual(["offline_access", "openid email offline_access"])
    expect(new URL(String(next.authorizationUrl)).searchParams.get("client_id")).toBe("client-2")
  })

  describe("POST /api/mcp-client", () => {
    function post(headers: Record<string, string> = {}, body: unknown = {}) {
      return mcpRoute.fetch(jsonPost(`${consoleExampleOrigin}/api/mcp-client/mcp-client.list`, body, { "x-vitehub-console": "1", ...headers }))
    }

    beforeAll(() => {
      vi.stubEnv("VITEHUB_CONSOLE_SECRET", consoleTestSecret)
      vi.stubEnv("VITEHUB_CONSOLE_ALLOW_PRIVATE", "true")
    })
    afterAll(() => vi.unstubAllEnvs())
    afterEach(() => {
      session.team = "team-1"
      session.user = "user-1"
    })

    it("lists the connections of the person in every team, and none for another person", async () => {
      const { client, db, scope } = await database()
      session.db = db
      await seedConsole(client, {
        teams: [["team-2", "Other", "other"]],
        members: [["m-1", "team-1", "user-1", "member"]],
        now: 0,
      })
      await client.execute({ args: [JSON.stringify({ "project-1": ["kv:read"] })], sql: "INSERT INTO console_member_apps (member_id, project_ids, project_sections) VALUES ('m-1', '[\"project-1\"]', ?)" })
      const connected = valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/mcp`, token: "pasted-token" }))
      for (const [team, user, count] of [["team-1", "user-1", 1], ["team-2", "user-1", 1], ["team-1", "user-2", 0]] as const) {
        session.team = team
        session.user = user
        const response = await post()
        expect(response.status).toBe(200)
        const reply = await response.json() as { output: { connections: { id: string }[] } }
        expect(reply.output.connections.map(item => item.id)).toEqual(count ? [Object(connected.connection).id] : [])
      }
    })

    it("refuses API keys, a missing Console header, a body that is not JSON, and other methods", async () => {
      const { db } = await database()
      session.db = db
      const key = await post({ authorization: "Bearer vhk_example" })
      expect(key.status).toBe(403)
      expect(await post({ "x-vitehub-console": "0" })).toMatchObject({ status: 403 })
      expect(await post({ "content-type": "text/plain" })).toMatchObject({ status: 403 })
      expect((await mcpRoute.fetch(new Request(`${consoleExampleOrigin}/api/mcp-client/mcp-client.list`, { body: "{", headers: { "content-type": "application/json", "x-vitehub-console": "1" }, method: "POST" }))).status).toBe(400)
      const get = await mcpRoute.fetch(new Request(`${consoleExampleOrigin}/api/mcp-client/mcp-client.list`, { headers: { "x-vitehub-console": "1" } }))
      expect(get.status).toBe(405)
      expect(get.headers.get("allow")).toBe("POST")
    })
  })

  it("suggests the servers that the apps of the person announce, and labels them by the resource name", async () => {
    const apps = [{ label: "Portal", url: `${origin}/` }, { label: "Offline", url: "http://127.0.0.1:1/" }]
    const { scope } = await database({ apps: async () => apps })
    const listed = valueOf(await call(scope, "mcp-client.list", {}))
    expect(listed.servers).toEqual([expect.objectContaining({ label: "Fixture", url: `${origin}/mcp` })])
  })

  it("lists only the server of one app, and the connections to it, when the call names the app origin", async () => {
    const apps = [{ label: "Portal", url: `${origin}/` }, { label: "Other", url: "https://other.example.com/" }]
    const { scope } = await database({ apps: async () => apps })
    await call(scope, "mcp-client.connect", { server: `${origin}/mcp`, token: "pasted-token" })
    await call(scope, "mcp-client.connect", { server: `${origin}/session-mcp`, token: "pasted-token" })
    const listed = valueOf(await call(scope, "mcp-client.list", { origin }))
    expect(listed.servers).toEqual([expect.objectContaining({ label: "Fixture", url: `${origin}/mcp` })])
    expect(fieldList(listed.connections, "url")).toEqual([`${origin}/mcp`])
    expect(valueOf(await call(scope, "mcp-client.list", { origin: "https://other.example.com" }))).toMatchObject({ connections: [], servers: [] })
    expect(valueOf(await call(scope, "mcp-client.list", { origin: "https://unknown.example.com" }))).toMatchObject({ connections: [], servers: [] })
    expect(valueOf(await call(scope, "mcp-client.list", { origin: "" }))).toMatchObject({ connections: [], servers: [] })
  })

  it("finds the server of an app on that origin after the first 20 apps of the team", async () => {
    const apps = [...Array.from({ length: 20 }, (_, index) => ({ label: `App ${index}`, url: `https://app-${index}.example.com/` })), { label: "Portal", url: `${origin}/` }]
    const { scope } = await database({ apps: async () => apps })
    const listed = valueOf(await call(scope, "mcp-client.list", { origin }))
    expect(listed.servers).toEqual([expect.objectContaining({ url: `${origin}/mcp` })])
  })

  it("keeps the connections of a person across apps and hides them from another person", async () => {
    const { scope, scopeOf } = await database()
    const first = Object(valueOf(await call(scopeOf({ apps: async () => [{ label: "One", url: "https://project-1.example.com" }] }), "mcp-client.connect", { server: `${origin}/mcp`, token: "pasted-token" })).connection)
    const second = Object(valueOf(await call(scopeOf({ apps: async () => [{ label: "Two", url: "https://project-2.example.com" }] }), "mcp-client.connect", { server: `${origin}/session-mcp` })).connection)
    const listed = valueOf(await call(scope, "mcp-client.list", {}))
    expect(fieldList(listed.connections, "id").sort()).toEqual([first.id, second.id].sort())
    const other = scopeOf({ userId: "user-2" })
    expect(valueOf(await call(other, "mcp-client.list", {}))).toMatchObject({ connections: [] })
    expect((await call(other, "mcp-client.call", { id: first.id, tool: "echo" })).error).toMatchObject({ code: "CONSOLE_NOT_FOUND", status: 404 })
  })

  it("does not return a sign-in URL whose state another request overwrote", async () => {
    requireOAuth = true
    const { records, scope, scopeOf } = await database()
    const started = valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/mcp` }))
    const id = String(Object(started.connection).id)
    let raced = false
    const racing: ConsoleMcpRecords = {
      ...records,
      save: async (connection) => {
        if (!raced) {
          raced = true
          const other = (await records.connection("user-1", id))!
          other.error = "Changed by another request."
          await records.save(other)
        }
        return records.save(connection)
      },
    }
    const reconnected = await call(scopeOf({ records: racing }), "mcp-client.reconnect", { id, prompt: "login" })
    expect(reconnected).toEqual({ error: expect.objectContaining({ code: "CONSOLE_CONFLICT", status: 409 }) })
    expect(raced).toBe(true)
    const stored = await records.connection("user-1", id)
    expect(stored?.error).toBe("Changed by another request.")
  })

  describe("with two Console instances on one database", () => {
    type ConsoleMcpModule = typeof import("../src/mcp-client.ts")

    beforeEach(() => {
      requireOAuth = true
      rotateRefreshTokens = true
    })

    async function signInForRace(scope: ConsoleMcpScope): Promise<string> {
      const finished = await completeOAuth(scope, "code-4")
      const id: unknown = finished.id
      if (typeof id !== "string") throw new Error("The sign-in reply did not include a connection ID.")
      return id
    }

    interface Race {
      otherRunsWhenFirstInstance: "reads" | "saves"
      accessTokenExpires: "after" | "before"
      connectionStays: boolean
      other: (instance: ConsoleMcpModule, scope: ConsoleMcpScope, id: string) => Promise<unknown>
    }
    const races: Record<string, Race> = {
      "keeps a rotated grant when the other instance saves only that it used the connection": {
        otherRunsWhenFirstInstance: "reads",
        accessTokenExpires: "after",
        connectionStays: true,
        other: (instance, scope, id) => instance.callConsoleMcpTool(scope, { id, tool: "whoami" }),
      },
      "keeps a rotated grant when the other instance fails to refresh the same grant": {
        otherRunsWhenFirstInstance: "saves",
        accessTokenExpires: "before",
        connectionStays: true,
        other: (instance, scope, id) => instance.callConsoleMcpTool(scope, { id, tool: "whoami" }).catch((error: unknown) => error),
      },
      "does not bring back a connection that the other instance disconnects during a refresh": {
        otherRunsWhenFirstInstance: "saves",
        accessTokenExpires: "before",
        connectionStays: false,
        other: (instance, scope, id) => instance.disconnectConsoleMcp(scope, { id }),
      },
    }

    it.each(Object.entries(races))("%s", async (_name, race) => {
      const { records, rows, scope, scopeOf } = await database()
      const id = await signInForRace(scope)
      vi.resetModules()
      const other: ConsoleMcpModule = await import("../src/mcp-client.ts")
      const expire = () => grants.delete("token-Lucía-1")
      if (race.accessTokenExpires === "before") expire()
      let raced = false
      const once = async () => {
        if (raced) return
        raced = true
        await race.other(other, scope, id)
        if (race.accessTokenExpires === "after") expire()
      }
      const racing: ConsoleMcpRecords = {
        ...records,
        connection: async (...args) => {
          const connection = await records.connection(...args)
          if (race.otherRunsWhenFirstInstance === "reads") await once()
          return connection
        },
        save: async (connection) => {
          if (race.otherRunsWhenFirstInstance === "saves") await once()
          return records.save(connection)
        },
      }
      const answer = valueOf(await call(scopeOf({ records: racing }), "mcp-client.call", { id, tool: "whoami" }))
      expect(raced).toBe(true)
      expect(answer.result).toMatchObject({ content: [{ text: "Lucía", type: "text" }] })
      if (!race.connectionStays) {
        expect(await rows("SELECT id FROM console_mcp_connections")).toHaveLength(0)
        return
      }
      const next = valueOf(await call(scope, "mcp-client.call", { id, tool: "whoami" }))
      expect(next.result).toMatchObject({ content: [{ text: "Lucía", type: "text" }] })
      expect(Object(next.connection)).toMatchObject({ status: "connected" })
      expect((await records.connection("user-1", id))?.oauth?.tokens?.refresh_token).toBe("refresh-Lucía-2")
    })

    it("fails with a conflict, and does not run the tool again, when other saves win every retry of a rotated grant", async () => {
      const { db, records, scope, scopeOf } = await database()
      const id = await signInForRace(scope)
      grants.delete("token-Lucía-1")
      const other = databaseConsoleMcpRecords(db, consoleTestSecret)
      let otherSaves = 0
      const racing: ConsoleMcpRecords = {
        ...records,
        save: async (connection) => {
          const current = await other.connection("user-1", id)
          if (current && await other.save(current)) otherSaves++
          return records.save(connection)
        },
      }
      toolCalls = 0
      const failed = await call(scopeOf({ records: racing }), "mcp-client.call", { id, tool: "whoami" })
      expect(failed.error).toMatchObject({ code: "CONSOLE_MCP_SIGN_IN_NOT_SAVED", fix: expect.stringContaining("check its result"), status: 409 })
      expect(toolCalls).toBe(1)
      expect(otherSaves).toBeGreaterThan(5)
      expect((await records.connection("user-1", id))?.oauth?.tokens?.refresh_token).toBe("refresh-Lucía-1")
    })

    async function signedInRace() {
      const { records, scope, scopeOf } = await database()
      const id = await signInForRace(scope)
      grants.delete("token-Lucía-1")
      vi.resetModules()
      const other: ConsoleMcpModule = await import("../src/mcp-client.ts")
      const racingWith = (run: () => Promise<unknown>): ConsoleMcpRecords => {
        let raced = false
        return {
          ...records,
          save: async (connection) => {
            if (!raced) {
              raced = true
              await run()
            }
            return records.save(connection)
          },
        }
      }
      return { id, other, racingWith, records, scope, scopeOf }
    }

    it("keeps the newer access token when the other instance refreshed the same refresh token after this one", async () => {
      const { id, other, racingWith, records, scope, scopeOf } = await signedInRace()
      keepRefreshTokens = true
      const racing = racingWith(() => other.callConsoleMcpTool(scope, { id, tool: "whoami" }))
      const answer = valueOf(await call(scopeOf({ records: racing }), "mcp-client.call", { id, tool: "whoami" }))
      expect(answer.result).toMatchObject({ content: [{ text: "Lucía", type: "text" }] })
      const stored = (await records.connection("user-1", id))?.oauth?.tokens
      expect(stored).toMatchObject({ access_token: "token-Lucía-kept-2", refresh_token: "refresh-Lucía-1" })
      expect(grants.has(String(stored?.access_token))).toBe(true)
    })

    it("does not bring back the old grant after the other instance signs in as another account and that grant is cleared", async () => {
      const { id, other, racingWith, records, scope, scopeOf } = await signedInRace()
      const racing = racingWith(async () => {
        const started = await other.reconnectConsoleMcp(scope, { id, prompt: "login" })
        grants.set("code-5", "Ana")
        await other.completeConsoleMcp(scope, { code: "code-5", state: new URL(String(started.authorizationUrl)).searchParams.get("state") ?? "" })
        const ana = (await records.connection("user-1", id))?.oauth?.tokens
        grants.delete(String(ana?.access_token))
        refreshTokens.get(String(ana?.refresh_token))!.used = true
        await other.callConsoleMcpTool(scope, { id, tool: "whoami" }).catch((error: unknown) => error)
      })
      const answer = valueOf(await call(scopeOf({ records: racing }), "mcp-client.call", { id, tool: "whoami" }))
      expect(answer.result).toMatchObject({ content: [{ text: "Lucía", type: "text" }] })
      const stored = await records.connection("user-1", id)
      expect(stored?.oauth?.tokens).toBeUndefined()
      expect(stored?.status).toBe("signed-out")
    })
  })

  it("reads all pages in one MCP session, and ends the session after the operation", async () => {
    const { scope } = await database()
    const connection = Object(valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/session-mcp` })).connection)
    expect(sessions.size).toBe(0)
    const tools = valueOf(await call(scope, "mcp-client.items", { id: connection.id, kind: "tools" }))
    expect(fieldList(tools.items, "name")).toEqual(["echo", "whoami"])
    expect(Object.keys(tools)).toEqual(["connection", "items"])
    expect(sessions.size).toBe(0)
    expect(valueOf(await call(scope, "mcp-client.disconnect", { id: connection.id }))).toEqual({ revoked: false, sessionEnded: false })
    expect(sessions.size).toBe(0)
  })

  it("returns all items of a list of 20 pages, and refuses a list of 21 pages instead of a part of it", async () => {
    const { scope } = await database()
    const connection = Object(valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/session-mcp` })).connection)
    toolPages = 20
    const tools = valueOf(await call(scope, "mcp-client.items", { id: connection.id, kind: "tools" }))
    expect(fieldList(tools.items, "name")).toEqual(["echo", "whoami", ...Array.from({ length: 18 }, (_, index) => `tool-${index + 3}`)])
    expect(Object.keys(tools)).toEqual(["connection", "items"])
    toolPages = 21
    expect(await call(scope, "mcp-client.items", { id: connection.id, kind: "tools" })).toEqual({ error: expect.objectContaining({ code: "CONSOLE_MCP_LIST_TOO_LONG", status: 502 }) })
    expect(sessions.size).toBe(0)
    expect(await call(scope, "mcp-client.items", { cursor: "next", id: connection.id, kind: "tools" })).toEqual({ error: expect.objectContaining({ code: "WHOCALLS_INVALID_INPUT", status: 400 }) })
  })

  it("discovers stateless servers and calls a tool with the saved token", async () => {
    const methods: string[] = []
    const { scope } = await database({ fetch: async (input, init) => {
      const request = new Request(input, init)
      const { id, method } = Object(await request.json())
      methods.push(method)
      expect(request.headers.get("authorization")).toBe("Bearer pasted-token")
      expect(request.headers.get("mcp-method")).toBe(method)
      if (method === "prompts/list") return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }, { headers: { "content-type": "Application/JSON; charset=utf-8" }, status: 404 })
      if (method === "resources/list") return Response.json({ error: "not_found" }, { status: 404 })
      if (method === "tools/call") expect(request.headers.get("mcp-name")).toBe("echo")
      const result = method === "server/discover"
        ? { capabilities: { tools: {} }, supportedVersions: ["2026-07-28"], _meta: { "io.modelcontextprotocol/serverInfo": { name: "fixture", version: "1" } } }
        : { content: [{ type: "text", text: "hello" }] }
      return Response.json({ jsonrpc: "2.0", id, result })
    } })
    const connection = Object(valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/mcp`, token: "pasted-token" })).connection)
    expect(connection.server).toMatchObject({ name: "fixture", protocolVersion: "2026-07-28" })
    valueOf(await call(scope, "mcp-client.call", { arguments: { text: "hello" }, id: connection.id, tool: "echo" }))
    expect(methods).toEqual(["server/discover", "server/discover", "tools/call"])
    const resources = await call(scope, "mcp-client.items", { id: connection.id, kind: "resources" })
    expect(resources.error).toMatchObject({ code: "CONSOLE_MCP_UNREACHABLE" })
    const prompts = await call(scope, "mcp-client.items", { id: connection.id, kind: "prompts" })
    expect(valueOf(prompts)).toMatchObject({ connection: { status: "connected" }, items: [] })
  })

  it("opens a new MCP session for each operation, so request ids never repeat in a session", async () => {
    const { scope } = await database()
    const connection = Object(valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/session-mcp` })).connection)
    valueOf(await call(scope, "mcp-client.items", { id: connection.id, kind: "tools" }))
    valueOf(await call(scope, "mcp-client.call", { arguments: { text: "hello" }, id: connection.id, tool: "echo" }))
    expect(initializeRequests).toBe(3)
  })

  it("does not send the token to another origin when the revocation endpoint redirects", async () => {
    requireOAuth = true
    const { scope } = await database()
    const finished = await completeOAuth(scope, "code-3")
    expect(valueOf(await call(scope, "mcp-client.disconnect", { id: finished.id }))).toMatchObject({ revoked: false })
    expect(otherOriginRequests).toBe(0)
  })

  it("calls the scope fetch as a plain function, as the Workers fetch requires", async () => {
    function workersFetch(this: unknown, ...args: Parameters<typeof fetch>): Promise<Response> {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation: function called with incorrect `this` reference.")
      return fetch(...args)
    }
    const { scope } = await database({ fetch: workersFetch })
    const connected = valueOf(await call(scope, "mcp-client.connect", { server: `${origin}/mcp` }))
    expect(connected.connection).toMatchObject({ status: "connected" })
  })

  it("refuses private hosts unless the Console allows them, and refuses unknown operations and bad input", async () => {
    const { scope } = await database({ allowPrivate: false })
    expect((await call(scope, "mcp-client.connect", { server: `${origin}/mcp` })).error).toMatchObject({ code: "CONSOLE_REQUEST_INVALID", status: 400 })
    expect((await call(scope, "mcp-client.connect", { server: "http://example.com/mcp" })).error).toMatchObject({ code: "CONSOLE_REQUEST_INVALID", status: 400 })
    expect((await call(scope, "mcp-client.connect", { server: "https://user:pass@example.com/mcp" })).error).toMatchObject({ code: "CONSOLE_REQUEST_INVALID", status: 400 })
    expect((await call(scope, "mcp-client.connect", {})).error).toMatchObject({ code: "WHOCALLS_INVALID_INPUT", status: 400 })
    expect((await call(scope, "toString", {})).error).toMatchObject({ code: "WHOCALLS_UNKNOWN_OPERATION", status: 404 })
    expect((await call(scope, "mcp-client.list", [])).error).toMatchObject({ code: "WHOCALLS_INVALID_INPUT", status: 400 })
  })
})

describe("the request body of an MCP client call", () => {
  it("reads a body under the limit, and stops reading and cancels a larger one", async () => {
    const { scope } = await database()
    const handler = consoleMcpHandler(scope, consoleExampleOrigin)
    expect(await (await handler.fetch(mcpRequest("mcp-client.list", JSON.stringify({ origin: "ö" })))).json()).toMatchObject({ ok: true, output: { connections: [] } })
    expect(await (await handler.fetch(mcpRequest("mcp-client.list", null))).json()).toMatchObject({ ok: true })
    let pulls = 0
    let cancelled = false
    const endless = new ReadableStream<Uint8Array>({
      cancel() { cancelled = true },
      pull(controller) { pulls++; controller.enqueue(new Uint8Array(1_024)) },
    })
    const tooLarge = await handler.fetch(mcpRequest("mcp-client.list", endless, { duplex: "half" } as RequestInit))
    expect(tooLarge.status).toBe(413)
    expect(await tooLarge.json()).toMatchObject({ failure: { code: "WHOCALLS_BODY_TOO_LARGE" }, ok: false, operation: "mcp-client.list" })
    expect(cancelled).toBe(true)
    expect(pulls).toBeLessThan(consoleMcpMaxRequestBytes / 1_024 + 10)
  })
})

describe("Console MCP wire types", () => {
  it("match the types that the MCP client page of the Console reads", () => {
    expectTypeOf<Awaited<ReturnType<typeof listConsoleMcp>>>().toEqualTypeOf<ConsoleMcpResults["mcp-client.list"]>()
    expectTypeOf<Awaited<ReturnType<typeof connectConsoleMcp>>>().toEqualTypeOf<ConsoleMcpResults["mcp-client.connect"]>()
    expectTypeOf<Awaited<ReturnType<typeof completeConsoleMcp>>>().toEqualTypeOf<ConsoleMcpResults["mcp-client.complete"]>()
  })
})

describe("Console MCP records", () => {
  const base = { auth: "bearer" as const, bearer: "secret-token", createdAt: 1, label: "A", labelled: true, status: "connected" as const, url: "https://mcp.example.com/mcp", userId: "user-1" }

  it("open only with the same secret and in the row they were sealed for", async () => {
    const { client, db, records, rows } = await database()
    await records.save({ ...base, id: "mcp_a" })
    await records.save({ ...base, id: "mcp_b" })
    await expect(records.connection("user-1", "mcp_a")).resolves.toMatchObject({ bearer: "secret-token", id: "mcp_a" })
    await expect(databaseConsoleMcpRecords(db, "t".repeat(64)).connection("user-1", "mcp_a")).resolves.toBeUndefined()
    await client.execute("UPDATE console_mcp_connections SET sealed = (SELECT sealed FROM console_mcp_connections WHERE id = 'mcp_a') WHERE id = 'mcp_b'")
    await expect(records.connection("user-1", "mcp_b")).resolves.toBeUndefined()
    await records.saveClient("issuer\nredirect\nserver", { client_id: "client-1" })
    await expect(records.client("issuer\nredirect\nserver")).resolves.toEqual({ client_id: "client-1" })
    expect(String((await rows("SELECT id FROM console_mcp_clients"))[0]!.id)).toMatch(/^[0-9a-f]{64}$/)
  })

  it("read a malformed sealed value as missing", async () => {
    const { client, records } = await database()
    await records.save({ ...base, id: "mcp_a" })
    await records.save({ ...base, id: "mcp_b" })
    await records.saveClient("server", { client_id: "client-1" })
    await client.execute("UPDATE console_mcp_connections SET sealed = 'v1.AAAAAAAAAAAAAAAA.A' WHERE id = 'mcp_b'")
    await client.execute("UPDATE console_mcp_clients SET sealed = 'v1.AAAAA.AAAA'")
    await expect(records.connection("user-1", "mcp_b")).resolves.toBeUndefined()
    await expect(records.connections("user-1")).resolves.toMatchObject([{ id: "mcp_a" }])
    await expect(records.client("server")).resolves.toBeUndefined()
  })

  it("drop a stale save, and do not bring back a disconnected connection", async () => {
    const { records, rows } = await database()
    await records.save({ ...base, bearer: "old-token", id: "mcp_a" })
    const first = (await records.connection("user-1", "mcp_a"))!
    const stale = (await records.connection("user-1", "mcp_a"))!
    first.bearer = "rotated-token"
    await records.save(first)
    stale.label = "Stale"
    await records.save(stale)
    await expect(records.connection("user-1", "mcp_a")).resolves.toMatchObject({ bearer: "rotated-token", label: "A" })
    await records.remove(first)
    await records.save(first)
    expect(await rows("SELECT id FROM console_mcp_connections")).toHaveLength(0)
  })
})
