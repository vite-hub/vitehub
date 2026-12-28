import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { verifyMcpRequest } from "vite-hub/auth/mcp"
import { createMcpHandler } from "@vite-hub/mcp/runtime"
import { consoleOAuthScopes } from "@vite-hub/internal/console-operations"
import { verifyConsoleSignature } from "@vite-hub/internal/console-signature"

import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"
import { publicKeysFor } from "./support/auth.ts"
import { consoleExampleOrigin, consoleTestSecret, openConsoleDatabase } from "./support/database.ts"
import { callMcpJsonRpc, createMcpOAuthHarness, loadConsoleMcpTools } from "./support/mcp.ts"

import type { Client } from "@libsql/client"
import type { McpTestAuth } from "./support/mcp.ts"

const state = vi.hoisted(() => ({ db: undefined as unknown }))
vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: state.db }) }))

const origin = consoleExampleOrigin
const resource = `${origin}/mcp/account`
const docsUrl = "https://docs.example.com"
const shopUrl = "https://shop.example.com"
const tools = loadConsoleMcpTools()

let auth: McpTestAuth
let client: Client
let signInAgent: (email: string) => Promise<string>
const appKeys = new Map<string, string>()
const appCalls: string[] = []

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
  const { response, body } = await callMcpJsonRpc<{ result: ToolAnswer }>(server, resource, "tools/call", { arguments: args, name }, token)
  expect(response.status, name).toBe(200)
  return body!.result
}

async function value<T>(name: string, args: Record<string, unknown>, token: string): Promise<T> {
  const result = await call(name, args, token)
  expect(result.isError, `${name}: ${result.content[0]?.text}`).toBe(false)
  return result.structuredContent as T
}

beforeAll(async () => {
  process.env.VITEHUB_CONSOLE_SECRET = consoleTestSecret
  const database = await openConsoleDatabase({ closeOnFinish: false, foreignKeys: false })
  client = database.client
  const db = database.db
  state.db = db
  const oauth = createMcpOAuthHarness(db, origin, resource)
  auth = oauth.auth
  signInAgent = oauth.signInAgent
  const ids = await oauth.signUp(["ada", "grace"])
  await db.update(authSqliteSchema.user).set({ emailVerified: true })
  await db.insert(authSqliteSchema.organization).values({ createdAt: new Date(), id: "team-ada", name: "Ada", slug: "ada" })
  await db.insert(authSqliteSchema.member).values({ createdAt: new Date(), id: "m-ada", organizationId: "team-ada", role: "owner", userId: ids.ada! })

  vi.stubGlobal("fetch", vi.fn(async (target: Request | string | URL, init?: RequestInit) => {
    const url = new URL(String(target))
    const variable = appKeys.get(url.origin)
    if (!variable) throw new Error(`Unexpected request to ${url.href}`)
    const body = init?.body instanceof ArrayBuffer ? new TextDecoder().decode(init.body) : String(init?.body ?? "")
    const [name, publicKey] = variable.split("=")
    const keys = publicKeysFor({ [name!]: publicKey })
    const headers = new Headers(init?.headers)
    const verified = await verifyConsoleSignature({ headers, keys, method: "POST", origin: url.origin, url: url.href })
    if (!("caller" in verified)) return Response.json({ code: verified.code, message: verified.message, ok: false, status: 401 }, { status: 401 })
    const { operation } = operationRpcRequest(target, body)
    appCalls.push(`${url.origin} ${operation}`)
    if (operation === "project.get") return operationRpcResponse(target, { ok: true, output: { name: "probe", operations: ["kv.list"], protocol: 1, sections: ["kv"], vitehub: "0.0.1" } })
    return operationRpcResponse(target, { ok: true, output: { keys: [] } })
  }))
})

afterAll(() => {
  vi.unstubAllGlobals()
  client?.close()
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
