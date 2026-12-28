import { createMCPClient, ElicitationRequestSchema } from "@ai-sdk/mcp"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { defineMcpPrompt, defineMcpResource, defineMcpTool } from "../src/index.ts"
import { createMcpHandler } from "../src/runtime.ts"

import type { H3Event } from "h3"
import type { McpHandlerOptions } from "../src/runtime.ts"

const origin = "https://app.example.com"
const version = "2026-07-28"
const meta = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/protocolVersion": version,
}
const withForms = { ...meta, "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } }

const Invite = z.object({ email: z.email() })
const Role = z.object({ role: z.enum(["viewer", "editor"]) })

const shareDrop = defineMcpTool({
  description: "Share a drop with a teammate.",
  input: z.object({ drop: z.string() }),
  handler: async ({ drop }, { elicit }) => {
    const [, who] = await elicit(Invite, { message: `Who gets access to ${drop}?` })
    if (who?.action !== "accept") return `Did not share ${drop}: ${who?.action}.`
    const [, how] = await elicit(Role, { message: `What can ${who.data.email} do?` })
    if (how?.action !== "accept") return `Did not share ${drop}: ${how?.action}.`
    return { drop, email: who.data.email, role: how.data.role }
  },
})

function server(options: Partial<McpHandlerOptions> = {}) {
  return createMcpHandler({
    name: "drops",
    route: "/mcp",
    instructions: "Share drops.",
    tools: { share_drop: shareDrop },
    prompts: { "héllo": defineMcpPrompt({ handler: () => "Hello" }) },
    resources: { notes: defineMcpResource({ uri: "notes://mine", handler: () => "Notes" }) },
    ...options,
  })
}

function serve(handler: ReturnType<typeof server>, request: Request) {
  return handler({ req: request, url: new URL(request.url) } as unknown as H3Event)
}

interface Answer {
  error?: { code: number, data?: unknown, message: string }
  result?: Record<string, unknown> & { inputRequests?: Record<string, unknown>, requestState?: string }
}

async function post(handler: ReturnType<typeof server>, method: string, params: Record<string, unknown> = {}, headers: Record<string, string | undefined> = {}) {
  const sent = { "content-type": "application/json", "mcp-method": method, "mcp-protocol-version": version, ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}), ...headers }
  const response = await serve(handler, new Request(`${origin}/mcp`, {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params: { _meta: meta, ...params } }),
    headers: Object.fromEntries(Object.entries(sent).flatMap(([name, value]) => value === undefined ? [] : [[name, value]])),
    method: "POST",
  }))
  return { body: await response.json() as Answer, response }
}

function connect(handler: ReturnType<typeof server>) {
  const methods: string[] = []
  const client = createMCPClient({
    capabilities: { elicitation: {} },
    transport: {
      type: "http",
      url: `${origin}/mcp`,
      fetch: async (input, init) => {
        const request = new Request(input, init)
        methods.push(request.headers.get("mcp-method") ?? request.method)
        return serve(handler, request)
      },
    },
  })
  return { client, methods }
}

afterEach(() => vi.unstubAllEnvs())

describe("MCP 2026-07-28 through a real MCP client", () => {
  it("discovers the server without initialize, then lists and reads", async () => {
    const { client: connecting, methods } = connect(server())
    const client = await connecting
    expect(client.serverInfo).toMatchObject({ name: "drops", version: "1" })
    expect(client.instructions).toBe("Share drops.")
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(["share_drop"])
    expect((await client.readResource({ uri: "notes://mine" })).contents).toMatchObject([{ text: "Notes" }])
    expect((await client.experimental_getPrompt({ name: "héllo" })).messages).toMatchObject([{ content: { text: "Hello" } }])
    expect(methods).toEqual(["server/discover", "tools/list", "resources/read", "prompts/get"])
    await client.close()
  })

  it("asks the person two questions, one after the other, and returns the result", async () => {
    const { client: connecting, methods } = connect(server())
    const client = await connecting
    const asked: string[] = []
    client.onElicitationRequest(ElicitationRequestSchema, ({ params }) => {
      asked.push(params.message)
      return { action: "accept", content: asked.length === 1 ? { email: "sam@acme.dev" } : { role: "editor" } }
    })
    const tools = await client.tools()
    const result = await tools.share_drop!.execute({ drop: "notes" }, { context: {}, messages: [], toolCallId: "1" })
    expect(result).toMatchObject({ structuredContent: { drop: "notes", email: "sam@acme.dev", role: "editor" } })
    expect(asked).toEqual(["Who gets access to notes?", "What can sam@acme.dev do?"])
    expect(methods.filter(method => method === "tools/call")).toHaveLength(3)
    await client.close()
  })
})

