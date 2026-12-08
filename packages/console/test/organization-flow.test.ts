import { createHash, randomBytes } from "node:crypto"
import { resolve } from "node:path"

import { createClient } from "@libsql/client"
import { betterAuth } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { organization } from "better-auth/plugins"
import { drizzle } from "drizzle-orm/libsql"
import { migrate } from "drizzle-orm/libsql/migrator"
import { beforeAll, describe, expect, it, vi } from "vitest"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { mcpOAuth, verifyMcpRequest } from "vite-hub/auth/mcp"
import { createMcpHandler } from "@vite-hub/mcp/runtime"
import { consoleOAuthScopes } from "@vite-hub/internal/console-operations"
import { readConsolePublicKeys, verifyConsoleSignature } from "@vite-hub/internal/console-signature"

import { consoleSchema } from "../src/projects.ts"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"

import type { McpOAuthAuth } from "vite-hub/auth/mcp"
import type { McpToolDefinition } from "vite-hub/mcp"
import type { H3Event } from "h3"

const state = vi.hoisted(() => ({ db: undefined as unknown }))
vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: state.db }) }))

const origin = "https://console.example.com"
const resource = `${origin}/mcp/account`
const redirect = "http://127.0.0.1:53682/callback"
const docsUrl = "https://docs.example.com"
const shopUrl = "https://shop.example.com"
const tools = Object.fromEntries(Object.entries(import.meta.glob<McpToolDefinition>("../server/mcp/tools/*.ts", { eager: true, import: "default" }))
  .map(([file, tool]) => [file.replace(/^.*\/(.*)\.ts$/, "$1"), tool]))

let auth: McpOAuthAuth & { handler: (request: Request) => Promise<Response> }
const appKeys = new Map<string, string>()
const appCalls: string[] = []

const post = (path: string, body: unknown, headers: Record<string, string> = {}) => auth.handler(new Request(`${origin}/api/auth${path}`, { body: JSON.stringify(body), headers: { "content-type": "application/json", origin, ...headers }, method: "POST" }))

async function signInAgent(email: string): Promise<string> {
  const registration = await post("/oauth2/register", { client_name: "Claude Code", redirect_uris: [redirect], token_endpoint_auth_method: "none" })
  const { client_id } = await registration.json() as { client_id: string }
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const query = new URLSearchParams({ client_id, code_challenge: challenge, code_challenge_method: "S256", redirect_uri: redirect, resource, response_type: "code", scope: "openid profile email offline_access", state: "s" })
  const login = new URL((await auth.handler(new Request(`${origin}/api/auth/oauth2/authorize?${query}`))).headers.get("location") ?? "", origin)
  const signedIn = await post("/sign-in/email", { email, oauth_query: login.search.slice(1), password: "test-password-123" })
  const consent = new URL((await signedIn.json() as { url: string }).url, origin)
  const cookie = signedIn.headers.getSetCookie().map(value => value.split(";")[0]).join("; ")
  const answer = await post("/oauth2/consent", { accept: true, oauth_query: consent.search.slice(1) }, { cookie })
  const code = new URL((await answer.json() as { url: string }).url).searchParams.get("code") ?? ""
  const token = await auth.handler(new Request(`${origin}/api/auth/oauth2/token`, {
    body: new URLSearchParams({ client_id, code, code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirect, resource }),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    method: "POST",
  }))
  expect(token.status).toBe(200)
  return (await token.json() as { access_token: string }).access_token
}

const server = createMcpHandler({
  name: "ViteHub",
  publicRoute: "/mcp",
  route: "/mcp/account",
  tools,
  verify: async (request) => {
    const [refused, caller] = await verifyMcpRequest(request, { auth })
    return refused ? [refused, undefined] : [undefined, { ...caller, scopes: [...caller.scopes, ...Object.keys(consoleOAuthScopes)] }]
  },
})

interface ToolAnswer { content: Array<{ text: string }>, isError: boolean, structuredContent?: Record<string, unknown> }

async function call(name: string, args: Record<string, unknown>, token: string): Promise<ToolAnswer> {
  const req = new Request(resource, {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/call", params: { arguments: args, name } }),
    headers: { "accept": "application/json, text/event-stream", "authorization": `Bearer ${token}`, "content-type": "application/json", "mcp-protocol-version": "2025-11-25" },
    method: "POST",
  })
  const response = await server({ req, url: new URL(req.url) } as unknown as H3Event)
  expect(response.status, name).toBe(200)
  return (await response.json() as { result: ToolAnswer }).result
}

async function value<T>(name: string, args: Record<string, unknown>, token: string): Promise<T> {
  const result = await call(name, args, token)
  expect(result.isError, `${name}: ${result.content[0]?.text}`).toBe(false)
  return result.structuredContent as T
}

