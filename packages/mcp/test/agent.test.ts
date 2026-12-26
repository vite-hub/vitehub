import { defineAgent, runAgent } from "@vite-hub/agent"
import { mcp } from "@vite-hub/agent/capabilities"
import { MockLanguageModelV3 } from "ai/test"
import { H3Event, HTTPError } from "h3"
import { describe, expect, it, vi } from "vitest"

import { agentAuth, authenticated } from "../../auth/src/agent.ts"
import { appMcp } from "../src/agent.ts"
import { defineMcpTool } from "../src/index.ts"
import { createMcpHandler } from "../src/runtime.ts"

import type { McpToolCaller } from "../src/index.ts"
import type { McpHandler } from "../src/runtime.ts"

const app = vi.hoisted(() => ({ handler: undefined as McpHandler | undefined }))
vi.mock("#vitehub/mcp/handler", () => ({ get default() { return app.handler } }))
const users = vi.hoisted(() => new Map<string, Record<string, unknown>>())
vi.mock("../../auth/src/internal/server.ts", () => ({
  getAuth: () => ({ $context: Promise.resolve({ internalAdapter: { findUserById: async (id: string) => users.get(id) ?? null } }) }),
  useAuth: () => { throw new Error("A Schedule run has no request to read a session from.") },
}))

const seen: unknown[] = []
const whoami = defineMcpTool({
  description: "Who calls.",
  handler: (_input, { caller }) => {
    seen.push(caller)
    return caller ? `Hello ${caller.user.name}` : "Hello guest"
  },
})
const missing = async () => [{ code: "AUTH_MCP_TOKEN_MISSING", message: "The request has no access token." }, undefined] as const

function usage() {
  return { inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 }, outputTokens: { reasoning: 0, text: 1, total: 1 } }
}

function callingModel(toolName: string) {
  const tools: string[][] = []
  let step = 0
  const model = new MockLanguageModelV3({
    doGenerate: async (options) => {
      tools.push((options.tools ?? []).map(tool => tool.name))
      step++
      if (step === 1) {
        return { content: [{ input: "{}", toolCallId: "call-1", toolName, type: "tool-call" }], finishReason: { raw: "tool_calls", unified: "tool-calls" }, usage: usage(), warnings: [] }
      }
      return { content: [{ text: "done", type: "text" }], finishReason: { raw: "stop", unified: "stop" }, usage: usage(), warnings: [] }
    },
  })
  return { model, tools }
}

function authWith(users: Record<string, Record<string, unknown>>) {
  return { user: async (invoker: { meta?: Record<string, unknown> }) => users[String(invoker.meta?.authUserId)] ?? null }
}

function agentWith(invoker: { id: string, kind?: string, label?: string, meta?: Record<string, unknown> }, model: MockLanguageModelV3) {
  return defineAgent({
    capabilities: [mcp({ servers: { app: appMcp() } })],
    driver: { instructions: "Answer.", model },
    invoker: { resolve: () => invoker },
    runtime: false,
  })
}

