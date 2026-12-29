import { runInNewContext } from "node:vm"

import { toStandardJsonSchema } from "@valibot/to-json-schema"
import { setApplicationRequestOrigin } from "@vite-hub/internal/runtime/request-origin"
import { HTTPError } from "h3"
import * as v from "valibot"
import { describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { defineMcpFeedbackTool, defineMcpTool, mcpFeedbackInstructions, McpToolError } from "../src/index.ts"
import { createMcpHandler, toMcpToolResult } from "../src/runtime.ts"

import type { H3Event } from "h3"
import type { McpHooks, McpPromptDefinition, McpResourceDefinition, McpToolCaller, McpToolDefinition } from "../src/index.ts"
import type { McpHandlerOptions, McpVerifyResult } from "../src/runtime.ts"

const add = defineMcpTool({
  title: "Add",
  description: "Add two numbers.",
  input: z.object({ a: z.number(), b: z.number() }),
  annotations: { readOnlyHint: true },
  handler: ({ a, b }) => ({ sum: a + b }),
})

const whoami = defineMcpTool({
  description: "Who calls.",
  handler: (_input, { caller }) => caller ? `Hello ${caller.user.name}` : "Hello stranger",
})

function event(body: unknown, headers: Record<string, string> = {}, url = "https://app.example.com/mcp"): H3Event {
  const req = new Request(url, { body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers }, method: "POST" })
  return { req, url: new URL(req.url) } as unknown as H3Event
}

interface Answer {
  code?: string
  error?: { code: number, data?: unknown, message: string }
  result: {
    capabilities?: unknown
    content: Array<{ text: string, type: string }>
    contents?: unknown
    instructions?: string
    isError: boolean
    _meta?: Record<string, string[]>
    messages?: unknown
    prompts?: unknown
    resourceTemplates?: unknown
    resources?: unknown
    serverInfo?: unknown
    tools: unknown[]
  }
}

async function rpc(options: Partial<McpHandlerOptions>, method: string, params?: unknown, headers?: Record<string, string>) {
  const handler = createMcpHandler({ name: "fixture", route: "/mcp", tools: { add, whoami }, ...options })
  const response = await handler(event({ id: 1, jsonrpc: "2.0", method, ...(params ? { params } : {}) }, headers))
  return { body: await response.json() as Answer, response }
}