describe("MCP 2026-07-28 requests", () => {
  it("answers server/discover with the revisions, the capabilities, and the server", async () => {
    const { body, response } = await post(server(), "server/discover")
    expect(response.headers.get("mcp-session-id")).toBeNull()
    expect(body.result).toEqual({
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "drops", title: "drops", version: "1" } },
      cacheScope: "private",
      capabilities: { prompts: { listChanged: false }, resources: { listChanged: false, subscribe: false }, tools: { listChanged: false } },
      instructions: "Share drops.",
      resultType: "complete",
      supportedVersions: ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"],
      ttlMs: 0,
    })
  })

  it("pages the visible tools with a catalog cursor", async () => {
    const handler = server({ tools: Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`share_${index}`, shareDrop])) })
    const first = await post(handler, "tools/list")
    expect(first.body.result?.tools).toHaveLength(100)
    const cursor = first.body.result?.nextCursor
    expect(cursor).toBeTypeOf("string")
    expect((await post(server({ tools: {} }), "tools/list", { cursor })).body.error?.code).toBe(-32602)
    const last = await post(handler, "tools/list", { cursor })
    expect(last.body.result?.tools).toHaveLength(1)
    expect(last.body.result?.nextCursor).toBeUndefined()
    expect((await post(handler, "tools/list", { cursor: "invalid" })).body.error?.code).toBe(-32602)
  })

  it("keeps relative server URLs on each client's origin during concurrent discovery", async () => {
    const handler = server({ serverInfo: { websiteUrl: "/docs", icons: [{ src: "/icon.svg" }] } })
    const hosts = ["one.example.com", "one.example.com", "two.example.com", "one.example.com"]
    const pages = await Promise.all(hosts.map(host => post(handler, "tools/list", {}, { "x-forwarded-host": host })))
    for (const [index, page] of pages.entries()) {
      expect(page.body.result?._meta).toMatchObject({
        "io.modelcontextprotocol/serverInfo": {
          websiteUrl: `https://${hosts[index]}/docs`,
          icons: [{ src: `https://${hosts[index]}/icon.svg` }],
        },
      })
    }
  })

  it("names the server in the _meta of every result", async () => {
    const serverInfo = { "io.modelcontextprotocol/serverInfo": { name: "drops", title: "drops", version: "1" } }
    expect((await post(server(), "tools/list")).body.result?._meta).toEqual(serverInfo)
    expect((await post(server(), "prompts/get", { name: "héllo" }, { "mcp-name": `=?base64?${Buffer.from("héllo").toString("base64")}?=` })).body.result?._meta).toEqual(serverInfo)
  })

  it.each([
    ["no _meta", { _meta: undefined }, {}, -32602, 400],
    ["no client capabilities", { _meta: { "io.modelcontextprotocol/protocolVersion": version } }, {}, -32602, 400],
    ["no Mcp-Method", {}, { "mcp-method": undefined }, -32020, 400],
    ["another Mcp-Method", {}, { "mcp-method": "tools/call" }, -32020, 400],
    ["no MCP-Protocol-Version", {}, { "mcp-protocol-version": undefined }, -32020, 400],
    ["an older MCP-Protocol-Version", {}, { "mcp-protocol-version": "2025-11-25" }, -32020, 400],
    ["a base64 Mcp-Method", {}, { "mcp-method": `=?base64?${btoa("tools/list")}?=` }, -32020, 400],
    ["a base64 MCP-Protocol-Version", {}, { "mcp-protocol-version": `=?base64?${btoa(version)}?=` }, -32020, 400],
  ])("refuses a request with %s", async (_case, params, headers, code, status) => {
    const { body, response } = await post(server(), "tools/list", params, headers)
    expect(body.error?.code).toBe(code)
    expect(response.status).toBe(status)
  })

  it("answers browser requests from its own origin and allowedOrigins, and 403 for any other origin", async () => {
    const allowed = server({ allowedOrigins: ["https://docs.example.com"] })
    expect((await post(server(), "tools/list", {}, { origin })).response.status).toBe(200)
    expect((await post(allowed, "tools/list", {}, { origin: "https://docs.example.com" })).response.status).toBe(200)
    const denied = await post(allowed, "tools/list", {}, { origin: "https://evil.example.com" })
    expect(denied.response.status).toBe(403)
    expect(denied.body.error?.code).toBe(-32600)
    expect((await post(server(), "tools/list", {}, { origin: "https://docs.example.com" })).response.status).toBe(403)
  })

  it("marks the lists public for cacheTtlMs on a route without sign-in, and private on a route that checks tokens", async () => {
    const verify = async () => [undefined, { user: { id: "sam" }, clientId: "app", scopes: [] }]
    const hints = async (options: Partial<McpHandlerOptions>, method: string, params: Record<string, unknown> = {}) => {
      const { result } = (await post(server(options), method, params, typeof params.uri === "string" ? { "mcp-name": params.uri } : {})).body
      return { cacheScope: result?.cacheScope, ttlMs: result?.ttlMs }
    }
    for (const method of ["server/discover", "tools/list", "prompts/list", "resources/list"]) {
      expect(await hints({ cacheTtlMs: 300_000 }, method)).toEqual({ cacheScope: "public", ttlMs: 300_000 })
    }
    expect(await hints({ cacheTtlMs: 300_000 }, "resources/read", { uri: "notes://mine" })).toEqual({ cacheScope: "public", ttlMs: 300_000 })
    expect(await hints({ cacheTtlMs: 300_000, verify: verify as unknown as NonNullable<McpHandlerOptions["verify"]> }, "tools/list")).toEqual({ cacheScope: "private", ttlMs: 300_000 })
    expect(await hints({ cacheTtlMs: 300_000, hooks: { resolveTools: ({ tools }) => tools } }, "tools/list")).toEqual({ cacheScope: "private", ttlMs: 300_000 })
    expect(await hints({ cacheTtlMs: 300_000, hooks: { resolveCaller: () => undefined } }, "tools/list")).toEqual({ cacheScope: "private", ttlMs: 300_000 })
    expect(await hints({}, "tools/list")).toEqual({ cacheScope: "private", ttlMs: 0 })
    expect(await hints({ cacheTtlMs: 300_000 }, "prompts/get", { name: "héllo" })).toEqual({ cacheScope: undefined, ttlMs: undefined })
  })

  it("names its revisions for an unknown one", async () => {
    const { body, response } = await post(server(), "tools/list", { _meta: { ...meta, "io.modelcontextprotocol/protocolVersion": "2027-01-01" } }, { "mcp-protocol-version": "2027-01-01" })
    expect(response.status).toBe(400)
    expect(body.error).toMatchObject({ code: -32022, data: { requested: "2027-01-01", supported: ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"] } })
  })

  it("compares Mcp-Name after it decodes base64", async () => {
    const encoded = `=?base64?${Buffer.from("héllo").toString("base64")}?=`
    expect((await post(server(), "prompts/get", { name: "héllo" }, { "mcp-name": encoded })).body.result).toMatchObject({ resultType: "complete" })
    for (const name of ["other", "=?base64?%?=", undefined]) {
      expect((await post(server(), "prompts/get", { name: "héllo" }, { "mcp-name": name })).body.error?.code).toBe(-32020)
    }
  })

  it("has no initialize-era methods, and answers -32602 for an unknown resource", async () => {
    for (const method of ["ping", "resources/subscribe", "subscriptions/listen"]) {
      const { body, response } = await post(server(), method)
      expect(body.error?.code).toBe(-32601)
      expect(response.status).toBe(404)
    }
    const { body } = await post(server(), "resources/read", { uri: "notes://other" }, { "mcp-name": "notes://other" })
    expect(body.error).toMatchObject({ code: -32602, data: { uri: "notes://other" } })
  })
})

describe("MCP requests without _meta", () => {
  it("accepts a notification", async () => {
    const response = await serve(server(), new Request(`${origin}/mcp`, {
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }),
      headers: { "content-type": "application/json", "mcp-method": "notifications/cancelled", "mcp-protocol-version": version },
      method: "POST",
    }))
    expect(response.status).toBe(202)
  })

  it("still answers initialize, also for 2025-03-26", async () => {
    const { body } = await post(server(), "initialize", { _meta: undefined, protocolVersion: "2025-03-26" }, { "mcp-method": undefined, "mcp-protocol-version": undefined })
    expect(body.result).toMatchObject({ protocolVersion: "2025-03-26", serverInfo: { name: "drops" } })
    expect(body.result).not.toHaveProperty("resultType")
  })
})