beforeAll(async () => {
  process.env.VITEHUB_CONSOLE_SECRET = "s".repeat(64)
  const db = drizzle({ client: createClient({ url: ":memory:" }) })
  await migrate(db, { migrationsFolder: resolve(import.meta.dirname, "../server/databases/default/migrations") })
  state.db = db
  auth = betterAuth({
    baseURL: origin,
    database: drizzleAdapter(db, { provider: "sqlite", schema: { ...authSqliteSchema, ...consoleSchema } }),
    emailAndPassword: { enabled: true },
    plugins: [organization({ creatorRole: "owner" }), ...mcpOAuth({ loginPage: "/oauth", resource })],
    secret: "test-secret-at-least-32-bytes-long",
  }) as unknown as typeof auth
  const ids: Record<string, string> = {}
  for (const name of ["ada", "grace"]) {
    const response = await post("/sign-up/email", { email: `${name}@example.com`, name, password: "test-password-123" })
    ids[name] = (await response.json() as { user: { id: string } }).user.id
  }
  await db.update(authSqliteSchema.user).set({ emailVerified: true })
  await db.insert(authSqliteSchema.organization).values({ createdAt: new Date(), id: "team-ada", name: "Ada", slug: "ada" })
  await db.insert(authSqliteSchema.member).values({ createdAt: new Date(), id: "m-ada", organizationId: "team-ada", role: "owner", userId: ids.ada! })

  vi.stubGlobal("fetch", vi.fn(async (target: Request | string | URL, init?: RequestInit) => {
    const url = new URL(String(target))
    const variable = appKeys.get(url.origin)
    if (!variable) throw new Error(`Unexpected request to ${url.href}`)
    const body: unknown = JSON.parse(init?.body instanceof ArrayBuffer ? new TextDecoder().decode(init.body) : String(init?.body ?? "{}"))
    const [name, publicKey] = variable.split("=")
    const keys = readConsolePublicKeys({ [name!]: publicKey })
    const headers = new Headers(init?.headers)
    const verified = keys instanceof Map ? await verifyConsoleSignature({ headers, keys, method: "POST", origin: url.origin, url: url.href }) : keys
    if (!("caller" in verified)) return Response.json({ code: verified.code, message: verified.message, ok: false, status: 401 }, { status: 401 })
    const { operation } = operationRpcRequest(body)
    appCalls.push(`${url.origin} ${operation}`)
    if (operation === "project.get") return operationRpcResponse(body, { ok: true, value: { name: "probe", operations: ["kv.list"], protocol: 1, sections: ["kv"], vitehub: "0.0.1" } })
    return operationRpcResponse(body, { ok: true, value: { keys: [] } })
  }))
})

describe("an organization with per-member app access, from the account MCP only", () => {
  it("makes a team, moves two apps into it, and invites a person who reaches one app only", async () => {
    const ada = await signInAgent("ada@example.com")
    const grace = await signInAgent("grace@example.com")

    const { team } = await value<{ team: { id: string } }>("create_team", { name: "Studio" }, ada)
    const apps: Record<string, string> = {}
    for (const [label, url] of [["Docs", docsUrl], ["Shop", shopUrl]] as const) {
      const linked = await value<{ app: { id: string }, variable: string }>("link_app", { label, url }, ada)
      appKeys.set(url, linked.variable)
      apps[label] = linked.app.id
    }
    for (const id of Object.values(apps)) {
      expect(await value("move_app", { confirm: true, id, to: team.id }, ada)).toMatchObject({ app: { id }, to: { id: team.id } })
    }
    expect(await value("list_apps", { team: "team-ada" }, ada)).toMatchObject({ apps: [] })

    const invited = await value<{ invitation: { id: string, projectIds: string[] | null } }>("invite_member", { email: "grace@example.com", projectIds: [apps.Docs], team: team.id }, ada)
    expect(invited.invitation.projectIds).toEqual([apps.Docs])
    expect(await value("list_my_invitations", {}, grace)).toMatchObject({ invitations: [{ id: invited.invitation.id, teamId: team.id }] })
    expect(await value("accept_invitation", { id: invited.invitation.id }, grace)).toMatchObject({ member: { projectIds: [apps.Docs], role: "member" }, team: { id: team.id } })

    const visible = await value<{ apps: Array<{ id: string }> }>("list_apps", { team: team.id }, grace)
    expect(visible.apps.map(app => app.id)).toEqual([apps.Docs])
    expect(await value("check_app", { id: apps.Docs, team: team.id }, grace)).toMatchObject({ linked: true, status: 200 })
    expect(await value("read_operation", { id: apps.Docs, operation: "kv.list", team: team.id }, grace)).toMatchObject({ keys: [] })

    appCalls.length = 0
    const checked = await call("check_app", { id: apps.Shop, team: team.id }, grace)
    expect(checked).toMatchObject({ content: [{ text: expect.stringContaining("CONSOLE_PROJECT_NOT_FOUND") }], isError: true })
    const read = await call("read_operation", { id: apps.Shop, operation: "kv.list", team: team.id }, grace)
    expect(read).toMatchObject({ content: [{ text: expect.stringContaining("CONSOLE_PROJECT_NOT_FOUND") }], isError: true })
    expect(appCalls).toEqual([])

    const { members } = await value<{ members: Array<{ email: string | null, projectIds: string[] | null, role: string }> }>("list_members", { team: team.id }, ada)
    expect(members).toEqual(expect.arrayContaining([
      expect.objectContaining({ email: "ada@example.com", projectIds: null, role: "owner" }),
      expect.objectContaining({ email: "grace@example.com", projectIds: [apps.Docs], role: "member" }),
    ]))
    expect(await value<{ apps: unknown[] }>("list_apps", { team: team.id }, ada)).toMatchObject({ apps: expect.arrayContaining([expect.objectContaining({ id: apps.Shop })]) })
  })
})