describe("app MCP server", () => {
  it("lists each tool with the JSON Schema of its input", async () => {
    const { body } = await rpc({}, "tools/list")
    expect(body.result.tools).toEqual([
      {
        annotations: { readOnlyHint: true },
        description: "Add two numbers.",
        inputSchema: expect.objectContaining({ properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"], type: "object" }),
        name: "add",
        title: "Add",
      },
      { description: "Who calls.", inputSchema: { type: "object" }, name: "whoami" },
    ])
  })

  it("calls a tool with checked input and returns data as JSON and structured content", async () => {
    const { body } = await rpc({}, "tools/call", { arguments: { a: 2, b: 3 }, name: "add" })
    expect(body.result).toEqual({ content: [{ text: "{\"sum\":5}", type: "text" }], isError: false, structuredContent: { sum: 5 } })
  })

  it("answers invalid input with a tool error that names the field", async () => {
    const { body } = await rpc({}, "tools/call", { arguments: { a: "2", b: 3 }, name: "add" }, { "mcp-protocol-version": "2025-11-25" })
    expect(body.result.isError).toBe(true)
    expect(body.result.content[0].text).toMatch(/^Invalid arguments for add: a: /)
  })

  it("returns a protocol error for invalid arguments from a legacy client", async () => {
    const handler = vi.fn(() => "valid")
    const tools = { add: defineMcpTool({ ...add, handler }) }
    const { body } = await rpc({ tools }, "tools/call", { arguments: { a: "2", b: 3 }, name: "add" }, { "mcp-protocol-version": "2025-06-18" })
    expect(body.error).toMatchObject({ code: -32602, message: expect.stringMatching(/^Invalid arguments for add: a: /) })
    expect(handler).not.toHaveBeenCalled()
  })

  it("validates asynchronous schemas once and passes their transformed output", async () => {
    const validate = vi.fn(async () => ({ value: { a: 4, b: 5 } }))
    const tools = { add: defineMcpTool({ ...add, input: { ...add.input!, "~standard": { ...add.input!["~standard"], validate } } }) }
    const { body } = await rpc({ tools }, "tools/call", { arguments: { a: 1, b: 2 }, name: "add" })
    expect(body.result.content).toEqual([{ text: '{"sum":9}', type: "text" }])
    expect(validate).toHaveBeenCalledOnce()
  })

  it("advertises the mounted resource path in the OAuth challenge", async () => {
    const verify = async () => [{ code: "AUTH_MCP_TOKEN_MISSING", message: "Missing token." }, undefined] as const
    const { response } = await rpc({ route: "/portal/mcp", verify }, "tools/list")
    expect(response.headers.get("www-authenticate")).toBe('Bearer resource_metadata="https://app.example.com/.well-known/oauth-protected-resource/portal/mcp"')
  })

  it("turns a 4xx error into a tool error and hides other errors", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const tools = {
      missing: defineMcpTool({ description: "Not found.", handler: () => { throw new HTTPError({ message: "No drop 42.", status: 404 }) } }),
      broken: defineMcpTool({ description: "Broken.", handler: () => { throw new Error("database password is wrong") } }),
      statusCodeOnly: defineMcpTool({ description: "H3 1 shape.", handler: () => { throw Object.assign(new Error("database host is down"), { statusCode: 404 }) } }),
    }
    expect((await rpc({ tools }, "tools/call", { name: "missing" })).body.result).toEqual({ content: [{ text: "No drop 42.", type: "text" }], isError: true })
    expect((await rpc({ tools }, "tools/call", { name: "broken" })).body.result).toEqual({ content: [{ text: "broken failed on the server.", type: "text" }], isError: true })
    expect((await rpc({ tools }, "tools/call", { name: "statusCodeOnly" })).body.result).toEqual({ content: [{ text: "statusCodeOnly failed on the server.", type: "text" }], isError: true })
    expect(error).toHaveBeenCalledTimes(2)
    error.mockRestore()
  })

  it("rejects a request without a valid token with a 401 that names the resource metadata", async () => {
    const verify = vi.fn(async () => [{ code: "AUTH_MCP_TOKEN_MISSING", message: "The request has no access token." }, undefined] as const)
    const { body, response } = await rpc({ verify }, "tools/list")
    expect(response.status).toBe(401)
    expect(response.headers.get("www-authenticate")).toBe("Bearer resource_metadata=\"https://app.example.com/.well-known/oauth-protected-resource/mcp\"")
    expect(body).toMatchObject({ code: "AUTH_MCP_TOKEN_MISSING" })

    const invalid = vi.fn(async () => [{ code: "AUTH_MCP_TOKEN_INVALID", message: "The access token is not valid: \"exp\" claim failed" }, undefined] as const)
    const rejected = await rpc({ verify: invalid }, "tools/list", undefined, { authorization: "Bearer old" })
    expect(rejected.response.headers.get("www-authenticate")).toBe("Bearer resource_metadata=\"https://app.example.com/.well-known/oauth-protected-resource/mcp\", error=\"invalid_token\", error_description=\"The access token is not valid: 'exp' claim failed\"")
  })

  it("sends a browser that opens the route to the website of the server", async () => {
    const verify = async () => [{ code: "AUTH_MCP_TOKEN_MISSING", message: "The request has no access token." }, undefined] as const
    const open = (options: Partial<McpHandlerOptions>, accept: string) => {
      const req = new Request("https://app.example.com/mcp", { headers: { accept } })
      return createMcpHandler({ name: "fixture", route: "/mcp", tools: { add }, ...options })({ req, url: new URL(req.url) } as unknown as H3Event)
    }
    const page = await open({ serverInfo: { websiteUrl: "/about" }, verify }, "text/html,application/xhtml+xml,*/*;q=0.8")
    expect(page.status).toBe(302)
    expect(page.headers.get("location")).toBe("https://app.example.com/about")
    expect(page.headers.get("vary")).toBe("accept")
    const unicode = await open({ serverInfo: { websiteUrl: "/東京" } }, "text/html")
    expect(unicode.status).toBe(302)
    expect(unicode.headers.get("location")).toBe("https://app.example.com/%E6%9D%B1%E4%BA%AC")
    const options = { serverInfo: { websiteUrl: "/about" } }
    expect((await open(options, "Text/HTML;q=0.5")).status).toBe(302)
    for (const accept of ["text/event-stream", "text/event-stream, text/html;q=0", "text/html-extra"]) {
      expect((await open(options, accept)).status).toBe(405)
    }
    expect((await open({ verify }, "text/html")).status).toBe(401)
    expect((await open({}, "text/html")).status).toBe(405)
  })

  it("rejects a tool that sets access when the server has no publicRoute", () => {
    const secret = { add, secret: defineMcpTool({ description: "Secret.", access: "public", handler: () => "secret" }) }
    expect(() => createMcpHandler({ name: "fixture", route: "/mcp", tools: secret })).toThrow(expect.objectContaining({ name: "MCP_R0001" }))
    const tools = { search: defineMcpTool({ description: "Search.", access: "public", handler: () => "results" }) }
    expect(() => createMcpHandler({ name: "fixture", publicRoute: "/mcp", route: "/mcp/account", tools })).not.toThrow()
  })

  it("passes the signed-in caller to the tools", async () => {
    const caller = { clientId: "client", clientName: "Claude Code", scopes: ["openid"], user: { id: "u1", name: "Ada" } }
    const { body } = await rpc({ verify: async () => [undefined, caller] }, "tools/call", { name: "whoami" })
    expect(body.result.content).toEqual([{ text: "Hello Ada", type: "text" }])
  })
})

describe("MCP feedback", () => {
  const name = "report_limitation"
  const report = { feedback_type: "missing_capability", summary: "No bulk lookup", details: "I made one call per item.", tool_name: "lookup", task_completed: true }

  it("shares the feedback validator and the JSON schema listed by MCP", () => {
    const first = defineMcpFeedbackTool({ handler: () => "first" })
    const second = defineMcpFeedbackTool({ handler: () => "second" })
    expect(second.input).toBe(first.input)
    const { input } = first.input!["~standard"].jsonSchema
    const schema = input({ target: "draft-2020-12" })
    expect(input({ target: "draft-2020-12" })).toBe(schema)
    expect(input({ target: "draft-07" }).$schema).toContain("draft-07")
    const overrideSchema = vi.fn()
    input({ target: "draft-2020-12", libraryOptions: { overrideSchema } })
    expect(overrideSchema).toHaveBeenCalled()
  })

  it("lets the app request feedback at connection time without assuming the tool is visible", async () => {
    const handler = vi.fn()
    const tools = { [name]: defineMcpFeedbackTool({ handler }) }
    const instructions = ["Start with search.", mcpFeedbackInstructions()].join("\n")
    const options = { tools, instructions, hooks: { resolveTools: () => ({}) } }
    const { body } = await rpc(options, "initialize")
    expect(body.result.instructions).toContain("Start with search.\nIf report_limitation is listed")
    expect(body.result.instructions).toContain("once, even after a workaround")
    expect(body.result.instructions).toContain("Omit secrets, personal information, and customer data")
    expect(body.result.instructions).toContain("without retrying or reporting that failure")
    expect((await rpc(options, "tools/list")).body.result.tools).toEqual([])
    expect(handler).not.toHaveBeenCalled()
    expect(mcpFeedbackInstructions("send_feedback")).toContain("If send_feedback is listed")
  })

  it("lists a write tool and acknowledges one report from the signed-in caller", async () => {
    const caller = { clientId: "client", clientName: "Example", scopes: ["feedback:write"], user: { id: "u1" } }
    const handler = vi.fn(async () => "Queued.")
    const tools = { [name]: defineMcpFeedbackTool({ handler, scopes: caller.scopes }) }
    const options = { tools, verify: async () => [undefined, caller] as const }
    const listed = await rpc(options, "tools/list")
    expect(listed.body.result.tools).toMatchObject([{
      name,
      description: expect.stringContaining("without retrying or reporting that failure"),
      annotations: { readOnlyHint: false },
      securitySchemes: [{ type: "oauth2", scopes: caller.scopes }],
      inputSchema: {
        required: ["feedback_type", "summary"],
        additionalProperties: false,
        properties: {
          feedback_type: { enum: ["missing_capability", "issue", "praise", "other"] },
          summary: { maxLength: 2048 },
          details: { maxLength: 2048 },
          tool_name: { maxLength: 256 },
          task_completed: { type: "boolean" },
        },
      },
    }])
    const { body } = await rpc(options, "tools/call", { name, arguments: report })
    expect(handler).toHaveBeenCalledExactlyOnceWith(report, expect.objectContaining({ caller }))
    expect(body.result.content).toEqual([{ type: "text", text: "Queued." }])
  })

  it("rejects invalid reports before delivery", async () => {
    const handler = vi.fn()
    const tools = { [name]: defineMcpFeedbackTool({ handler }) }
    for (const input of [
      { summary: "No filter" },
      { ...report, feedback_type: "unknown" },
      { ...report, summary: " " },
      { ...report, details: "x".repeat(2049) },
      { ...report, tool_name: 4 },
      { ...report, task_completed: "yes" },
      { ...report, transcript: "private" },
    ]) {
      const { body } = await rpc({ tools }, "tools/call", { name, arguments: input }, { "mcp-protocol-version": "2025-11-25" })
      expect(body.result.isError).toBe(true)
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it("waits for the destination and lets the app hide it when unavailable", async () => {
    const handler = vi.fn().mockRejectedValueOnce(new McpToolError("Inbox full."))
    const tools = { [name]: defineMcpFeedbackTool({ handler }) }
    const params = { name, arguments: { feedback_type: "missing_capability", summary: "No date filter" } }
    const hidden = { tools, hooks: { resolveTools: () => ({}) } }
    expect((await rpc(hidden, "tools/list")).body.result.tools).toEqual([])
    expect((await rpc(hidden, "tools/call", params)).body.error?.code).toBe(-32602)
    expect(handler).not.toHaveBeenCalled()
    const failed = await rpc({ tools }, "tools/call", params)
    expect(failed.body.result).toMatchObject({ isError: true, content: [{ text: "Inbox full." }] })
    const accepted = await rpc({ tools }, "tools/call", params)
    expect(accepted.body.result.content).toEqual([{ type: "text", text: "Feedback received." }])
  })
})

describe("app MCP prompts, resources, and server info", () => {
  const reviewInput = z.object({ number: z.string().describe("The pull request number."), focus: z.string().optional() })
  const review: McpPromptDefinition<typeof reviewInput> = {
    title: "Review",
    description: "Review a pull request.",
    input: reviewInput,
    handler: ({ number, focus }, { caller }) => `Review pull request ${number}${focus ? ` for ${focus}` : ""} as ${caller?.user.name ?? "anyone"}.`,
  }
  const changelog = { uri: "docs://changelog", title: "Changelog", mimeType: "text/markdown", handler: () => "# Changelog" } satisfies McpResourceDefinition
  const files: Record<string, string> = { "drop/SKILL.md": "# Drop", "drop/references/api.md": "# API" }
  const skillFile = {
    uriTemplate: "skill://{name}/{+path}",
    description: "A file of a skill.",
    mimeType: "text/markdown",
    list: () => Object.keys(files).map(file => ({ uri: `skill://${file}` })),
    handler: (_uri, { variables }) => files[`${variables.name}/${variables.path}`],
  } satisfies McpResourceDefinition
  const logo = { uri: "assets://logo", mimeType: "image/png", handler: () => new Uint8Array([0, 137, 80, 78, 71, 0]).subarray(1, 5) } satisfies McpResourceDefinition
  const options = { prompts: { review }, resources: { changelog, logo, skill_file: skillFile } }

  it("advertises prompts and resources only when the app has them", async () => {
    expect((await rpc({}, "initialize")).body.result.capabilities).toEqual({ tools: { listChanged: false } })
    expect((await rpc(options, "initialize")).body.result.capabilities).toEqual({
      prompts: { listChanged: false },
      resources: { listChanged: false, subscribe: false },
      tools: { listChanged: false },
    })
    expect((await rpc({}, "prompts/list")).body.error?.code).toBe(-32601)
  })

  it("rejects foreign origins before consuming the body", async () => {
    const handler = createMcpHandler({ name: "fixture", route: "/mcp", tools: { add } })
    const incoming = event({ id: 1, jsonrpc: "2.0", method: "tools/list" }, { origin: "https://other.example.com" })
    expect((await handler(incoming)).status).toBe(403)
    expect(incoming.req.bodyUsed).toBe(false)
  })

  it("preserves the configured browser origin when forwarding a POST behind a proxy", async () => {
    const handler = createMcpHandler({ name: "fixture", route: "/mcp", tools: { add } })
    const origin = "https://app.example.com"
    const incoming = event({ id: 1, jsonrpc: "2.0", method: "tools/list" }, { origin }, "http://upstream/mcp")
    setApplicationRequestOrigin(incoming.req, origin)
    expect((await handler(incoming)).status).toBe(200)
  })

  it("sends the configured instructions and server info, with icons on the request origin", async () => {
    const serverInfo = {
      name: "drop",
      title: "Drop",
      version: "0.1.0",
      description: "Publish docs for review.",
      websiteUrl: "/",
      icons: [{ mimeType: "image/svg+xml", sizes: ["any"], src: "/favicon.svg" }, { src: "https://cdn.example.com/icon.png" }],
    }
    const { body } = await rpc({ instructions: "Read the drop skill first.", serverInfo }, "initialize")
    expect(body.result.instructions).toBe("Read the drop skill first.")
    expect(body.result.serverInfo).toEqual({
      ...serverInfo,
      websiteUrl: "https://app.example.com/",
      icons: [{ mimeType: "image/svg+xml", sizes: ["any"], src: "https://app.example.com/favicon.svg" }, { src: "https://cdn.example.com/icon.png" }],
    })
    expect((await rpc({}, "initialize")).body.result.serverInfo).toEqual({ name: "fixture", title: "fixture", version: "1" })
  })

  it("reuses the catalog identity only while relative server details match", async () => {
    const seen: unknown[] = []
    const icon = { src: "/icon.svg", mimeType: "image/svg+xml" }
    const handler = createMcpHandler({
      name: "fixture",
      route: "/mcp",
      tools: { add },
      serverInfo: { icons: [icon] },
      hooks: {
        onRequest({ result }) {
          seen.push(result?.serverInfo)
        },
      },
    })
    const initialize = () => handler(event({ id: 1, jsonrpc: "2.0", method: "initialize" }))
    await initialize()
    await initialize()
    expect(seen[0]).toMatchObject({ icons: [{ ...icon, src: "https://app.example.com/icon.svg" }] })
    expect(seen[1]).toBe(seen[0])
    icon.mimeType = "image/png"
    await initialize()
    expect(seen[2]).toMatchObject({ icons: [{ ...icon, src: "https://app.example.com/icon.svg" }] })
    expect(seen[2]).not.toBe(seen[1])
  })

  it("lists each prompt with the fields of its input as arguments", async () => {
    const { body } = await rpc(options, "prompts/list")
    expect(body.result.prompts).toEqual([{
      arguments: [{ description: "The pull request number.", name: "number", required: true }, { name: "focus", required: false }],
      description: "Review a pull request.",
      name: "review",
      title: "Review",
    }])
  })

  it("gets a prompt with checked arguments and the caller", async () => {
    const caller = { clientId: "client", clientName: "Claude Code", scopes: [], user: { id: "u1", name: "Ada" } }
    const { body } = await rpc({ ...options, verify: async () => [undefined, caller] }, "prompts/get", { arguments: { focus: "bugs", number: "12" }, name: "review" })
    expect(body.result).toEqual({ messages: [{ content: { text: "Review pull request 12 for bugs as Ada.", type: "text" }, role: "user" }] })
    const invalid = await rpc(options, "prompts/get", { arguments: {}, name: "review" })
    expect(invalid.body.error).toMatchObject({ code: -32602, message: expect.stringMatching(/^Invalid arguments for review: number: /) })
    expect((await rpc(options, "prompts/get", { name: "missing" })).body.error?.code).toBe(-32602)
  })

  it("lists fixed resources, the resources of a template, and the templates", async () => {
    expect((await rpc(options, "resources/list")).body.result.resources).toEqual([
      { mimeType: "text/markdown", name: "changelog", title: "Changelog", uri: "docs://changelog" },
      { mimeType: "image/png", name: "logo", uri: "assets://logo" },
      { name: "skill://drop/SKILL.md", uri: "skill://drop/SKILL.md" },
      { name: "skill://drop/references/api.md", uri: "skill://drop/references/api.md" },
    ])
    expect((await rpc(options, "resources/templates/list")).body.result.resourceTemplates).toEqual([
      { description: "A file of a skill.", mimeType: "text/markdown", name: "skill_file", uriTemplate: "skill://{name}/{+path}" },
    ])
  })

  it("reads text, bytes, and template resources, and answers -32002 for an unknown URI", async () => {
    expect((await rpc(options, "resources/read", { uri: "docs://changelog" })).body.result.contents).toEqual([{ mimeType: "text/markdown", text: "# Changelog", uri: "docs://changelog" }])
    expect((await rpc(options, "resources/read", { uri: "assets://logo" })).body.result.contents).toEqual([{ blob: "iVBORw==", mimeType: "image/png", uri: "assets://logo" }])
    expect((await rpc(options, "resources/read", { uri: "skill://drop/references/api.md" })).body.result.contents).toEqual([{ mimeType: "text/markdown", text: "# API", uri: "skill://drop/references/api.md" }])
    expect((await rpc(options, "resources/read", { uri: "skill://drop/missing.md" })).body.error).toMatchObject({ code: -32002, data: { uri: "skill://drop/missing.md" } })
  })

  it("matches empty values and percent-encoded literals of a URI template", async () => {
    const manual = {
      uriTemplate: "docs://café/{+page}",
      handler: (_uri: string, { variables }: { variables: Record<string, string> }) => `page "${variables.page}"`,
    } satisfies McpResourceDefinition
    const read = async (uri: string) => (await rpc({ resources: { manual } }, "resources/read", { uri })).body.result.contents
    expect(await read("docs://caf%C3%A9/intro")).toEqual([{ text: "page \"intro\"", uri: "docs://caf%C3%A9/intro" }])
    expect(await read("docs://café/")).toEqual([{ text: "page \"\"", uri: "docs://café/" }])
  })

  it("turns a 4xx error of a resource into its message and hides other errors", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const resources = {
      denied: { uri: "a://denied", handler: () => { throw new HTTPError({ message: "Sign in to read it.", status: 403 }) } },
      broken: { uri: "a://broken", handler: () => { throw new Error("database password is wrong") } },
    }
    expect((await rpc({ resources }, "resources/read", { uri: "a://denied" })).body.error).toMatchObject({ code: -32602, message: "Sign in to read it." })
    expect((await rpc({ resources }, "resources/read", { uri: "a://broken" })).body.error).toMatchObject({ code: -32603, message: "broken failed on the server." })
    expect(error).toHaveBeenCalledOnce()
    error.mockRestore()
  })
})

describe("MCP Apps metadata", () => {
  const playerUri = "ui://lessons/player.html"
  const html = "<!doctype html><title>Player</title>"
  const showLesson = defineMcpTool({
    description: "Play a lesson.",
    input: z.object({ id: z.string() }),
    _meta: { "openai/outputTemplate": playerUri, "ui": { resourceUri: playerUri } },
    handler: ({ id }) => ({ content: [{ text: `Playing ${id}.`, type: "text" }], structuredContent: { id }, _meta: { audio: `/audio/${id}.mp3` } }),
  })
  const player = {
    uri: playerUri,
    mimeType: "text/html;profile=mcp-app",
    _meta: { ui: { csp: { connectDomains: ["https://app.example.com"] }, prefersBorder: false } },
    handler: () => html,
  } satisfies McpResourceDefinition
  const options = { resources: { player }, tools: { show_lesson: showLesson } }

  it("lists the _meta of a tool, so the client knows which UI shows its result", async () => {
    const { body } = await rpc(options, "tools/list")
    expect(body.result.tools).toEqual([expect.objectContaining({ _meta: { "openai/outputTemplate": playerUri, "ui": { resourceUri: playerUri } }, name: "show_lesson" })])
  })

  it("sends the _meta of a tool result to the client", async () => {
    const { body } = await rpc(options, "tools/call", { arguments: { id: "l1" }, name: "show_lesson" })
    expect(body.result).toEqual({ _meta: { audio: "/audio/l1.mp3" }, content: [{ text: "Playing l1.", type: "text" }], isError: false, structuredContent: { id: "l1" } })
  })

  it("lists and reads the HTML resource with its _meta", async () => {
    const meta = player._meta
    expect((await rpc(options, "resources/list")).body.result.resources).toEqual([{ _meta: meta, mimeType: "text/html;profile=mcp-app", name: "player", uri: playerUri }])
    expect((await rpc(options, "resources/read", { uri: playerUri })).body.result.contents).toEqual([{ _meta: meta, mimeType: "text/html;profile=mcp-app", text: html, uri: playerUri }])
  })

  it("sends the _meta of contents that a handler returns", async () => {
    const domains = { uri: playerUri, handler: (uri: string) => ({ contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: html, _meta: { ui: { domain: "https://app.example.com" } } }] }) } satisfies McpResourceDefinition
    expect((await rpc({ resources: { player: domains } }, "resources/read", { uri: playerUri })).body.result.contents).toEqual([{ _meta: { ui: { domain: "https://app.example.com" } }, mimeType: "text/html;profile=mcp-app", text: html, uri: playerUri }])
  })
})

describe("optional sign-in on one route", () => {
  const missing = async () => [{ code: "AUTH_MCP_TOKEN_MISSING", message: "The request has no access token." }, undefined] as const
  const signedIn = { clientId: "client", clientName: "ChatGPT", scopes: ["lessons:read"], user: { id: "u1", name: "Ada" } }
  const showLesson = defineMcpTool({ description: "Play a lesson.", access: "public", scopes: ["lessons:read"], handler: (_input, { caller }) => caller ? `Hello ${caller.user.name}` : "Hello guest" })
  const createHandler = vi.fn(() => "created")
  const createLesson = defineMcpTool({ description: "Create a lesson.", input: z.object({ title: z.string() }), scopes: ["lessons:write"], handler: createHandler })
  const player = { uri: "ui://lessons/player.html", access: "public", handler: () => "<html>" } satisfies McpResourceDefinition
  const notes = { uri: "notes://mine", handler: () => "private" } satisfies McpResourceDefinition
  const options = { optional: true, resources: { notes, player }, tools: { create_lesson: createLesson, show_lesson: showLesson }, verify: missing }

  it("lists every tool without a token, with the securitySchemes that say which need sign-in", async () => {
    const { body, response } = await rpc(options, "tools/list")
    expect(response.status).toBe(200)
    const oauth = (scopes: string[]) => ({ scopes, type: "oauth2" })
    expect(body.result.tools).toEqual([
      expect.objectContaining({ _meta: { securitySchemes: [oauth(["lessons:write"])] }, name: "create_lesson", securitySchemes: [oauth(["lessons:write"])] }),
      expect.objectContaining({ _meta: { securitySchemes: [{ type: "noauth" }, oauth(["lessons:read"])] }, name: "show_lesson", securitySchemes: [{ type: "noauth" }, oauth(["lessons:read"])] }),
    ])
  })

  it("runs a public tool without a token and asks for sign-in before any other tool runs", async () => {
    expect((await rpc(options, "tools/call", { name: "show_lesson" })).body.result.content).toEqual([{ text: "Hello guest", type: "text" }])
    const { body } = await rpc(options, "tools/call", { arguments: {}, name: "create_lesson" })
    expect(body.result).toEqual({
      _meta: { "mcp/www_authenticate": ["Bearer resource_metadata=\"https://app.example.com/.well-known/oauth-protected-resource/mcp\", error=\"insufficient_scope\", error_description=\"Sign in to call create_lesson. Ask the user to connect their account.\", scope=\"lessons:write\""] },
      content: [{ text: "Sign in to call create_lesson. Ask the user to connect their account.", type: "text" }],
      isError: true,
    })
    expect(createHandler).not.toHaveBeenCalled()
  })

  it("serves only public resources without a token", async () => {
    expect((await rpc(options, "resources/list")).body.result.resources).toEqual([{ name: "player", uri: "ui://lessons/player.html" }])
    expect((await rpc(options, "resources/read", { uri: "notes://mine" })).body.error?.code).toBe(-32002)
  })

  it("rejects an invalid token with a 401", async () => {
    const invalid = async () => [{ code: "AUTH_MCP_TOKEN_INVALID", message: "The access token is not valid: expired" }, undefined] as const
    expect((await rpc({ ...options, verify: invalid }, "tools/list")).response.status).toBe(401)
  })

  it("asks a signed-in caller without the scopes of a tool to approve them, in a tool result", async () => {
    const verify = async () => [undefined, signedIn] as const
    expect((await rpc({ ...options, verify }, "tools/list")).body.result.tools).toHaveLength(2)
    expect((await rpc({ ...options, verify }, "tools/call", { name: "show_lesson" })).body.result.content).toEqual([{ text: "Hello Ada", type: "text" }])
    const { body, response } = await rpc({ ...options, verify }, "tools/call", { arguments: { title: "Tides" }, name: "create_lesson" })
    expect(response.status).toBe(200)
    expect(body.result).toMatchObject({ content: [{ text: "Sign in again and approve lessons:write to call create_lesson. Ask the user to reconnect their account.", type: "text" }], isError: true })
    expect(body.result._meta?.["mcp/www_authenticate"]?.[0]).toContain("error=\"insufficient_scope\"")
    expect(createHandler).not.toHaveBeenCalled()
  })

  it("hides a tool from a caller without its scopes and answers a call with 403 when sign-in is required", async () => {
    const verify = async () => [undefined, signedIn] as const
    const required = { tools: { create_lesson: createLesson }, verify }
    expect((await rpc(required, "tools/list")).body.result.tools).toEqual([])
    const { body, response } = await rpc(required, "tools/call", { arguments: { title: "Tides" }, name: "create_lesson" })
    expect(response.status).toBe(403)
    expect(body.error?.code).toBe(-32001)
    expect(response.headers.get("www-authenticate")).toContain("scope=\"lessons:write\"")
  })

  it("leaves a request without a token anonymous and accepts another bearer token through verifyToken", async () => {
    const notOAuth = async (request: Request) => request.headers.has("authorization")
      ? [{ code: "AUTH_MCP_TOKEN_INVALID", message: "The access token is not valid: Invalid Compact JWS" }, undefined] as const
      : [{ code: "AUTH_MCP_TOKEN_MISSING", message: "The request has no access token." }, undefined] as const
    const keyCaller = { clientId: undefined, clientName: "Lesson script", scopes: ["lessons:read"], user: { id: "u2", name: "Grace" } }
    const verifyToken = vi.fn(async ({ token }: { token: string }) => token === "key_valid" ? keyCaller : undefined)
    const keyed = { ...options, hooks: { verifyToken }, verify: notOAuth }

    expect((await rpc(keyed, "tools/call", { name: "show_lesson" })).body.result.content).toEqual([{ text: "Hello guest", type: "text" }])
    expect((await rpc(keyed, "tools/call", { arguments: { title: "Tides" }, name: "create_lesson" })).body.result.content).toEqual([{ text: "Sign in to call create_lesson. Ask the user to connect their account.", type: "text" }])
    expect((await rpc(keyed, "resources/list")).body.result.resources).toEqual([{ name: "player", uri: "ui://lessons/player.html" }])
    expect(verifyToken).not.toHaveBeenCalled()

    const key = { authorization: "Bearer key_valid" }
    expect((await rpc(keyed, "tools/call", { name: "show_lesson" }, key)).body.result.content).toEqual([{ text: "Hello Grace", type: "text" }])
    expect((await rpc(keyed, "resources/list", undefined, key)).body.result.resources).toHaveLength(2)
    expect((await rpc(keyed, "tools/call", { arguments: { title: "Tides" }, name: "create_lesson" }, key)).body.result.content).toEqual([{ text: "Sign in again and approve lessons:write to call create_lesson. Ask the user to reconnect their account.", type: "text" }])
    expect(verifyToken).toHaveBeenCalledWith({ event: expect.objectContaining({ req: expect.any(Request) }), token: "key_valid" })

    const revoked = await rpc(keyed, "tools/list", undefined, { authorization: "Bearer key_revoked" })
    expect(revoked.response.status).toBe(401)
    expect(revoked.response.headers.get("www-authenticate")).toContain("error=\"invalid_token\"")
    expect(createHandler).not.toHaveBeenCalled()
  })

  it("still answers 401 without a token when sign-in is required", async () => {
    expect((await rpc({ ...options, optional: false, tools: { create_lesson: createLesson } }, "tools/list")).response.status).toBe(401)
  })
})

describe("app MCP hooks", () => {
  const signedIn = { clientId: "client", clientName: "Claude Code", scopes: [], user: { id: "u1", name: "Ada" } }
  const verify = async () => [undefined, signedIn] as const
  const teamOf = (caller: unknown) => (caller as { team: string }).team
  const team = defineMcpTool({ description: "The team of the caller.", handler: (_input, { caller }) => `Team ${teamOf(caller)}` })
  const brief: McpPromptDefinition<undefined> = { handler: (_input, { caller }) => `Brief for ${teamOf(caller)}` }
  const members: McpResourceDefinition = { uri: "team://members", handler: (_uri, { caller }) => `Members of ${teamOf(caller)}` }

  it("passes what resolveCaller returns to tools, prompts, and resources, once per request", async () => {
    const resolveCaller = vi.fn(async ({ caller }: { caller: McpToolCaller | undefined }) => ({ team: `team-of-${caller?.user.id}` }))
    const options = { hooks: { resolveCaller }, prompts: { brief }, resources: { members }, tools: { team }, verify }
    expect((await rpc(options, "tools/call", { name: "team" })).body.result.content).toEqual([{ text: "Team team-of-u1", type: "text" }])
    expect((await rpc(options, "prompts/get", { name: "brief" })).body.result.messages).toEqual([{ content: { text: "Brief for team-of-u1", type: "text" }, role: "user" }])
    expect((await rpc(options, "resources/read", { uri: "team://members" })).body.result.contents).toEqual([{ text: "Members of team-of-u1", uri: "team://members" }])
    expect(resolveCaller).toHaveBeenCalledTimes(3)
    expect(resolveCaller).toHaveBeenCalledWith({ caller: signedIn, event: expect.objectContaining({ req: expect.any(Request) }) })

    await rpc(options, "initialize")
    await rpc(options, "tools/list")
    expect(resolveCaller).toHaveBeenCalledTimes(3)
  })

  it("accepts another bearer token through verifyToken and gives its caller to resolveCaller", async () => {
    const notOAuth = async () => [{ code: "AUTH_MCP_TOKEN_INVALID", message: "The access token is not valid: Invalid Compact JWS" }, undefined] as const
    const keyCaller = { clientId: undefined, clientName: "Budget script", scopes: [], user: { id: "u2", name: "Grace" } }
    const verifyToken = vi.fn(async ({ token }: { token: string }) => token === "fin_valid" ? keyCaller : undefined)
    const resolveCaller = vi.fn(({ caller }: { caller: McpToolCaller | undefined }) => ({ team: `team-of-${caller?.user.id}` }))
    const options = { hooks: { resolveCaller, verifyToken }, tools: { team }, verify: notOAuth }

    const { body } = await rpc(options, "tools/call", { name: "team" }, { authorization: "Bearer fin_valid" })
    expect(body.result.content).toEqual([{ text: "Team team-of-u2", type: "text" }])
    expect(verifyToken).toHaveBeenCalledWith({ event: expect.objectContaining({ req: expect.any(Request) }), token: "fin_valid" })
    expect(resolveCaller).toHaveBeenCalledWith(expect.objectContaining({ caller: keyCaller }))

    const refused = await rpc(options, "tools/list", undefined, { authorization: "Bearer fin_revoked" })
    expect(refused.response.status).toBe(401)
    expect(refused.response.headers.get("www-authenticate")).toContain("error=\"invalid_token\"")

    expect((await rpc({ ...options, verify: async () => [{ code: "AUTH_MCP_TOKEN_MISSING", message: "No token." }, undefined] as const }, "tools/list")).response.status).toBe(401)
    expect((await rpc({ ...options, verify }, "tools/list", undefined, { authorization: "Bearer jwt" })).response.status).toBe(200)
    expect(verifyToken).toHaveBeenCalledTimes(2)
  })

  it("refuses the call with the message of a 4xx error from resolveCaller", async () => {
    const handler = vi.fn(() => "never")
    const resolveCaller = () => { throw new HTTPError({ message: "Join a team first.", status: 403 }) }
    const { body } = await rpc({ hooks: { resolveCaller }, tools: { team: { description: "Team.", handler } }, verify }, "tools/call", { name: "team" })
    expect(body.result).toEqual({ content: [{ text: "Join a team first.", type: "text" }], isError: true })
    expect(handler).not.toHaveBeenCalled()
  })

  it("calls onToolCall with the name, input, caller, duration, and result of each call", async () => {
    const onToolCall = vi.fn()
    const hooks = { onToolCall, resolveCaller: () => ({ team: "core" }) }
    await rpc({ hooks, verify }, "tools/call", { arguments: { a: 2, b: 3 }, name: "add" })
    expect(onToolCall).toHaveBeenCalledWith({
      caller: { team: "core" },
      durationMs: expect.any(Number),
      event: expect.objectContaining({ req: expect.any(Request) }),
      input: { a: 2, b: 3 },
      name: "add",
      result: { content: [{ text: "{\"sum\":5}", type: "text" }], isError: false, structuredContent: { sum: 5 } },
    })
    expect(onToolCall.mock.calls[0]?.[0]).not.toHaveProperty("error")
  })

  it("gives onToolCall the thrown error, and logs an error of onToolCall without changing the result", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const thrown = Object.assign(new TypeError("private message\n    at private details (extra.ts:7:2)", { cause: new Error("private cause") }), { code: "DB_DOWN" })
    const onToolCall = vi.fn(() => { throw new Error("log sink is down") })
    const tools = { broken: defineMcpTool({ description: "Broken.", handler: () => { throw thrown } }) }
    const { body } = await rpc({ hooks: { onToolCall }, tools }, "tools/call", { name: "broken" })
    expect(body.result).toEqual({ content: [{ text: "broken failed on the server.", type: "text" }], isError: true })
    expect(onToolCall).toHaveBeenCalledWith(expect.objectContaining({ caller: undefined, error: thrown, name: "broken", result: body.result }))
    expect(log.mock.calls).toEqual([
      ["[vitehub] MCP tool broken failed.", { code: "DB_DOWN", name: "TypeError", stack: expect.stringMatching(/runtime\.test\.ts:\d+:\d+/) }],
      ["[vitehub] onToolCall failed for MCP tool broken.", { name: "Error", stack: expect.any(String) }],
    ])
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private|extra\.ts|log sink/)
    log.mockRestore()
  })

  it("reports only the error class when the stack has no separate frames", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const error = Object.assign(new RangeError("details"), { code: "not an identifier", stack: "unstructured details" })
    const tools = { broken: defineMcpTool({ description: "Broken.", handler: () => { throw error } }) }
    await rpc({ tools }, "tools/call", { name: "broken" })
    expect(log.mock.calls).toEqual([["[vitehub] MCP tool broken failed.", { name: "RangeError" }]])
    log.mockRestore()
  })
})

