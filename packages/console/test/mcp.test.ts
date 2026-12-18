import { createHash, randomBytes } from "node:crypto"
import { resolve } from "node:path"

import { createClient } from "@libsql/client"
import { betterAuth } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { organization } from "better-auth/plugins"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { migrate as migrateDatabase } from "drizzle-orm/libsql/migrator"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { mcpOAuth, serveMcpOAuthDiscovery, verifyMcpRequest } from "vite-hub/auth/mcp"
import { createMcpHandler } from "@vite-hub/mcp/runtime"
import { consoleOAuthScopes, consoleOperations, defineConsoleOperation, teamsList } from "@vite-hub/internal/console-operations"
import { readConsolePublicKeys, verifyConsoleSignature } from "@vite-hub/internal/console-signature"

import { authorizeHostedComments, handleHostedCommentsApi, redeemHostedComments } from "../src/hosted-comments.ts"
import { setMemberApps } from "../src/member-apps.ts"
import { consoleSchema, createConsoleProjectStore } from "../src/projects.ts"
import { consoleMcpInstructions } from "../src/mcp-instructions.ts"
import { consoleMcpTool } from "../server/utils/mcp.ts"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"

import type { ConsoleCaller } from "@vite-hub/internal/console-signature"
import type { McpOAuthAuth } from "vite-hub/auth/mcp"
import type { McpVerifyResult } from "@vite-hub/mcp/runtime"
import type { McpToolDefinition } from "vite-hub/mcp"
import type { H3Event } from "h3"

const state = vi.hoisted(() => ({ db: undefined as unknown }))
vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: state.db }) }))

const origin = "https://console.example.com"
const resource = `${origin}/mcp/account`
const redirect = "http://127.0.0.1:53682/callback"
const appUrl = "https://app.example.com"
const secret = "s".repeat(64)
const schema = { ...authSqliteSchema, ...consoleSchema }

const docsAndPassthroughTools = ["get-page", "list-pages", "list_operations", "read_operation", "run_destructive_operation", "run_operation"]
const tools = Object.fromEntries(Object.entries(import.meta.glob<McpToolDefinition>("../server/mcp/tools/*.ts", { eager: true, import: "default" }))
  .map(([file, tool]) => [file.replace(/^.*\/(.*)\.ts$/, "$1"), tool]))

const upstreamTools = [
  { name: "get-page", inputSchema: { type: "object", properties: { path: { type: "string", description: "Page path from list-pages, such as /docs/getting-started" } }, required: ["path"] } },
  {
    name: "list-pages",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 200, description: "Words to look for, such as \"rate limit\" or an error code. The best matches come first." },
        offset: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: "Pages to skip, for the pages after the first call. Defaults to 0." },
      },
    },
  },
]

let auth: McpOAuthAuth & { handler: (request: Request) => Promise<Response> }
let teamId = ""
let tokens: Record<"ada" | "bob", string>
const appCalls: Array<{ caller: ConsoleCaller, headers: Headers, input: unknown, operation: string }> = []
let linkVariable = ""

async function migrate() {
  const client = createClient({ url: ":memory:" })
  const folder = resolve(import.meta.dirname, "../server/databases/default/migrations")
  const db = drizzle({ client })
  await migrateDatabase(db, { migrationsFolder: folder })
  return db
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) => auth.handler(new Request(`${origin}/api/auth${path}`, { body: JSON.stringify(body), headers: { "content-type": "application/json", origin, ...headers }, method: "POST" }))