describe("appMcp()", () => {
  it("calls an app MCP tool in process as the Invoker, while a network request without a token gets 401", async () => {
    app.handler = createMcpHandler({ name: "fixture", route: "/mcp", tools: { whoami }, verify: missing })
    const network = await app.handler(new H3Event(new Request("https://app.example.com/mcp", { body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }), headers: { "content-type": "application/json" }, method: "POST" })))
    expect(network.status).toBe(401)

    seen.length = 0
    const { model, tools } = callingModel("mcp_app_whoami")
    const invoker = { id: "u1", kind: "authUser", label: "Ada", meta: { authSessionId: "s1", authUserId: "u1" } }
    const auth = authWith({ u1: { email: "ada@example.com", id: "u1", name: "Ada Lovelace", role: "admin" } })
    const [error, result] = await runAgent(agentWith(invoker, model), { prompt: "Who am I?" }, { runtimeContext: { capabilities: { auth } } })

    expect(error).toBeUndefined()
    expect(result?.text).toBe("done")
    expect(tools[0]).toContain("mcp_app_whoami")
    expect(seen).toEqual([{
      agent: { invoker: expect.objectContaining(invoker), name: undefined },
      clientId: undefined,
      clientName: undefined,
      scopes: [],
      user: { email: "ada@example.com", id: "u1", name: "Ada Lovelace", role: "admin" },
    }])
  })

  it("connects with discovery and sends no initialize request", async () => {
    const methods: string[] = []
    app.handler = createMcpHandler({ hooks: { onRequest: ({ method }) => { methods.push(method) } }, name: "fixture", route: "/mcp", tools: { whoami } })
    const [error, result] = await runAgent(agentWith({ id: "guest", kind: "anonymous" }, callingModel("mcp_app_whoami").model), { prompt: "Who am I?" })

    expect(error).toBeUndefined()
    expect(result?.text).toBe("done")
    expect(methods).toEqual(["server/discover", "tools/list", "tools/call"])
  })

  it.each([
    ["a banned user", authWith({ u1: { banned: true, banExpires: null, id: "u1", name: "Ada" } })],
    ["a deleted user", authWith({})],
    ["an app without Auth", undefined],
  ])("calls as anonymous for %s, even when the stored Invoker names an Auth user", async (_label, auth) => {
    const hello = defineMcpTool({ access: "public", description: "Say hello.", handler: (_input, { caller }) => caller ? "Hello member" : "Hello guest" })
    app.handler = createMcpHandler({ name: "fixture", optional: true, route: "/mcp", tools: { hello, whoami }, verify: missing })
    seen.length = 0
    const { model, tools } = callingModel("mcp_app_whoami")
    const invoker = { id: "u1", kind: "authUser", label: "Ada", meta: { authUserId: "u1" } }
    await runAgent(agentWith(invoker, model), { prompt: "Who am I?" }, auth ? { runtimeContext: { capabilities: { auth } } } : {})

    expect(tools[0]).toContain("mcp_app_hello")
    expect(tools[0]).not.toContain("mcp_app_whoami")
    expect(seen).toEqual([])
  })

  it("keeps background work of a tool alive with the waitUntil of the run when the run has no request", async () => {
    const kept: Promise<unknown>[] = []
    const later = defineMcpTool({
      description: "Work later.",
      handler: (_input, { event }) => {
        event.waitUntil(Promise.resolve("later"))
        return "queued"
      },
    })
    app.handler = createMcpHandler({ name: "fixture", route: "/mcp", tools: { later }, verify: missing })
    const { model } = callingModel("mcp_app_later")
    const invoker = { id: "u1", kind: "authUser", meta: { authUserId: "u1" } }
    const [error] = await runAgent(agentWith(invoker, model), { prompt: "Queue it." }, { runtimeContext: { capabilities: { auth: authWith({ u1: { id: "u1" } }) }, waitUntil: promise => kept.push(promise) } })

    expect(error).toBeUndefined()
    expect(await Promise.all(kept)).toContain("later")
  })

  it("lets a Schedule run call an auth-guarded tool as the Auth user that server code names, and refuses a run that names none", async () => {
    const resolveCaller = ({ caller }: { caller: McpToolCaller | undefined }) => {
      if (!caller) throw new HTTPError({ message: "Team members only.", status: 403 })
      return caller
    }
    app.handler = createMcpHandler({ hooks: { resolveCaller }, name: "fixture", route: "/mcp", tools: { whoami }, verify: missing })
    users.set("u1", { email: "ada@example.com", id: "u1", name: "Ada Lovelace", role: "admin" })
    const scheduled = (model: MockLanguageModelV3) => defineAgent({
      capabilities: [mcp({ servers: { app: appMcp() } })],
      driver: { instructions: "Answer.", model },
      invoker: authenticated(),
      runtime: false,
    })
    const options = { runtimeContext: { capabilities: { auth: agentAuth } }, schedule: { id: "daily-digest", scheduledAt: new Date(0) } }

    seen.length = 0
    const { model } = callingModel("mcp_app_whoami")
    const [error, result] = await runAgent(scheduled(model), { context: { invoker: { id: "u1", kind: "authUser" } }, prompt: "Who am I?" }, options)
    expect(error).toBeUndefined()
    expect(result?.text).toBe("done")
    expect(seen).toEqual([expect.objectContaining({ user: { email: "ada@example.com", id: "u1", name: "Ada Lovelace", role: "admin" } })])

    seen.length = 0
    for (const input of [{ prompt: "Who am I?" }, { context: { invoker: { id: "slack:U1", kind: "chat" } }, prompt: "Who am I?" }]) {
      const [refused] = await runAgent(scheduled(callingModel("mcp_app_whoami").model), input, options)
      expect(refused).toMatchObject({ cause: { code: "AUTHENTICATION_REQUIRED" }, code: "AGENT_RUN_FAILED" })
    }
    expect(seen).toEqual([])
  })

  it("calls as anonymous when the Invoker has no Auth user, so only public tools reach the Agent", async () => {
    const hello = defineMcpTool({ access: "public", description: "Say hello.", handler: (_input, { caller }) => caller ? "Hello member" : "Hello guest" })
    app.handler = createMcpHandler({ name: "fixture", optional: true, route: "/mcp", tools: { hello, whoami }, verify: missing })
    seen.length = 0
    const { model, tools } = callingModel("mcp_app_whoami")
    await runAgent(agentWith({ id: "anonymous:https://app.example.com", kind: "anonymous" }, model), { prompt: "Who am I?" })

    expect(tools[0]).toContain("mcp_app_hello")
    expect(tools[0]).not.toContain("mcp_app_whoami")
    expect(seen).toEqual([])
  })

  it("fails with MCP_APP_SERVER_MISSING when the build has no app MCP server", async () => {
    app.handler = undefined
    const resolve = appMcp()
    await expect(resolve({ invoker: { id: "u1" } })).rejects.toMatchObject({ code: "MCP_APP_SERVER_MISSING" })
  })
})