describe("McpToolError", () => {
  it("answers the Agent with its message, logs nothing, and gives onToolCall the error with its cause", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const cause = new Error("upstream returned 503")
    const thrown = new McpToolError("Retry in a few minutes.", { cause })
    const onToolCall = vi.fn()
    const tools = { busy: defineMcpTool({ description: "Busy.", handler: () => { throw thrown } }) }
    const { body } = await rpc({ hooks: { onToolCall }, tools }, "tools/call", { name: "busy" })
    expect(body.result).toEqual({ content: [{ text: "Retry in a few minutes.", type: "text" }], isError: true })
    expect(log).not.toHaveBeenCalled()
    expect(onToolCall).toHaveBeenCalledWith(expect.objectContaining({ error: thrown, name: "busy" }))
    expect(onToolCall.mock.calls[0]?.[0].error.cause).toBe(cause)
    log.mockRestore()
  })

  it("shows its message even with a 5xx status, and from an async handler", async () => {
    const thrown = Object.assign(new McpToolError("The export is still running."), { status: 503 })
    const tools = { busy: defineMcpTool({ description: "Busy.", handler: async () => { throw thrown } }) }
    const { body } = await rpc({ tools }, "tools/call", { name: "busy" })
    expect(body.result).toEqual({ content: [{ text: "The export is still running.", type: "text" }], isError: true })
  })

  it("shows the message from a handler error created in another realm", async () => {
    const thrown: unknown = runInNewContext(`new (class McpToolError extends Error {
      name = "McpToolError"
    })("Retry in a few minutes.")`)
    const tools = { busy: defineMcpTool({ description: "Busy.", handler: () => { throw thrown } }) }
    const { body } = await rpc({ tools }, "tools/call", { name: "busy" })
    expect(body.result).toEqual({ content: [{ text: "Retry in a few minutes.", type: "text" }], isError: true })
  })

  it.each(["input", "output"] as const)("masks McpToolError with a 4xx status thrown by the %s schema", async (phase) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const thrown = Object.assign(new McpToolError("Internal validation details."), { status: 400 })
      const schema = z.object({ label: z.string().transform(() => { throw thrown }) })
      const handler = vi.fn(() => ({ label: "Report" }))
      const onToolCall = vi.fn()
      const broken = defineMcpTool({ description: "Broken.", input: phase === "input" ? schema : undefined, output: phase === "output" ? schema : undefined, handler })
      const { body } = await rpc({ hooks: { onToolCall }, tools: { broken } }, "tools/call", { arguments: { label: "Report" }, name: "broken" })
      expect(body.result).toEqual({ content: [{ text: "broken failed on the server.", type: "text" }], isError: true })
      expect(log.mock.calls).toEqual([["[vitehub] MCP tool broken failed.", { name: "McpToolError", stack: expect.any(String) }]])
      if (phase === "input") {
        expect(handler).not.toHaveBeenCalled()
        expect(onToolCall).not.toHaveBeenCalled()
      }
      else {
        expect(handler).toHaveBeenCalledOnce()
        expect(onToolCall).toHaveBeenCalledWith(expect.objectContaining({ error: thrown }))
      }
    }
    finally {
      log.mockRestore()
    }
  })

  it("still masks a plain error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const tools = { broken: defineMcpTool({ description: "Broken.", handler: () => { throw new Error("database password is wrong") } }) }
    const { body } = await rpc({ tools }, "tools/call", { name: "broken" })
    expect(body.result).toEqual({ content: [{ text: "broken failed on the server.", type: "text" }], isError: true })
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })
})