describe("MCP 2026-07-28 elicitation", () => {
  const call = { arguments: { drop: "notes" }, _meta: withForms, name: "share_drop" }
  const accept = { "question-1": { action: "accept", content: { email: "sam@acme.dev" } } }

  it("ends the call with the question, and reads the answer from the next call", async () => {
    const { body } = await post(server(), "tools/call", call)
    expect(body.result).toMatchObject({
      inputRequests: { "question-1": { method: "elicitation/create", params: { message: "Who gets access to notes?", mode: "form" } } },
      resultType: "input_required",
    })
    const declined = await post(server(), "tools/call", { ...call, inputResponses: { "question-1": { action: "decline" } }, requestState: body.result?.requestState })
    expect(declined.body.result).toMatchObject({ content: [{ text: "Did not share notes: decline." }], resultType: "complete" })
  })

  it("rejects answers with an unknown action", async () => {
    const { body } = await post(server(), "tools/call", call)
    const again = await post(server(), "tools/call", { ...call, inputResponses: { "question-1": { action: "maybe" } }, requestState: body.result?.requestState })
    expect(again.body.error?.code).toBe(-32602)
  })

  it("refuses a state that was changed, or that belongs to another call or caller", async () => {
    const first = await post(server(), "tools/call", call)
    const requestState = first.body.result!.requestState!
    const [payload, signature] = requestState.split(".")
    const forged = `${Buffer.from(JSON.stringify({ expires: Date.now() + 1e6, questions: [] })).toString("base64url")}.${signature}`
    const verify = async () => [undefined, { user: { id: "sam" }, clientId: "app", scopes: [] }]
    const attempts = [
      post(server(), "tools/call", { ...call, inputResponses: accept, requestState: forged }),
      post(server(), "tools/call", { ...call, inputResponses: accept, requestState: payload }),
      post(server(), "tools/call", { ...call, inputResponses: accept, requestState: `${requestState}.more` }),
      post(server(), "tools/call", { ...call, arguments: { drop: "salaries" }, inputResponses: accept, requestState }),
      post(server({ verify: verify as unknown as NonNullable<McpHandlerOptions["verify"]> }), "tools/call", { ...call, inputResponses: accept, requestState }),
    ]
    for (const { body } of await Promise.all(attempts)) expect(body.error).toMatchObject({ code: -32602, message: expect.stringContaining("requestState") })
  })

  it("refuses an answer after 10 minutes", async () => {
    const { body } = await post(server(), "tools/call", call)
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] })
    try {
      const late = await post(server(), "tools/call", { ...call, inputResponses: accept, requestState: body.result?.requestState })
      expect(late.body.error?.code).toBe(-32602)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("asks again when the question changed after the person answered", async () => {
    let files = 3
    const remove = defineMcpTool({
      description: "Delete files.",
      handler: async (_input, { elicit }) => {
        const [, answer] = await elicit(z.object({ sure: z.boolean() }), { message: `Delete ${files} files?` })
        return `Answer: ${answer?.action}`
      },
    })
    const handler = server({ tools: { remove } })
    const params = { _meta: withForms, arguments: {}, name: "remove" }
    const first = await post(handler, "tools/call", params)
    files = 5
    const second = await post(handler, "tools/call", { ...params, inputResponses: { "question-1": { action: "accept", content: { sure: true } } }, requestState: first.body.result?.requestState })
    expect(second.body.result).toMatchObject({ inputRequests: { "question-1": { params: { message: "Delete 5 files?" } } }, resultType: "input_required" })
  })

  it("sends questions that the handler asks together in one answer", async () => {
    const both = defineMcpTool({
      description: "Ask both.",
      handler: async (_input, { elicit }) => {
        const answers = await Promise.all([elicit(Invite, { message: "Who?" }), elicit(Role, { message: "What?" })])
        return answers.map(([, answer]) => answer?.action).join(" ")
      },
    })
    const handler = server({ tools: { both } })
    const params = { _meta: withForms, arguments: {}, name: "both" }
    const { body } = await post(handler, "tools/call", params)
    expect(Object.keys(body.result?.inputRequests ?? {})).toEqual(["question-1", "question-2"])
    const done = await post(handler, "tools/call", { ...params, inputResponses: { "question-1": { action: "cancel" }, "question-2": { action: "decline" } }, requestState: body.result?.requestState })
    expect(done.body.result).toMatchObject({ content: [{ text: "cancel decline" }] })
  })

  it("asks even when the handler catches the error, and tells onToolCall only the finished call", async () => {
    const onToolCall = vi.fn()
    const careless = defineMcpTool({
      description: "Catch everything.",
      handler: async (_input, { elicit }) => {
        try {
          const [, answer] = await elicit(Invite, { message: "Who?" })
          return `Answer: ${answer?.action}`
        }
        catch {
          return "Something failed."
        }
      },
    })
    const handler = server({ hooks: { onToolCall }, tools: { careless } })
    const params = { _meta: withForms, arguments: {}, name: "careless" }
    const { body } = await post(handler, "tools/call", params)
    expect(body.result?.resultType).toBe("input_required")
    expect(onToolCall).not.toHaveBeenCalled()
    await post(handler, "tools/call", { ...params, inputResponses: { "question-1": { action: "decline" } }, requestState: body.result?.requestState })
    expect(onToolCall).toHaveBeenCalledOnce()
  })

  it("answers -32021 to a client that cannot ask the person", async () => {
    const { body, response } = await post(server(), "tools/call", { ...call, _meta: meta })
    expect(response.status).toBe(400)
    expect(body.error).toMatchObject({ code: -32021, data: { requiredCapabilities: { elicitation: { form: {} } } }, message: expect.stringContaining("MCP_ELICITATION_CLIENT_UNSUPPORTED") })
  })

  it("asks on a host with many instances only when they share VITEHUB_SECRET", async () => {
    vi.stubEnv("VITEHUB_SECRET", undefined)
    const cloud = { elicitationUnsupportedHost: "cloudflare-module" }
    const refused = await post(server(cloud), "tools/call", call)
    expect(refused.body.result).toMatchObject({ content: [{ text: expect.stringContaining("VITEHUB_SECRET") }], isError: true })

    vi.stubEnv("VITEHUB_SECRET", "a-test-secret-of-at-least-32-characters")
    const { body } = await post(server(cloud), "tools/call", call)
    vi.resetModules()
    const other = await import("../src/runtime.ts")
    const instance = other.createMcpHandler({ name: "drops", route: "/mcp", tools: { share_drop: shareDrop }, ...cloud })
    const next = await post(instance, "tools/call", { ...call, inputResponses: accept, requestState: body.result?.requestState })
    expect(next.body.result).toMatchObject({ inputRequests: { "question-2": { params: { message: "What can sam@acme.dev do?" } } } })
  })
})