async function signInAgent(email: string): Promise<string> {
  const registration = await post("/oauth2/register", { client_name: "Claude Code", redirect_uris: [redirect], token_endpoint_auth_method: "none" })
  const { client_id } = await registration.json() as { client_id: string }
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const query = new URLSearchParams({ client_id, code_challenge: challenge, code_challenge_method: "S256", redirect_uri: redirect, resource, response_type: "code", scope: "openid profile email offline_access", state: "s" })
  const login = new URL((await auth.handler(new Request(`${origin}/api/auth/oauth2/authorize?${query}`))).headers.get("location") ?? "", origin)
  expect(login.pathname).toBe("/oauth")
  const signedIn = await post("/sign-in/email", { email, oauth_query: login.search.slice(1), password: "test-password-123" })
  const consent = new URL((await signedIn.json() as { url: string }).url, origin)
  expect(consent.pathname).toBe("/oauth")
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

beforeAll(async () => {
  process.env.VITEHUB_CONSOLE_SECRET = secret
  const db = await migrate()
  state.db = db
  const instance = betterAuth({
    baseURL: origin,
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    emailAndPassword: { enabled: true },
    plugins: [organization({ creatorRole: "owner" }), ...mcpOAuth({ loginPage: "/oauth", resource })],
    secret: "test-secret-at-least-32-bytes-long",
  })
  auth = instance as unknown as typeof auth
  const ids: Record<string, string> = {}
  for (const name of ["ada", "bob"]) {
    const response = await post("/sign-up/email", { email: `${name}@example.com`, name, password: "test-password-123" })
    ids[name] = (await response.json() as { user: { id: string } }).user.id
  }
  teamId = "team-acme"
  const now = new Date()
  await db.insert(authSqliteSchema.organization).values({ createdAt: now, id: teamId, name: "Acme", slug: "acme" })
  await db.insert(authSqliteSchema.member).values([
    { createdAt: now, id: "m-ada", organizationId: teamId, role: "owner", userId: ids.ada! },
    { createdAt: now, id: "m-bob", organizationId: teamId, role: "member", userId: ids.bob! },
  ])
  await setMemberApps(db, "m-bob", "write")
  tokens = { ada: await signInAgent("ada@example.com"), bob: await signInAgent("bob@example.com") }

  vi.stubGlobal("fetch", vi.fn(async (target: Request | string | URL, init?: RequestInit) => {
    const url = String(target)
    const body = init?.body instanceof ArrayBuffer ? new TextDecoder().decode(init.body) : String(init?.body ?? "")
    if (url === "https://vitehub.dev/mcp") {
      const params = Reflect.get(Object(JSON.parse(body)), "params") as { name: string, arguments: Record<string, unknown> }
      const result = { content: [{ text: `# ${params.name} ${JSON.stringify(params.arguments)}`, type: "text" }], isError: false }
      return new Response(`event: message\ndata: ${JSON.stringify({ id: 1, jsonrpc: "2.0", result })}\n\n`, { headers: { "content-type": "text/event-stream" } })
    }
    const headers = new Headers(init?.headers)
    const [name, value] = linkVariable.split("=")
    const keys = readConsolePublicKeys({ [name!]: value })
    const verified = keys instanceof Map ? await verifyConsoleSignature({ headers, keys, method: "POST", origin: appUrl, url }) : keys
    const answer = (result: Parameters<typeof operationRpcResponse>[1]) => operationRpcResponse(target, result)
    if (!("caller" in verified)) return Response.json({ code: verified.code, message: verified.message, ok: false, status: 401 }, { status: 401 })
    const { input, operation } = operationRpcRequest(target, body)
    expect(url).toBe(`${appUrl}/_vitehub/rpc/${operation}`)
    appCalls.push({ caller: verified.caller, headers, input, operation })
    const mcp = verified.caller.via === "console" && verified.caller.surface === "mcp"
    const confirmed = verified.caller.via === "console" && verified.caller.confirmed === true
    const readOnly = verified.caller.via === "console" && verified.caller.readOnly === true
    if (operation === "project.get") return answer({ ok: true, output: { name: "probe", operations: ["kv.list", "kv.del", "content.save"], protocol: 1, sections: ["kv", "content"], vitehub: "0.0.1", ...(mcp ? { reference: operationReference } : {}) } })
    if (readOnly && !["kv.list", "webhooks.subscriptions", "webhooks.subscription-deliveries"].includes(operation) && !(operation === "content.publish" && Reflect.get(Object(input), "dryRun") === true)) return answer({ failure: { code: "WHOCALLS_READ_ONLY", status: 403, why: `${operation} is a write operation and this call is read-only.` }, ok: false })
    if (mcp && operation === "documents.action") return answer({ failure: { code: "CONSOLE_ACCESS_DENIED", status: 403, why: "documents.action is not open to MCP clients. Use it from the Console." }, ok: false })
    if (mcp && operation === "content.save" && Reflect.get(Object(input), "ifDigest") === undefined) return answer({ failure: { code: "CONTENT_R0009", status: 400, why: "content.save requires ifDigest on MCP calls." }, ok: false })
    if (mcp && operation === "kv.del" && !confirmed) return answer({ failure: { code: "INTERNAL_R0026", status: 409, why: "Confirm the change." }, ok: false })
    return answer({ ok: true, output: { deleted: 1 } })
  }))
})

const operationReference = [
  { description: "List the keys.", input: { properties: { prefix: { type: "string" } }, type: "object" }, kind: "read", name: "kv.list" },
  { description: "Delete a key.", input: { properties: { key: { type: "string" } }, required: ["key"], type: "object" }, kind: "destructive", name: "kv.del" },
]

afterAll(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  appCalls.length = 0
})

const accountServer = createMcpHandler({ name: "ViteHub", publicRoute: "/mcp", route: "/mcp/account", tools, verify: request => verifyMcpRequest(request, { auth }) })
const publicServer = createMcpHandler({ instructions: consoleMcpInstructions, name: "ViteHub", publicRoute: "/mcp", route: "/mcp", tools: Object.fromEntries(Object.entries(tools).filter(([, tool]) => tool.access === "public")) })

interface Answer {
  result: { content: Array<{ text: string }>, instructions?: string, isError: boolean, structuredContent?: Record<string, unknown>, tools: Array<{ annotations?: Record<string, boolean>, name: string, inputSchema: Record<string, unknown> }> }
}

async function rpc(server: typeof publicServer, path: string, method: string, params?: unknown, token?: string) {
  const req = new Request(`${origin}${path}`, {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, ...(params ? { params } : {}) }),
    headers: { "accept": "application/json, text/event-stream", "content-type": "application/json", "mcp-protocol-version": "2025-11-25", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    method: "POST",
  })
  const response = await server({ req, url: new URL(req.url) } as unknown as H3Event)
  return { response, body: response.status === 200 ? await response.json() as Answer : undefined }
}

const call = (name: string, args: Record<string, unknown>, token: string) => rpc(accountServer, "/mcp/account", "tools/call", { arguments: args, name }, token)

async function deleteApp(id: string) {
  const store = createConsoleProjectStore(state.db as Awaited<ReturnType<typeof migrate>>, secret, teamId)
  await store.archive(id, "test")
  await store.purge(id)
}

describe("ViteHub MCP at /mcp", () => {
  it("directs agents to the account endpoint for whoami", async () => {
    const { body } = await rpc(publicServer, "/mcp", "initialize", { capabilities: {}, clientInfo: { name: "test", version: "1" }, protocolVersion: "2025-11-25" })
    expect(body?.result.instructions).toContain("For `whoami`, connect to `/mcp/account` instead of `/mcp`.")
  })

  it("lists only the docs tools to anyone, with the names and input schemas of vitehub.dev/mcp", async () => {
    const { body, response } = await rpc(publicServer, "/mcp", "tools/list")
    expect(response.headers.has("www-authenticate")).toBe(false)
    const listed = body!.result.tools
    expect(listed.map(tool => tool.name).sort()).toEqual(["get-page", "list-pages"])
    for (const upstream of upstreamTools) {
      const ours = listed.find(tool => tool.name === upstream.name)!
      expect(ours.inputSchema).toMatchObject({ type: "object", ...(upstream.inputSchema.required ? { required: upstream.inputSchema.required } : {}) })
      expect(ours.inputSchema.properties ?? {}).toEqual(upstream.inputSchema.properties)
    }
  })

  it("forwards a docs tool call to vitehub.dev/mcp", async () => {
    const { body } = await rpc(publicServer, "/mcp", "tools/call", { arguments: { path: "/docs/kv" }, name: "get-page" })
    expect(body!.result).toEqual({ content: [{ text: "# get-page {\"path\":\"/docs/kv\"}", type: "text" }], isError: false })
    const listed = await rpc(publicServer, "/mcp", "tools/call", { arguments: { query: "rate limit" }, name: "list-pages" })
    expect(listed.body!.result).toEqual({ content: [{ text: "# list-pages {\"query\":\"rate limit\"}", type: "text" }], isError: false })
  })

  it("advertises OAuth metadata for /mcp/account only", async () => {
    const discovery = (path: string) => serveMcpOAuthDiscovery(new Request(`${origin}${path}`), { auth })
    expect(await discovery("/.well-known/oauth-protected-resource/mcp")).toBeUndefined()
    const metadata = await discovery("/.well-known/oauth-protected-resource/mcp/account")
    expect(await metadata?.json()).toMatchObject({ authorization_servers: [`${origin}/api/auth`], resource })
  })
})