describe("tool output schemas", () => {
  const output = z.object({ sum: z.number(), label: z.string().transform(value => value.toUpperCase()) })
  const typed = (handler: () => unknown) => ({ typed: { description: "Typed.", output, handler } as McpToolDefinition })
  const call = (tools: Record<string, McpToolDefinition>, hooks?: McpHooks<unknown>) => rpc({ hooks, tools }, "tools/call", { name: "typed" })

  it("lists the JSON Schema of the output as outputSchema", async () => {
    const plain = { typed: defineMcpTool({ description: "Typed.", output: z.object({ sum: z.number() }), handler: () => ({ sum: 1 }) }) }
    const { body } = await rpc({ tools: plain }, "tools/list")
    expect(body.result.tools).toEqual([expect.objectContaining({ name: "typed", outputSchema: expect.objectContaining({ properties: { sum: { type: "number" } }, required: ["sum"], type: "object" }) })])
  })

  it("sends the value that the output schema produces as structured content and text", async () => {
    const { body } = await call(typed(() => ({ label: "ok", sum: 5 })))
    expect(body.result).toEqual({ content: [{ text: "{\"sum\":5,\"label\":\"OK\"}", type: "text" }], isError: false, structuredContent: { label: "OK", sum: 5 } })
  })

  it("transforms raw results before serializing them", async () => {
    const output = z.object({ count: z.bigint().transform(value => value.toString()).pipe(z.string()) })
    const typed = defineMcpTool({ description: "Count.", output, handler: () => ({ count: 5n }) })
    const { body } = await call({ typed })
    expect(body.result).toEqual({ content: [{ text: '{"count":"5"}', type: "text" }], isError: false, structuredContent: { count: "5" } })
  })

  it("uses transformed JSON text when a raw object has a content array", async () => {
    const output = z.object({ content: z.array(z.string().transform(value => value.toUpperCase())) })
    const typed = defineMcpTool({ description: "Labels.", output, handler: () => ({ content: ["ok"] }) })
    const { body } = await call({ typed })
    expect(body.result).toEqual({ content: [{ text: '{"content":["OK"]}', type: "text" }], isError: false, structuredContent: { content: ["OK"] } })
  })

  it("keeps a raw content field even when it looks like MCP content blocks", async () => {
    const output = z.object({ content: z.array(z.object({ type: z.string() })) })
    for (const content of [[], [{ type: "summary" }]]) {
      const typed = defineMcpTool({ description: "Summaries.", output, handler: () => ({ content }) })
      const { body } = await call({ typed })
      expect(body.result).toEqual({ content: [{ text: JSON.stringify({ content }), type: "text" }], isError: false, structuredContent: { content } })
    }
  })

  it("checks the structured content of a result with content blocks", async () => {
    const { body } = await call(typed(() => ({ content: [{ text: "Five", type: "text" }], structuredContent: { label: "ok", sum: 5 } })))
    expect(body.result).toEqual({ content: [{ text: "Five", type: "text" }], isError: false, structuredContent: { label: "OK", sum: 5 } })
  })

  it("answers a server failure when the result does not match, and gives the error to onToolCall", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const onToolCall = vi.fn()
    const { body } = await call(typed(() => ({ label: "ok", sum: "five" })), { onToolCall })
    expect(body.result).toEqual({ content: [{ text: "typed failed on the server.", type: "text" }], isError: true })
    expect(onToolCall).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ message: expect.stringMatching(/^The result of typed does not match its output schema: sum: /) }), name: "typed" }))
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })

  it("does not check a result with isError", async () => {
    const { body } = await call(typed(() => ({ content: [{ text: "No such lesson.", type: "text" }], isError: true })))
    expect(body.result).toEqual({ content: [{ text: "No such lesson.", type: "text" }], isError: true })
  })
})

describe("onRequest", () => {
  const seen = () => vi.fn<NonNullable<McpHooks<unknown>["onRequest"]>>()

  it("sees only the JSON-RPC error when a resource reply cannot be serialized", async () => {
    const onRequest = seen()
    const uri = "docs://fixture"
    const fixture = {
      uri,
      handler: () => ({ contents: [{ uri, text: "Fixture", _meta: { value: 1n } }] }),
    } satisfies McpResourceDefinition
    const { body } = await rpc({ hooks: { onRequest }, resources: { fixture } }, "resources/read", { uri })
    expect(body.error).toMatchObject({ code: -32603 })
    expect(onRequest.mock.calls.map(([request]) => request.error)).toEqual([body.error])
  })

  it("sees an ID-bearing request rejected for its protocol version", async () => {
    const onRequest = seen()
    const params = { example: true }
    const headers = { "mcp-protocol-version": "unsupported" }
    const { body, response } = await rpc({ hooks: { onRequest } }, "ping", params, headers)
    expect(response.status).toBe(400)
    expect(body.error).toMatchObject({ code: -32600 })
    expect(onRequest).toHaveBeenCalledTimes(1)
    expect(onRequest.mock.calls[0]?.[0]).toMatchObject({ method: "ping", params, error: body.error })
  })

  it("sees initialize with its params and result, and no caller", async () => {
    const onRequest = seen()
    await rpc({ hooks: { onRequest, resolveCaller: () => ({ team: "core" }) } }, "initialize", { clientInfo: { name: "client", version: "1" }, protocolVersion: "2025-11-25" })
    expect(onRequest).toHaveBeenCalledTimes(1)
    expect(onRequest).toHaveBeenCalledWith({
      caller: undefined,
      durationMs: expect.any(Number),
      event: expect.objectContaining({ req: expect.any(Request) }),
      method: "initialize",
      params: expect.objectContaining({ clientInfo: { name: "client", version: "1" } }),
      result: expect.objectContaining({ protocolVersion: "2025-11-25", serverInfo: expect.anything() }),
    })
  })

  it("sees tools/list with the tools it lists", async () => {
    const onRequest = seen()
    const { body } = await rpc({ hooks: { onRequest } }, "tools/list")
    expect(onRequest).toHaveBeenCalledTimes(1)
    expect(onRequest.mock.calls[0]?.[0]).toMatchObject({ method: "tools/list", result: { tools: [expect.objectContaining({ name: "add" }), expect.objectContaining({ name: "whoami" })] } })
    expect(body.result.tools).toHaveLength(2)
  })

  it("sees a call to an unknown tool as an error", async () => {
    const onRequest = seen()
    await rpc({ hooks: { onRequest } }, "tools/call", { name: "nope" })
    expect(onRequest).toHaveBeenCalledTimes(1)
    const request = onRequest.mock.calls[0]?.[0]
    expect(request).toMatchObject({ error: { code: -32602, message: expect.stringMatching(/^Unknown tool: nope/) }, method: "tools/call", params: { name: "nope" } })
    expect(request).not.toHaveProperty("result")
  })

  it("sees invalid arguments as a tool error on 2025-11-25 and as -32602 on older revisions", async () => {
    const onRequest = seen()
    const params = { arguments: { a: "2", b: 3 }, name: "add" }
    await rpc({ hooks: { onRequest } }, "tools/call", params, { "mcp-protocol-version": "2025-11-25" })
    await rpc({ hooks: { onRequest } }, "tools/call", params, { "mcp-protocol-version": "2025-06-18" })
    expect(onRequest.mock.calls[0]?.[0]).toMatchObject({ result: { isError: true } })
    expect(onRequest.mock.calls[1]?.[0]).toMatchObject({ error: { code: -32602 } })
  })

  it("sees a tool call once, with the resolved caller and the result by reference", async () => {
    const onRequest = seen()
    const resolveCaller = vi.fn(() => ({ team: "core" }))
    const { body } = await rpc({ hooks: { onRequest, resolveCaller } }, "tools/call", { arguments: { a: 2, b: 3 }, name: "add" })
    expect(onRequest).toHaveBeenCalledTimes(1)
    expect(resolveCaller).toHaveBeenCalledTimes(1)
    expect(onRequest.mock.calls[0]?.[0]).toMatchObject({ caller: { team: "core" }, method: "tools/call", result: body.result })
  })

  it("does not call resolveCaller or resolveTools to observe", async () => {
    const onRequest = seen()
    const resolveCaller = vi.fn(() => ({ team: "core" }))
    const resolveTools = vi.fn(({ tools: all }: { tools: Record<string, McpToolDefinition> }) => all)
    await rpc({ hooks: { onRequest, resolveCaller, resolveTools } }, "ping")
    expect(onRequest).toHaveBeenCalledTimes(1)
    expect(resolveCaller).not.toHaveBeenCalled()
    expect(resolveTools).not.toHaveBeenCalled()
  })

  it("sees the signed-in caller of every request when there is no resolveCaller", async () => {
    const onRequest = seen()
    const caller = { clientId: undefined, clientName: "Script", scopes: [], user: { id: "u1", name: "Ada" } }
    const verify = async () => [{ code: "AUTH_MCP_TOKEN_INVALID", message: "Not an access token." }, undefined] as const
    const keyed = { hooks: { onRequest, verifyToken: () => caller }, verify }
    await rpc(keyed, "initialize", { protocolVersion: "2025-11-25" }, { authorization: "Bearer key" })
    await rpc(keyed, "tools/list", undefined, { authorization: "Bearer key" })
    expect(onRequest.mock.calls.map(([request]) => request.caller)).toEqual([caller, caller])
  })

  it("does not run for a notification", async () => {
    const onRequest = seen()
    const handler = createMcpHandler({ hooks: { onRequest }, name: "fixture", route: "/mcp", tools: { add } })
    const response = await handler(event({ jsonrpc: "2.0", method: "notifications/initialized" }))
    expect(response.status).toBe(202)
    expect(onRequest).not.toHaveBeenCalled()
  })

  it("logs an error of onRequest without changing the answer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const onRequest = vi.fn(() => { throw new Error("log sink is down") })
    const { body } = await rpc({ hooks: { onRequest } }, "tools/call", { arguments: { a: 2, b: 3 }, name: "add" })
    expect(body.result).toEqual({ content: [{ text: "{\"sum\":5}", type: "text" }], isError: false, structuredContent: { sum: 5 } })
    expect(log.mock.calls).toEqual([["[vitehub] MCP request observer failed.", { name: "Error", stack: expect.any(String) }]])
    log.mockRestore()
  })
})