describe("ViteHub MCP at /mcp/account", () => {
  it("caps the full JSON-RPC request for media uploads at 2 MiB", async () => {
    const upload = (bytes: number) => call("run_destructive_operation", {
      confirm: true,
      id: "unused-app-id",
      input: { files: [{ data: Buffer.alloc(bytes).toString("base64"), filename: "cover.jpg" }], section: "content" },
      operation: "media.upload",
    }, tokens.bob)

    const accepted = await upload(1024 * 1024)
    expect(accepted.response.status).toBe(200)
    expect(accepted.body!.result).toMatchObject({ content: [{ text: expect.stringContaining("CONSOLE_PROJECT_NOT_FOUND") }], isError: true })

    const rejected = await upload(1536 * 1024)
    expect(rejected.response.status).toBe(413)
    await expect(rejected.response.text()).resolves.toContain("2097152 bytes")
  })

  it("answers 401 with the resource metadata without a token", async () => {
    const { response } = await rpc(accountServer, "/mcp/account", "tools/list")
    expect(response.status).toBe(401)
    expect(response.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/account"`)
  })

  it("lists the docs tools and the account tools to a signed-in member", async () => {
    const { body } = await rpc(accountServer, "/mcp/account", "tools/list", undefined, tokens.bob)
    const contractTools = consoleOperations.flatMap(operation => operation.mcp && "tool" in operation.mcp && !operation.oauthScope ? [operation.mcp.tool] : [])
    expect(body!.result.tools.map(tool => tool.name).sort()).toEqual([...contractTools, ...docsAndPassthroughTools].sort())
    expect(body!.result.tools.map(tool => tool.name)).not.toContain("create_site_phone_link")
    const annotations = Object.fromEntries(body!.result.tools.map(tool => [tool.name, tool.annotations]))
    expect(annotations.read_operation).toMatchObject({ destructiveHint: false, readOnlyHint: true })
    expect(annotations.run_operation).toMatchObject({ destructiveHint: false, readOnlyHint: false })
    expect(annotations.run_destructive_operation).toMatchObject({ destructiveHint: true, readOnlyHint: false })
    for (const name of ["check_app", "get-page", "list-pages", "list_apps", "list_invitations", "list_members", "list_my_invitations", "list_operations", "list_teams", "whoami"]) expect(annotations[name]).toMatchObject({ readOnlyHint: true })
    const { body: apps } = await call("list_apps", {}, tokens.bob)
    expect(apps!.result.structuredContent).toEqual({ apps: [], team: { id: teamId, name: "Acme", role: "member" } })
  })

  it("lets owners and admins link an app, move it to Trash, and restore it, as the Console does", async () => {
    const denied = await call("link_app", { url: appUrl }, tokens.bob)
    expect(denied.body!.result).toMatchObject({ content: [{ text: "CONSOLE_PROJECT_FORBIDDEN: Only owners and admins of the team link projects." }], isError: true })

    const { body } = await call("link_app", { label: "Probe", url: appUrl }, tokens.ada)
    const linked = body!.result.structuredContent as { app: { id: string, keyVariable: string, publicKey: string }, next: string, variable: string }
    expect(linked.variable).toBe(`${linked.app.keyVariable}=${linked.app.publicKey}`)
    expect(linked.variable).toMatch(/^VITEHUB_CONSOLE_KEY_CONSOLE_[0-9A-F]{8}=[\w-]{43}$/)
    expect(linked.next).toContain("owner or admin of the same team in this Console")
    const { id } = linked.app

    const kept = await call("archive_app", { id }, tokens.bob)
    expect(kept.body!.result).toMatchObject({ content: [{ text: "CONSOLE_PROJECT_FORBIDDEN: Only owners and admins of the team move projects to Trash." }], isError: true })
    expect((await call("list_apps", {}, tokens.ada)).body!.result.structuredContent).toMatchObject({ apps: [{ id }] })
    const archived = await call("archive_app", { id }, tokens.ada)
    expect(archived.body!.result.structuredContent).toMatchObject({ app: { id }, archived: id, next: expect.stringContaining("restore it") })
    expect((await call("list_apps", {}, tokens.ada)).body!.result.structuredContent).toMatchObject({ apps: [] })
    for (const name of ["check_app", "list_operations"]) expect((await call(name, { id }, tokens.ada)).body!.result, name).toMatchObject({ content: [{ text: expect.stringContaining("CONSOLE_PROJECT_NOT_FOUND") }], isError: true })
    expect((await call("read_operation", { id, operation: "kv.list" }, tokens.ada)).body!.result.isError).toBe(true)
    expect(appCalls).toEqual([])
    expect((await call("link_app", { url: appUrl }, tokens.ada)).body!.result).toMatchObject({ content: [{ text: expect.stringContaining("CONSOLE_PROJECT_IN_TRASH") }], isError: true })

    expect((await call("list_trash", {}, tokens.bob)).body!.result.structuredContent).toEqual({ items: [] })
    expect((await call("list_trash", {}, tokens.ada)).body!.result.structuredContent).toMatchObject({ items: [{ archivedBy: { name: "ada" }, id, kind: "app", name: "Probe", url: appUrl }] })
    const refused = await call("restore_from_trash", { id, kind: "app" }, tokens.bob)
    expect(refused.body!.result).toMatchObject({ content: [{ text: expect.stringContaining("CONSOLE_PROJECT_FORBIDDEN") }], isError: true })
    const restored = await call("restore_from_trash", { id, kind: "app" }, tokens.ada)
    expect(restored.body!.result.structuredContent).toMatchObject({ restored: { id, kind: "app" } })
    const again = (await call("link_app", { url: appUrl }, tokens.ada)).body!.result.structuredContent as typeof linked
    expect(again.app).toMatchObject({ id, publicKey: linked.app.publicKey })
    await deleteApp(id)
    expect((await call("list_trash", {}, tokens.ada)).body!.result.structuredContent).toEqual({ items: [] })
  })

  it.each([
    ["http://localhost:4742", "CONSOLE_PROJECT_URL_PRIVATE: localhost is a private address.", "Link a public https:// URL"],
    ["ftp://app.example.com", "CONSOLE_PROJECT_URL_INVALID: \"ftp://app.example.com\" is not a project URL.", "Use the https:// URL of the app"],
  ])("includes the reason and fix when link_app rejects %s", async (url, reason, fix) => {
    const { body } = await call("link_app", { url }, tokens.ada)
    expect(body!.result).toMatchObject({ isError: true })
    const text = body!.result.content[0]?.text
    expect(text).toContain(reason)
    expect(text).toContain(`Fix: ${fix}`)
  })

  it("registers a site for Hosted Comments with kind: \"site\"", async () => {
    const { body } = await call("link_app", { kind: "site", url: "https://docs.example.com" }, tokens.ada)
    const site = body!.result.structuredContent as { app: { id: string }, script: string }
    expect(site.app).toMatchObject({ keyVariable: null, publicKey: null })
    expect(site.script).toBe(`<script type="module" src="${origin}/hosted-comments.js" data-vitehub-comments="${site.app.id}"></script>`)
    await deleteApp(site.app.id)
  })

  it("reads and resolves the Hosted Comments of a site with the comment operations of an app", async () => {
    const { body } = await call("link_app", { kind: "site", url: "https://docs.example.com" }, tokens.ada)
    const { id } = (body!.result.structuredContent as { app: { id: string } }).app
    try {
      const db = state.db as Awaited<ReturnType<typeof migrate>>
      const [bob] = await db.select().from(authSqliteSchema.user).where(eq(authSqliteSchema.user.email, "bob@example.com"))
      const verifier = randomBytes(32).toString("base64url")
      const challenge = createHash("sha256").update(verifier).digest("base64url")
      const authorized = await authorizeHostedComments(new Request(`${origin}/comments/${id}/authorize?challenge=${challenge}`), { db, userId: bob!.id })
      const code = new URL(authorized.headers.get("location")!).hash.replace(/^#vhc=/, "")
      const embed = { "content-type": "application/json", "origin": origin, "sec-fetch-site": "same-origin" }
      const redeemed = await redeemHostedComments(new Request(`${origin}/comments/${id}/redeem`, { body: JSON.stringify({ code, verifier }), headers: embed, method: "POST" }), { db })
      const { token } = await redeemed.json() as { token: string }
      const created = await handleHostedCommentsApi(new Request(`${origin}/comments/${id}/api/threads`, { body: JSON.stringify({ anchor: { kind: "page" }, body: "Typo here", page: "/guide" }), headers: { ...embed, authorization: `Bearer ${token}` }, method: "POST" }), { db })
      const { data: thread } = await created.json() as { data: { id: string } }
      const reply = await handleHostedCommentsApi(new Request(`${origin}/comments/${id}/api/threads/${thread.id}/comments`, { body: JSON.stringify({ body: "In the heading" }), headers: { ...embed, authorization: `Bearer ${token}` }, method: "POST" }), { db })
      expect(reply.status).toBe(200)

      const threads = await call("read_operation", { id, operation: "comments.threads" }, tokens.bob)
      expect(threads.body!.result).toMatchObject({ isError: false, structuredContent: { status: "open", threads: [{ id: thread.id, page: "/guide", comment: "Typo here", author: "bob" }] } })
      const full = await call("read_operation", { id, input: { threadId: thread.id }, operation: "comments.get" }, tokens.bob)
      expect(full.body!.result).toMatchObject({ isError: false, structuredContent: { id: thread.id, status: "open", messages: [{ body: "Typo here" }, { body: "In the heading" }] } })
      const listed = (await call("list_operations", { id }, tokens.bob)).body!.result.structuredContent as { operations: Array<{ name: string }> }
      expect(listed.operations.map(operation => operation.name)).toEqual(["comments.threads", "comments.get", "comments.reply", "comments.resolve", "comments.reopen"])
      const readOnly = await call("read_operation", { id, input: { threadId: thread.id, reply: "Fixed" }, operation: "comments.resolve" }, tokens.bob)
      expect(readOnly.body!.result).toMatchObject({ content: [{ text: "comments.resolve changes data, and read_operation runs only reads and dry runs. Use run_operation." }], isError: true })
      const resolved = await call("run_operation", { id, input: { threads: [{ threadId: thread.id, reply: "Fixed in abc123" }] }, operation: "comments.resolve" }, tokens.ada)
      expect(resolved.body!.result.isError).toBe(false)
      expect(JSON.parse(resolved.body!.result.content[0]!.text)).toMatchObject([{ id: thread.id, status: "resolved", messages: [{ body: "Typo here" }, { body: "In the heading" }, { body: "Fixed in abc123", author: { name: "ada" } }] }])
      expect((await call("run_operation", { id, input: { threadId: thread.id }, operation: "comments.reopen" }, tokens.ada)).body!.result).toMatchObject({ content: [{ text: expect.stringContaining("run_destructive_operation with confirm: true") }], isError: true })
      const reopened = await call("run_destructive_operation", { confirm: true, id, input: { threadId: thread.id }, operation: "comments.reopen" }, tokens.ada)
      expect(reopened.body!.result).toMatchObject({ isError: false, structuredContent: { id: thread.id, status: "open" } })
      const replied = await call("run_operation", { id, input: { threadId: thread.id, body: "Which word?" }, operation: "comments.reply" }, tokens.bob)
      expect(replied.body!.result).toMatchObject({ isError: false, structuredContent: { id: thread.id } })
      const unsupported = await call("read_operation", { id, operation: "kv.list" }, tokens.bob)
      expect(unsupported.body!.result).toMatchObject({ content: [{ text: expect.stringContaining("CONSOLE_SITE_OPERATION_UNSUPPORTED") }], isError: true })
      expect(appCalls).toEqual([])
    }
    finally {
      await deleteApp(id)
    }
  })

  it("signs operations for the person as the mcp surface, and keeps the app's MCP rules", async () => {
    const { body } = await call("link_app", { url: appUrl }, tokens.ada)
    const { app, variable } = body!.result.structuredContent as { app: { id: string }, variable: string }
    const { id } = app
    linkVariable = variable

    expect((await call("check_app", { id }, tokens.bob)).body!.result.structuredContent).toMatchObject({ linked: true, status: 200 })
    const listed = (await call("list_operations", { id }, tokens.bob)).body!.result.structuredContent
    expect(listed).toMatchObject({ name: "probe", operations: operationReference, sections: ["kv", "content"] })
    expect(listed).not.toHaveProperty("reference")

    const beforeWrites = appCalls.length
    for (const operation of ["kv.del", "kv.set", "blob.put", "content.advance", "content.publish", "content.remove", "content.restore"]) {
      const refused = await call("run_operation", { confirm: true, id, operation }, tokens.bob)
      expect(refused.body!.result).toMatchObject({ content: [{ text: expect.stringContaining("run_destructive_operation with confirm: true") }], isError: true })
    }
    for (const args of [{}, { confirm: false }]) {
      const refused = await call("run_destructive_operation", { ...args, id, operation: "kv.del" }, tokens.bob)
      expect(refused.body!.result).toMatchObject({ content: [{ text: expect.stringContaining("confirm") }], isError: true })
    }
    expect(appCalls).toHaveLength(beforeWrites)

    for (const operation of ["comments.reply", "comments.resolve"]) {
      const result = await call("run_operation", { id, operation }, tokens.bob)
      expect(result.body!.result.isError).toBe(false)
    }
    const unconfirmedSaveReachesTheApp = await call("run_operation", { id, input: { collection: "posts", id: "hello", text: "# Hi" }, operation: "content.save" }, tokens.bob)
    expect(unconfirmedSaveReachesTheApp.body!.result).toMatchObject({ content: [{ text: expect.stringContaining("CONTENT_R0009") }], isError: true })
    const saveDraft = { id, input: { collection: "posts", id: "hello", text: "# Hi", ifDigest: null }, operation: "content.save" }
    expect((await call("run_operation", saveDraft, tokens.bob)).body!.result.isError).toBe(false)
    const confirmed = await call("run_destructive_operation", { confirm: true, id, input: { key: "a" }, operation: "kv.del" }, tokens.bob)
    expect(confirmed.body!.result).toMatchObject({ isError: false, structuredContent: { deleted: 1 } })
    const set = await call("run_destructive_operation", { confirm: true, id, input: { key: "a", value: 1 }, operation: "kv.set" }, tokens.bob)
    expect(set.body!.result.isError).toBe(false)

    const hidden = await call("run_destructive_operation", { confirm: true, id, input: { action: "remove", body: {}, section: "content" }, operation: "documents.action" }, tokens.bob)
    expect(hidden.body!.result).toMatchObject({ content: [{ text: expect.stringContaining("CONSOLE_ACCESS_DENIED: documents.action is not open to MCP clients") }], isError: true })
    const save = await call("run_destructive_operation", { confirm: true, id, input: { collection: "posts", id: "hello", text: "# Hi" }, operation: "content.save" }, tokens.bob)
    expect(save.body!.result).toMatchObject({ content: [{ text: expect.stringContaining("CONTENT_R0009") }], isError: true })


    for (const { caller, headers } of appCalls) {
      expect(headers.has("authorization")).toBe(false)
      expect(headers.has("x-vitehub-surface")).toBe(false)
      expect(caller).toMatchObject({ team: { id: teamId, role: "member" }, user: { email: "bob@example.com" }, via: "console" })
    }
    const runs = appCalls.filter(entry => entry.operation !== "project.get")
    expect(runs.map(entry => entry.caller.via === "console" && [entry.operation, entry.caller.surface, entry.caller.confirmed])).toEqual([
      ["comments.reply", "mcp", undefined],
      ["comments.resolve", "mcp", undefined],
      ["content.save", "mcp", undefined],
      ["content.save", "mcp", undefined],
      ["kv.del", "mcp", true],
      ["kv.set", "mcp", true],
      ["documents.action", "mcp", true],
      ["content.save", "mcp", true],
    ])
    expect(appCalls.filter(entry => entry.operation === "project.get").map(entry => entry.caller.via === "console" && entry.caller.surface)).toEqual(["mcp", "mcp"])
  })

  it("runs reads and dry runs signed read-only, and routes changes to the right tool", async () => {
    const apps = (await call("list_apps", {}, tokens.bob)).body!.result.structuredContent as { apps: Array<{ id: string }> }
    const id = apps.apps[0]!.id
    const read = await call("read_operation", { id, input: { prefix: "a" }, operation: "kv.list" }, tokens.bob)
    expect(read.body!.result).toMatchObject({ isError: false, structuredContent: { deleted: 1 } })
    const dryRun = await call("read_operation", { id, input: { dryRun: true }, operation: "content.publish" }, tokens.bob)
    expect(dryRun.body!.result.isError).toBe(false)
    const write = await call("read_operation", { id, input: { key: "a" }, operation: "kv.del" }, tokens.bob)
    expect(write.body!.result).toMatchObject({ content: [{ text: expect.stringContaining("run_destructive_operation with confirm: true") }], isError: true })
    const reply = await call("read_operation", { id, operation: "comments.reply" }, tokens.bob)
    expect(reply.body!.result).toMatchObject({ content: [{ text: expect.stringContaining("Use run_operation") }], isError: true })
    expect(appCalls.map(entry => entry.caller.via === "console" && [entry.operation, entry.caller.surface, entry.caller.readOnly, entry.caller.confirmed])).toEqual([
      ["kv.list", "mcp", true, undefined],
      ["content.publish", "mcp", true, undefined],
      ["kv.del", "mcp", true, undefined],
      ["comments.reply", "mcp", true, undefined],
    ])
  })

  it("signs the subscription operations of an app as the person: reads read-only, changes only with confirm", async () => {
    const apps = (await call("list_apps", {}, tokens.bob)).body!.result.structuredContent as { apps: Array<{ id: string }> }
    const id = apps.apps[0]!.id
    for (const [operation, input] of [["webhooks.subscriptions", {}], ["webhooks.subscription-deliveries", { id: "whe_1" }]] as const) {
      expect((await call("read_operation", { id, input, operation }, tokens.bob)).body!.result.isError).toBe(false)
    }
    const changes = [
      ["webhooks.subscription-create", { name: "Guide", url: "https://hooks.example.com/a", events: ["comments.comment"] }],
      ["webhooks.subscription-update", { id: "whe_1", rotateSecret: true }],
      ["webhooks.subscription-test", { id: "whe_1" }],
      ["webhooks.subscription-activate", { id: "whe_1" }],
      ["webhooks.subscription-pause", { id: "whe_1" }],
      ["webhooks.subscription-resume", { id: "whe_1" }],
      ["webhooks.subscription-delete", { id: "whe_1" }],
    ] as const
    const reads = appCalls.length
    for (const [operation, input] of changes) {
      for (const tool of ["read_operation", "run_operation"]) expect((await call(tool, { id, input, operation }, tokens.bob)).body!.result).toMatchObject({ content: [{ text: expect.stringContaining("run_destructive_operation with confirm: true") }], isError: true })
      expect((await call("run_destructive_operation", { id, input, operation }, tokens.bob)).body!.result).toMatchObject({ content: [{ text: expect.stringContaining("confirm") }], isError: true })
    }
    expect(appCalls.slice(reads).map(entry => entry.operation)).toEqual(changes.map(([operation]) => operation))
    expect(appCalls.every(entry => entry.caller.via === "console" && entry.caller.readOnly === true)).toBe(true)
    const confirmedFrom = appCalls.length
    for (const [operation, input] of changes) expect((await call("run_destructive_operation", { confirm: true, id, input, operation }, tokens.bob)).body!.result.isError).toBe(false)
    expect(appCalls.slice(confirmedFrom).map(entry => entry.caller.via === "console" && [entry.operation, entry.caller.surface, entry.caller.confirmed, entry.caller.user.email])).toEqual(
      changes.map(([operation]) => [operation, "mcp", true, "bob@example.com"]),
    )
  })

  it("signs every call of a member without an app grant read-only, and tells them to ask for write access", async () => {
    const db = state.db as Awaited<ReturnType<typeof migrate>>
    const apps = (await call("list_apps", {}, tokens.bob)).body!.result.structuredContent as { apps: Array<{ id: string }> }
    const id = apps.apps[0]!.id
    await setMemberApps(db, "m-bob", "read")
    try {
      expect((await call("read_operation", { id, input: { prefix: "a" }, operation: "kv.list" }, tokens.bob)).body!.result.isError).toBe(false)
      const write = await call("run_destructive_operation", { confirm: true, id, input: { key: "a" }, operation: "kv.del" }, tokens.bob)
      expect(write.body!.result).toMatchObject({ content: [{ text: "kv.del changes data, and you only read the apps of this team. Ask an owner or admin of the team to give you write access." }], isError: true })
      expect(appCalls.map(entry => entry.caller.via === "console" && [entry.operation, entry.caller.readOnly, entry.caller.confirmed])).toEqual([
        ["kv.list", true, undefined],
        ["kv.del", true, true],
      ])
    }
    finally {
      await setMemberApps(db, "m-bob", "write")
    }
  })

  it("acts on the team that the person opened last", async () => {
    const db = state.db as Awaited<ReturnType<typeof migrate>>
    const [bob] = await db.select().from(authSqliteSchema.user).where(eq(authSqliteSchema.user.email, "bob@example.com"))
    const now = new Date()
    await db.insert(authSqliteSchema.organization).values({ createdAt: now, id: "team-own", name: "Bob's", slug: "bob" })
    await db.insert(authSqliteSchema.member).values({ createdAt: now, id: "m-bob-own", organizationId: "team-own", role: "owner", userId: bob!.id })
    await db.update(authSqliteSchema.session).set({ activeOrganizationId: "team-own", updatedAt: new Date(Date.now() + 1000) }).where(eq(authSqliteSchema.session.userId, bob!.id))
    expect((await call("list_apps", {}, tokens.bob)).body!.result.structuredContent).toMatchObject({ team: { id: "team-own", role: "owner" } })
    expect((await call("whoami", {}, tokens.bob)).body!.result.structuredContent).toMatchObject({ projectIds: null, roles: ["owner"], team: { id: "team-own", name: "Bob's" }, user: { email: "bob@example.com", id: bob!.id } })
  })

  it("lists the teams of the person and marks the one opened last", async () => {
    const { body } = await call("list_teams", {}, tokens.bob)
    expect(body!.result.structuredContent).toEqual({
      teams: [
        { default: false, id: teamId, logo: null, name: "Acme", roles: ["member"], slug: "acme" },
        { default: true, id: "team-own", logo: null, name: "Bob's", roles: ["owner"], slug: "bob" },
      ],
    })
    expect((await call("list_teams", {}, tokens.ada)).body!.result.structuredContent).toEqual({ teams: [{ default: true, id: teamId, logo: null, name: "Acme", roles: ["owner"], slug: "acme" }] })
  })

  it("acts on the team that the team input names, by id or by slug", async () => {
    for (const team of [teamId, "acme"]) {
      expect((await call("list_apps", { team }, tokens.bob)).body!.result.structuredContent).toMatchObject({ team: { id: teamId, name: "Acme", role: "member" } })
      expect((await call("whoami", { team }, tokens.bob)).body!.result.structuredContent).toMatchObject({ roles: ["member"], team: { id: teamId, name: "Acme" } })
    }
    const denied = await call("link_app", { team: "acme", url: "https://team.example.com" }, tokens.bob)
    expect(denied.body!.result).toMatchObject({ content: [{ text: "CONSOLE_PROJECT_FORBIDDEN: Only owners and admins of the team link projects." }], isError: true })
    const linked = await call("link_app", { team: "bob", url: "https://team.example.com" }, tokens.bob)
    const { id } = (linked.body!.result.structuredContent as { app: { id: string } }).app
    expect((await call("list_apps", {}, tokens.bob)).body!.result.structuredContent).toMatchObject({ apps: [{ id }], team: { id: "team-own" } })
    const acme = (await call("list_apps", { team: "acme" }, tokens.bob)).body!.result.structuredContent as { apps: Array<{ id: string }>, team: { id: string } }
    expect(acme.team.id).toBe(teamId)
    expect(acme.apps.map(app => app.id)).not.toContain(id)
    expect((await call("check_app", { id, team: "acme" }, tokens.bob)).body!.result).toMatchObject({ content: [{ text: expect.stringContaining("CONSOLE_PROJECT_NOT_FOUND") }], isError: true })
    expect((await call("list_operations", { id, team: "acme" }, tokens.bob)).body!.result.isError).toBe(true)
    expect((await call("read_operation", { id, operation: "kv.list", team: "acme" }, tokens.bob)).body!.result.isError).toBe(true)
    expect((await call("archive_app", { id, team: "bob" }, tokens.bob)).body!.result.structuredContent).toMatchObject({ archived: id })
  })

  it("refuses a team that the person is not in, the same as a team that does not exist", async () => {
    const [notMember, unknown] = await Promise.all([call("list_apps", { team: "bob" }, tokens.ada), call("list_apps", { team: "no-such-team" }, tokens.ada)])
    expect(notMember.body!.result).toMatchObject({ content: [{ text: "CONSOLE_TEAM_REQUIRED: Choose a team that you are a member of." }], isError: true })
    expect(notMember.body!.result).toEqual(unknown.body!.result)
    expect((await call("list_apps", { team: "team-own" }, tokens.ada)).body!.result).toEqual(notMember.body!.result)
    expect((await call("link_app", { team: "bob", url: "https://other.example.com" }, tokens.ada)).body!.result).toEqual(notMember.body!.result)
  })
})

describe("OAuth scopes of account operations", () => {
  const scoped = { list_teams: consoleMcpTool(defineConsoleOperation<{ teams: unknown[] }>()({ ...teamsList, oauthScope: "teams:write" })) }
  const callerWith = (scopes: string[]) => async (request: Request): Promise<McpVerifyResult> => {
    const [refused, caller] = await verifyMcpRequest(request, { auth })
    return refused ? [refused, undefined] : [undefined, { ...caller, scopes: [...caller.scopes, ...scopes] }]
  }

  it("hides and refuses a tool when the grant lacks the scope of its operation", async () => {
    const server = createMcpHandler({ name: "ViteHub", route: "/mcp/account", tools: scoped, verify: callerWith([]) })
    const listed = await rpc(server, "/mcp/account", "tools/list", undefined, tokens.ada)
    expect(listed.body!.result.tools).toEqual([])
    const refused = await rpc(server, "/mcp/account", "tools/call", { arguments: {}, name: "list_teams" }, tokens.ada)
    expect(refused.response.status).toBe(403)
    expect(refused.response.headers.get("www-authenticate")).toContain("insufficient_scope")
    const allowed = createMcpHandler({ name: "ViteHub", route: "/mcp/account", tools: scoped, verify: callerWith(["teams:write"]) })
    expect((await rpc(allowed, "/mcp/account", "tools/call", { arguments: {}, name: "list_teams" }, tokens.ada)).body!.result.structuredContent).toMatchObject({ teams: [{ id: teamId }] })
  })

  it("tells the agent in the server instructions which scopes unlock tools", async () => {
    const server = createMcpHandler({ instructions: consoleMcpInstructions, name: "ViteHub", publicRoute: "/mcp", route: "/mcp/account", tools, verify: callerWith([]) })
    const { body } = await rpc(server, "/mcp/account", "initialize", { capabilities: {}, clientInfo: { name: "test", version: "1" }, protocolVersion: "2025-11-25" }, tokens.ada)
    const instructions = body?.result.instructions
    expect(typeof instructions).toBe("string")
    for (const scope of Object.keys(consoleOAuthScopes)) expect(instructions).toContain(scope)
    expect(instructions).toContain("whoami")
  })

  it("reports in whoami the scopes of the grant and the tools that the missing ones unlock", async () => {
    const limited = createMcpHandler({ name: "ViteHub", publicRoute: "/mcp", route: "/mcp/account", tools, verify: callerWith([]) })
    const { body } = await rpc(limited, "/mcp/account", "tools/call", { arguments: {}, name: "whoami" }, tokens.ada)
    const { granted, missing } = (body!.result.structuredContent as { scopes: { granted: string[], missing: Array<{ scope: string, tools: string[] }> } }).scopes
    expect(granted).toEqual([])
    expect(missing.map(entry => entry.scope)).toEqual(Object.keys(consoleOAuthScopes))
    expect(missing.find(entry => entry.scope === "teams:write")!.tools).toEqual(expect.arrayContaining(["archive_team", "invite_member", "move_app"]))
    expect(missing.find(entry => entry.scope === "keys:write")!.tools).toEqual(expect.arrayContaining(["create_api_key"]))

    const partial = createMcpHandler({ name: "ViteHub", publicRoute: "/mcp", route: "/mcp/account", tools, verify: callerWith(["keys:write"]) })
    const half = (await rpc(partial, "/mcp/account", "tools/call", { arguments: {}, name: "whoami" }, tokens.ada)).body!.result.structuredContent as { scopes: { granted: string[], missing: Array<{ scope: string }> } }
    expect(half.scopes.granted).toEqual(["keys:write"])
    expect(half.scopes.missing.map(entry => entry.scope)).toEqual(["teams:write"])

    const full = createMcpHandler({ name: "ViteHub", publicRoute: "/mcp", route: "/mcp/account", tools, verify: callerWith(Object.keys(consoleOAuthScopes)) })
    const all = (await rpc(full, "/mcp/account", "tools/call", { arguments: {}, name: "whoami" }, tokens.ada)).body!.result.structuredContent as { scopes: { granted: string[], missing: unknown[] } }
    expect(all.scopes.granted).toEqual(Object.keys(consoleOAuthScopes))
    expect(all.scopes.missing).toEqual([])
  })

  it("moves a team to Trash and restores it only with teams:write, and has no tool that deletes forever", async () => {
    const db = state.db as Awaited<ReturnType<typeof migrate>>
    const [ada] = await db.select().from(authSqliteSchema.member).where(eq(authSqliteSchema.member.id, "m-ada"))
    const now = new Date()
    await db.insert(authSqliteSchema.organization).values({ createdAt: now, id: "team-gamma", name: "Gamma", slug: "gamma" })
    await db.insert(authSqliteSchema.member).values({ createdAt: now, id: "m-gamma", organizationId: "team-gamma", role: "owner", userId: ada!.userId })
    const granted = createMcpHandler({ name: "ViteHub", publicRoute: "/mcp", route: "/mcp/account", tools, verify: callerWith(Object.keys(consoleOAuthScopes)) })
    const run = (server: typeof granted, name: string, args: Record<string, unknown>) => rpc(server, "/mcp/account", "tools/call", { arguments: args, name }, tokens.ada)
    const teamIds = async () => ((await call("list_teams", {}, tokens.ada)).body!.result.structuredContent as { teams: Array<{ id: string }> }).teams.map(team => team.id)
    try {
      const all = (await rpc(granted, "/mcp/account", "tools/list", undefined, tokens.ada)).body!.result.tools.map(tool => tool.name)
      expect(all).toEqual(expect.arrayContaining(["archive_app", "archive_team", "list_trash", "restore_from_trash"]))
      expect(all.filter(name => /purge|delete_team|unlink/u.test(name))).toEqual([])
      expect(consoleOperations.find(operation => operation.name === "trash.purge")).toMatchObject({ exclude: { cli: expect.any(String), mcp: expect.any(String) } })
      const limited = (await rpc(accountServer, "/mcp/account", "tools/list", undefined, tokens.ada)).body!.result.tools.map(tool => tool.name)
      expect(limited).toEqual(expect.arrayContaining(["archive_app", "list_trash", "restore_from_trash"]))
      expect(limited).not.toContain("archive_team")

      const refused = await call("archive_team", { team: "gamma" }, tokens.ada)
      expect(refused.response.status).toBe(403)
      expect(refused.response.headers.get("www-authenticate")).toContain("insufficient_scope")
      expect((await run(granted, "archive_team", { team: "gamma" })).body!.result.structuredContent).toEqual({ archived: { id: "team-gamma", name: "Gamma", slug: "gamma" } })
      expect(await teamIds()).not.toContain("team-gamma")
      expect((await call("list_apps", { team: "gamma" }, tokens.ada)).body!.result).toMatchObject({ content: [{ text: "CONSOLE_TEAM_REQUIRED: Choose a team that you are a member of." }], isError: true })
      expect((await call("list_trash", {}, tokens.ada)).body!.result.structuredContent).toMatchObject({ items: [{ id: "team-gamma", kind: "team", name: "Gamma" }] })

      const unscoped = await call("restore_from_trash", { id: "team-gamma", kind: "team" }, tokens.ada)
      expect(unscoped.body!.result).toMatchObject({ content: [{ text: expect.stringMatching(/^CONSOLE_TRASH_RESTORE_SCOPE_MISSING: .* Fix: .*teams:write/u) }], isError: true })
      expect(await teamIds()).not.toContain("team-gamma")
      expect((await run(granted, "restore_from_trash", { id: "team-gamma", kind: "team" })).body!.result.structuredContent).toMatchObject({ restored: { id: "team-gamma", kind: "team" } })
      expect(await teamIds()).toContain("team-gamma")
    }
    finally {
      await db.delete(authSqliteSchema.organization).where(eq(authSqliteSchema.organization.id, "team-gamma"))
    }
  })

  it("exposes credential writes only to grants with keys:write", async () => {
    const names = ["create_api_key", "revoke_api_key", "revoke_mcp_connection"]
    const allowed = createMcpHandler({ name: "ViteHub", publicRoute: "/mcp", route: "/mcp/account", tools, verify: callerWith(["keys:write"]) })
    const listed = await rpc(allowed, "/mcp/account", "tools/list", undefined, tokens.ada)
    expect(listed.body!.result.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(names))
    for (const name of names) {
      const { response } = await call(name, {}, tokens.ada)
      expect(response.status, name).toBe(403)
      expect(response.headers.get("www-authenticate"), name).toContain("insufficient_scope")
    }
  })
})