describe("tool call meta", () => {
  const echo = (handler: (meta: unknown) => unknown) => ({ echo: defineMcpTool({ description: "Echo.", handler: (_input, { meta }) => handler(meta) }) })

  it("reaches the handler and onToolCall", async () => {
    const onToolCall = vi.fn()
    const handler = vi.fn(() => "ok")
    await rpc({ hooks: { onToolCall }, tools: echo(handler) }, "tools/call", { _meta: { progressToken: "p1" }, name: "echo" })
    expect(handler).toHaveBeenCalledWith({ progressToken: "p1" })
    expect(onToolCall).toHaveBeenCalledWith(expect.objectContaining({ meta: { progressToken: "p1" }, name: "echo" }))
  })

  it("is undefined when _meta is not an object", async () => {
    const onToolCall = vi.fn()
    const handler = vi.fn(() => "ok")
    for (const meta of ["text", 3, ["a"], null]) await rpc({ hooks: { onToolCall }, tools: echo(handler) }, "tools/call", { _meta: meta, name: "echo" })
    expect(handler.mock.calls).toEqual([[undefined], [undefined], [undefined], [undefined]])
    expect(onToolCall.mock.calls[0]?.[0]).not.toHaveProperty("meta")
  })
})

describe("resolveTools", () => {
  const signedIn = { clientId: "client", clientName: "Claude Code", scopes: [], user: { id: "u1", name: "Ada" } }
  const verify = async () => [undefined, signedIn] as const
  const search = defineMcpTool({ description: "Search.", input: z.object({ group: z.string() }), handler: ({ group }) => `Searched ${group}` })
  const admin = defineMcpTool({ description: "Admin.", handler: () => "admin" })
  const tools = { admin, search }

  it("hides a tool from the list and from a call", async () => {
    const resolveTools = ({ tools: all }: { tools: Record<string, McpToolDefinition> }) => ({ search: all.search! })
    const listed = await rpc({ hooks: { resolveTools }, tools, verify }, "tools/list")
    expect(listed.body.result.tools).toEqual([expect.objectContaining({ name: "search" })])
    const called = await rpc({ hooks: { resolveTools }, tools, verify }, "tools/call", { name: "admin" })
    expect(called.body.error).toMatchObject({ code: -32602, message: expect.stringMatching(/^Unknown tool: admin/) })
  })

  it("serves only public resolved tools on the separate public route", async () => {
    const info = defineMcpTool({ access: "public", description: "Info.", handler: () => "info" })
    const preview = defineMcpTool({ description: "Preview.", handler: () => "preview" })
    const resolveTools = () => ({ info, preview })
    const options = { hooks: { resolveTools }, publicRoute: "/mcp/public", route: "/mcp/public", tools: { info } }
    const listed = await rpc(options, "tools/list")
    expect(listed.body.result.tools).toEqual([expect.objectContaining({ name: "info" })])
    const called = await rpc(options, "tools/call", { name: "preview" })
    expect(called.body.error).toMatchObject({ code: -32602 })
  })

  it("replaces an input schema for the request, and the call checks the new schema", async () => {
    const resolveTools = ({ caller, tools: all }: { caller: unknown, tools: Record<string, McpToolDefinition> }) => ({
      ...all,
      search: { ...all.search!, input: z.object({ group: z.enum((caller as { groups: string[] }).groups) }) },
    })
    const hooks = { resolveCaller: () => ({ groups: ["north", "south"] }), resolveTools }
    const listed = await rpc({ hooks, tools, verify }, "tools/list")
    expect(listed.body.result.tools).toContainEqual(expect.objectContaining({ inputSchema: expect.objectContaining({ properties: { group: expect.objectContaining({ enum: ["north", "south"] }) } }), name: "search" }))
    const good = await rpc({ hooks, tools, verify }, "tools/call", { arguments: { group: "north" }, name: "search" })
    expect(good.body.result.content).toEqual([{ text: "Searched north", type: "text" }])
    const bad = await rpc({ hooks, tools, verify }, "tools/call", { arguments: { group: "east" }, name: "search" }, { "mcp-protocol-version": "2025-11-25" })
    expect(bad.body.result).toMatchObject({ content: [{ text: expect.stringMatching(/^Invalid arguments for search: group: /) }], isError: true })
  })

  it("adds a tool, and applies the scopes of the returned definitions", async () => {
    const extra = defineMcpTool({ description: "Extra.", scopes: ["extra:read"], handler: () => "extra" })
    const hooks = { resolveTools: ({ tools: all }: { tools: Record<string, McpToolDefinition> }) => ({ ...all, extra }) }
    const approved = async (): Promise<McpVerifyResult> => [undefined, { ...signedIn, scopes: ["extra:read"] }]
    const listed = await rpc({ hooks, tools, verify: approved }, "tools/list")
    expect(listed.body.result.tools).toContainEqual(expect.objectContaining({ name: "extra", securitySchemes: [{ scopes: ["extra:read"], type: "oauth2" }] }))
    expect((await rpc({ hooks, tools, verify }, "tools/list")).body.result.tools).not.toContainEqual(expect.objectContaining({ name: "extra" }))
    const called = await rpc({ hooks, tools, verify }, "tools/call", { name: "extra" })
    expect(called.response.status).toBe(403)
  })

  it("runs once for tools/list and tools/call, after the caller, with the method, and not for other methods", async () => {
    const resolveTools = vi.fn(({ tools: all }: { tools: Record<string, McpToolDefinition> }) => all)
    const resolveCaller = vi.fn(() => ({ team: "core" }))
    const options = { hooks: { resolveCaller, resolveTools }, prompts: { brief: { handler: () => "Brief" } as McpPromptDefinition<undefined> }, tools, verify }
    for (const method of ["initialize", "ping", "prompts/list", "prompts/get"]) await rpc(options, method, method === "prompts/get" ? { name: "brief" } : undefined)
    expect(resolveTools).not.toHaveBeenCalled()
    await rpc(options, "tools/list")
    await rpc(options, "tools/call", { arguments: { group: "north" }, name: "search" })
    expect(resolveTools).toHaveBeenCalledTimes(2)
    expect(resolveTools.mock.calls.map(([context]) => (context as unknown as { method: string }).method)).toEqual(["tools/list", "tools/call"])
    expect(resolveTools).toHaveBeenCalledWith({ caller: { team: "core" }, event: expect.objectContaining({ req: expect.any(Request) }), method: "tools/list", tools })
  })

  it("does not run for a request without a valid token", async () => {
    const resolveTools = vi.fn(({ tools: all }: { tools: Record<string, McpToolDefinition> }) => all)
    const missing = async () => [{ code: "AUTH_MCP_TOKEN_MISSING", message: "No token." }, undefined] as const
    expect((await rpc({ hooks: { resolveTools }, tools, verify: missing }, "tools/list")).response.status).toBe(401)
    expect(resolveTools).not.toHaveBeenCalled()
  })

  it("refuses the request with the message of a 4xx error", async () => {
    const resolveTools = () => { throw new HTTPError({ message: "Join a team first.", status: 403 }) }
    const { body } = await rpc({ hooks: { resolveTools }, tools, verify }, "tools/list")
    expect(body.error).toMatchObject({ message: "Join a team first." })
  })

  it("logs another error and fails the request", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const resolveTools = () => { throw new Error("database password is wrong") }
    const { body } = await rpc({ hooks: { resolveTools }, tools, verify }, "tools/list")
    expect(body.error).toMatchObject({ code: -32603, message: "The request failed on the server." })
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })
})

describe("in-process calls", () => {
  const missing = async () => [{ code: "AUTH_MCP_TOKEN_MISSING", message: "The request has no access token." }, undefined] as const
  const agentCaller: McpToolCaller = { clientId: undefined, clientName: "support", scopes: [], user: { id: "u1", name: "Ada" } }
  const scopesOf = defineMcpTool({ description: "The scopes of the caller.", scopes: ["notes:write"], handler: (_input, { caller }) => caller ? caller.scopes.join(" ") : "none" })
  const hello = defineMcpTool({ description: "Say hello.", access: "public", handler: (_input, { caller }) => caller ? `Hello ${caller.user.name}` : "Hello guest" })
  const options = { name: "fixture", publicRoute: "/mcp/public", route: "/mcp", tools: { hello, scopes_of: scopesOf, whoami }, verify: missing }
  const call = (method: string, params?: unknown) => event({ id: 1, jsonrpc: "2.0", method, ...(params ? { params } : {}) })

  it("serves the given caller with every declared scope, while a network request without a token gets 401", async () => {
    const handler = createMcpHandler(options)
    expect(handler.route).toBe("/mcp")
    expect((await handler(call("tools/list"))).status).toBe(401)
    const listed = await (await handler.serveInProcess(call("tools/list"), agentCaller)).json() as Answer
    expect(listed.result.tools).toHaveLength(3)
    const whoamiAnswer = await (await handler.serveInProcess(call("tools/call", { name: "whoami" }), agentCaller)).json() as Answer
    expect(whoamiAnswer.result.content[0]!.text).toBe("Hello Ada")
    const scopes = await (await handler.serveInProcess(call("tools/call", { name: "scopes_of" }), agentCaller)).json() as Answer
    expect(scopes.result).toMatchObject({ content: [{ text: "notes:write" }], isError: false })
  })

  it("serves an anonymous caller only the public tools when the server checks tokens", async () => {
    const handler = createMcpHandler(options)
    const listed = await (await handler.serveInProcess(call("tools/list"), undefined)).json() as Answer
    expect(listed.result.tools).toEqual([expect.objectContaining({ name: "hello" })])
    const refused = await (await handler.serveInProcess(call("tools/call", { name: "whoami" }), undefined)).json() as Answer
    expect(refused.error?.message ?? refused.result.content[0]?.text).toMatch(/whoami/)
    const greeted = await (await handler.serveInProcess(call("tools/call", { name: "hello" }), undefined)).json() as Answer
    expect(greeted.result.content[0]!.text).toBe("Hello guest")
  })

  it("serves an anonymous caller every tool when the server checks no tokens", async () => {
    const handler = createMcpHandler({ name: "fixture", route: "/mcp", tools: { add, whoami } })
    const listed = await (await handler.serveInProcess(call("tools/list"), undefined)).json() as Answer
    expect(listed.result.tools).toHaveLength(2)
  })

  it("passes the in-process caller through resolveCaller and onToolCall", async () => {
    const resolveCaller = vi.fn(({ caller }: { caller: McpToolCaller | undefined }) => ({ ...caller, user: { ...caller?.user, name: "Ada from the team" } }))
    const onToolCall = vi.fn()
    const handler = createMcpHandler({ ...options, hooks: { onToolCall, resolveCaller } })
    const answer = await (await handler.serveInProcess(call("tools/call", { name: "whoami" }), agentCaller)).json() as Answer
    expect(answer.result.content[0]!.text).toBe("Hello Ada from the team")
    expect(resolveCaller).toHaveBeenCalledWith(expect.objectContaining({ caller: expect.objectContaining({ clientName: "support", user: { id: "u1", name: "Ada" } }) }))
    expect(onToolCall).toHaveBeenCalledWith(expect.objectContaining({ name: "whoami" }))
  })
})

describe("tool schema caching", () => {
  function spiedValibotSchema<TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>>(schema: TSchema) {
    const standard = toStandardJsonSchema(schema)
    const input = vi.fn(standard["~standard"].jsonSchema.input)
    const output = vi.fn(standard["~standard"].jsonSchema.output)
    return {
      input,
      output,
      schema: {
        ...standard,
        "~standard": {
          ...standard["~standard"],
          jsonSchema: { input, output },
        },
      },
    }
  }

  const callRpc = async (handler: ReturnType<typeof createMcpHandler>, method: string, params?: unknown) => {
    const response = await handler(event({ id: 1, jsonrpc: "2.0", method, ...(params ? { params } : {}) }, { "mcp-protocol-version": "2025-11-25" }))
    return await response.json() as Answer
  }

  it("stops serving static entries when public access is revoked", async () => {
    const tool: McpToolDefinition = { access: "public", description: "Info.", handler: () => "info" }
    const prompt: McpPromptDefinition<undefined> = { access: "public", handler: () => "brief" }
    const resource: McpResourceDefinition = { access: "public", uri: "docs://info", handler: () => "docs" }
    const handler = createMcpHandler({
      name: "fixture",
      route: "/mcp",
      publicRoute: "/mcp",
      tools: { tool },
      prompts: { prompt },
      resources: { resource },
    })
    const requests = () => Promise.all([
      callRpc(handler, "tools/call", { name: "tool" }),
      callRpc(handler, "prompts/get", { name: "prompt" }),
      callRpc(handler, "resources/read", { uri: resource.uri }),
    ])
    for (const response of await requests()) expect(response.result).toBeDefined()
    tool.access = undefined
    prompt.access = undefined
    resource.access = undefined
    for (const response of await requests()) expect.soft(response.error).toBeDefined()
  })

  it("converts schemas once when resolveTools reuses tool definitions or shared schema objects", async () => {
    const input = spiedValibotSchema(v.object({ query: v.string() }))
    const output = spiedValibotSchema(v.object({ count: v.number() }))
    const search = defineMcpTool({
      title: "Search",
      description: "Search items.",
      input: input.schema,
      output: output.schema,
      handler: () => ({ count: 1 }),
    })

    let request = 0
    const reused = createMcpHandler({
      name: "fixture",
      route: "/mcp",
      tools: { search },
      hooks: { resolveTools: ({ tools: all }) => ({ ...all }) },
    })
    for (let i = 0; i < 3; i++) {
      const body = await callRpc(reused, "tools/list")
      expect(body.result.tools).toEqual([expect.objectContaining({
        name: "search",
        title: "Search",
        description: "Search items.",
        inputSchema: expect.objectContaining({ properties: { query: { type: "string" } }, required: ["query"], type: "object" }),
        outputSchema: expect.objectContaining({ properties: { count: { type: "number" } }, required: ["count"], type: "object" }),
      })])
    }
    expect(input.input).toHaveBeenCalledTimes(1)
    expect(output.output).toHaveBeenCalledTimes(1)

    const wrapped = createMcpHandler({
      name: "fixture",
      route: "/mcp",
      tools: { search },
      hooks: {
        resolveTools: ({ tools: all }) => ({
          search: { ...all.search!, description: `Search #${++request}`, title: `Search ${request}` },
        }),
      },
    })
    for (let i = 1; i <= 3; i++) {
      const body = await callRpc(wrapped, "tools/list")
      expect(body.result.tools).toEqual([expect.objectContaining({
        name: "search",
        title: `Search ${i}`,
        description: `Search #${i}`,
        inputSchema: expect.objectContaining({ properties: { query: { type: "string" } }, type: "object" }),
      })])
    }
    expect(input.input).toHaveBeenCalledTimes(1)
    expect(output.output).toHaveBeenCalledTimes(1)
  })

  it("does not generate JSON Schemas on tools/call for static or resolved tools", async () => {
    const input = spiedValibotSchema(v.object({ query: v.string() }))
    const output = spiedValibotSchema(v.object({ query: v.string() }))
    const search = defineMcpTool({
      description: "Search items.",
      input: input.schema,
      output: output.schema,
      handler: ({ query }) => ({ query }),
    })

    const staticHandler = createMcpHandler({ name: "fixture", route: "/mcp", tools: { search } })
    const staticCall = await callRpc(staticHandler, "tools/call", { name: "search", arguments: { query: "abc" } })
    expect(staticCall.result).toEqual({ content: [{ text: "{\"query\":\"abc\"}", type: "text" }], isError: false, structuredContent: { query: "abc" } })

    const resolvedHandler = createMcpHandler({
      name: "fixture",
      route: "/mcp",
      tools: { search },
      hooks: { resolveTools: ({ tools: all }) => ({ search: { ...all.search! } }) },
    })
    const resolvedCall = await callRpc(resolvedHandler, "tools/call", { name: "search", arguments: { query: "xyz" } })
    expect(resolvedCall.result).toEqual({ content: [{ text: "{\"query\":\"xyz\"}", type: "text" }], isError: false, structuredContent: { query: "xyz" } })

    const invalidCall = await callRpc(resolvedHandler, "tools/call", { name: "search", arguments: { query: 42 } })
    expect(invalidCall.result.isError).toBe(true)
    expect(input.input).not.toHaveBeenCalled()
    expect(output.output).not.toHaveBeenCalled()
  })

  it("reflects changes to description, title, metadata, schema, and auth mode immediately", async () => {
    const firstInput = spiedValibotSchema(v.object({ a: v.string() }))
    const secondInput = spiedValibotSchema(v.object({ b: v.number() }))
    const mutable: McpToolDefinition = {
      title: "V1",
      description: "First version.",
      input: firstInput.schema,
      annotations: { readOnlyHint: true },
      _meta: { version: 1 },
      access: "public",
      scopes: ["items:read"],
      handler: () => "ok",
    }

    const signedIn: McpToolCaller = { clientId: "client", clientName: "Test", scopes: ["items:read", "items:write"], user: { id: "u1" } }
    const verify = async (): Promise<McpVerifyResult> => [undefined, signedIn]
    const optionalHandler = createMcpHandler({
      name: "fixture",
      route: "/mcp",
      optional: true,
      verify,
      tools: { item: mutable },
      hooks: { resolveTools: ({ tools: all }) => all },
    })

    const before = await callRpc(optionalHandler, "tools/list")
    expect(before.result.tools).toEqual([expect.objectContaining({
      name: "item",
      title: "V1",
      description: "First version.",
      annotations: { readOnlyHint: true },
      _meta: { version: 1, securitySchemes: [{ type: "noauth" }, { type: "oauth2", scopes: ["items:read"] }] },
      securitySchemes: [{ type: "noauth" }, { type: "oauth2", scopes: ["items:read"] }],
      inputSchema: expect.objectContaining({ properties: { a: { type: "string" } }, type: "object" }),
    })])

    mutable._meta!.version = 3
    const updated = await callRpc(optionalHandler, "tools/list")
    expect(updated.result.tools[0]).toMatchObject({
      _meta: { version: 3, securitySchemes: [{ type: "noauth" }, { type: "oauth2", scopes: ["items:read"] }] },
    })

    mutable.title = "V2"
    mutable.description = "Second version."
    mutable.input = secondInput.schema
    mutable.annotations = { destructiveHint: true }
    mutable._meta = { version: 2 }
    mutable.access = undefined
    mutable.scopes = ["items:write"]

    const after = await callRpc(optionalHandler, "tools/list")
    expect(after.result.tools).toEqual([expect.objectContaining({
      name: "item",
      title: "V2",
      description: "Second version.",
      annotations: { destructiveHint: true },
      _meta: { version: 2, securitySchemes: [{ type: "oauth2", scopes: ["items:write"] }] },
      securitySchemes: [{ type: "oauth2", scopes: ["items:write"] }],
      inputSchema: expect.objectContaining({ properties: { b: { type: "number" } }, type: "object" }),
    })])

    const openHandler = createMcpHandler({ name: "fixture", route: "/mcp", tools: { item: mutable } })
    const openListed = await callRpc(openHandler, "tools/list")
    expect(openListed.result.tools).toEqual([expect.objectContaining({
      name: "item",
      _meta: { version: 2 },
    })])
    expect(openListed.result.tools[0]).not.toHaveProperty("securitySchemes")
    expect(firstInput.input).toHaveBeenCalledTimes(1)
    expect(secondInput.input).toHaveBeenCalledTimes(1)
  })
})

describe("toMcpToolResult", () => {
  it("sends a string as text and keeps a result that has content blocks", () => {
    expect(toMcpToolResult("hi")).toEqual({ content: [{ text: "hi", type: "text" }], isError: false })
    const image = { content: [{ data: "AAAA", mimeType: "image/png", type: "image" }], isError: false }
    expect(toMcpToolResult(image)).toEqual(image)
    expect(toMcpToolResult([1, 2])).toEqual({ content: [{ text: "[1,2]", type: "text" }], isError: false })
  })
})

describe("lazy resolution for large MCP catalogs", () => {
  it("resolves only the requested tool, prompt, or resource and preserves unknown-item error codes", async () => {
    const tools: Record<string, McpToolDefinition> = {}
    for (let index = 0; index < 100; index += 1) {
      tools[`tool_${index}`] = defineMcpTool({
        description: `Tool ${index}.`,
        input: z.object({ n: z.number() }),
        handler: ({ n }) => ({ index, n }),
      })
    }
    const prompts: Record<string, McpPromptDefinition> = {
      greet: { description: "Greet.", handler: () => "Hello" },
    }
    const resources: Record<string, McpResourceDefinition> = {
      doc: { uri: "docs://guide", handler: () => "Guide" },
      item: {
        uriTemplate: "items://{id}",
        list: () => [{ uri: "items://1" }],
        handler: (_uri, { variables }) => `Item ${variables.id}`,
      },
    }
    const handler = createMcpHandler({ name: "large", route: "/mcp", tools, prompts, resources })
    const call = async (method: string, params?: unknown) => {
      const response = await handler(event({ id: 1, jsonrpc: "2.0", method, ...(params ? { params } : {}) }))
      return await response.json() as Answer
    }

    expect((await call("tools/call", { arguments: { n: 7 }, name: "tool_99" })).result.content).toEqual([{ text: '{"index":99,"n":7}', type: "text" }])
    expect((await call("tools/call", { name: "missing_tool" })).error?.code).toBe(-32602)
    expect((await call("prompts/get", { name: "greet" })).result.messages).toEqual([{ content: { text: "Hello", type: "text" }, role: "user" }])
    expect((await call("prompts/get", { name: "missing_prompt" })).error?.code).toBe(-32602)
    expect((await call("prompts/get", { name: "" })).error?.code).toBe(-32602)
    expect((await call("resources/read", { uri: "docs://guide" })).result.contents).toEqual([{ text: "Guide", uri: "docs://guide" }])
    expect((await call("resources/read", { uri: "items://42" })).result.contents).toEqual([{ text: "Item 42", uri: "items://42" }])
    expect((await call("resources/read", { uri: "items://missing/extra" })).error?.code).toBe(-32002)
    expect((await call("resources/list")).result.resources).toEqual([
      { name: "doc", uri: "docs://guide" },
      { name: "items://1", uri: "items://1" },
    ])
  })
})
