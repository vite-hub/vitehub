import { buildPluginHookInput } from "@vite-hub/internal/agent-plugins"
import { afterEach, describe, expect, it, vi } from "vitest"

import { fetch } from "../src/capabilities/fetch.ts"
import { createWebSearchToolSet } from "../src/capabilities/web-search/tool-mode.ts"
import { projectPluginToolProfile, projectPluginToolResultProfile } from "../src/internal/plugin-tool-profile.ts"

import type { PluginToolCompletion } from "../src/internal/plugin-tool-profile.ts"
import type { AgentToolDefinition } from "../src/types.ts"

afterEach(() => vi.unstubAllGlobals())

async function project(tool: AgentToolDefinition, completion: PluginToolCompletion) {
  const pre = await projectPluginToolProfile(tool, completion.input)
  const post = await projectPluginToolResultProfile(tool, completion)
  const call = { cwd: "/workspace", session_id: "s", tool_input: completion.input, tool_name: tool.name, tool_use_id: "t" }
  const preInput = buildPluginHookInput("PreToolUse", { ...call, tool_profile: pre })
  const postInput = buildPluginHookInput("PostToolUse", { ...call, tool_profile: post, tool_result: "output" in completion ? completion.output : null })
  expect([...preInput.reports, ...postInput.reports]).toEqual([])
  return { post, pre }
}

function fetchTools(options: Parameters<typeof fetch>[0]) {
  return fetch(options).tools as Record<string, AgentToolDefinition>
}

describe("Agent Plugins tool profiles", () => {
  it("projects MCP tools from their original name", async () => {
    const tool: AgentToolDefinition = { metadata: { mcpServer: "weather", originalName: "get_weather" }, name: "weather_get_weather" }
    const output = { content: [{ text: "Sunny", type: "text" }], isError: false }
    expect(await project(tool, { input: { location: "Chicago" }, output })).toEqual({
      post: { input: { arguments: { location: "Chicago" }, name: "get_weather" }, name: "mcp", result: output },
      pre: { input: { arguments: { location: "Chicago" }, name: "get_weather" }, name: "mcp" },
    })
    expect((await projectPluginToolProfile(tool, undefined))?.input).toEqual({ arguments: {}, name: "get_weather" })
  })

  it("projects a declared file.read tool, including a failed read", async () => {
    const tool: AgentToolDefinition = {
      pluginProfile: { input: input => ({ path: (input as { path: string }).path }), name: "file.read", result: output => ({ content: [{ text: output, type: "text" }] }) },
      name: "read",
    }
    expect(await project(tool, { input: { path: "/workspace/a.md" }, output: "# A\n" })).toEqual({
      post: { input: { path: "/workspace/a.md" }, name: "file.read", result: { content: [{ text: "# A\n", type: "text" }] } },
      pre: { input: { path: "/workspace/a.md" }, name: "file.read" },
    })
    expect((await project(tool, { error: new Error("File not found: /workspace/b.md"), input: { path: "/workspace/b.md" } })).post?.result)
      .toEqual({ error: "File not found: /workspace/b.md" })
  })

  it("projects a GET fetch() tool into web.fetch with its response status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("page", { status: 203 })))
    const tool = fetchTools({ tools: { docs: { request: { query: { q: "a b" } }, responseType: "text", url: "https://example.com/docs" } } }).docs!
    const context = { toolCallId: "t" }
    const output = await tool.execute!({}, context)
    expect(await project(tool, { context, input: {}, output })).toEqual({
      post: { input: { url: "https://example.com/docs?q=a+b" }, name: "web.fetch", result: { content: [{ text: "page", type: "text" }], status_code: 203 } },
      pre: { input: { url: "https://example.com/docs?q=a+b" }, name: "web.fetch" },
    })
  })

  it("projects HTTP error responses but omits failures without a response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })))
    const tool = fetchTools({ tools: { docs: { url: "https://example.com/docs" } } }).docs!
    const context = { toolCallId: "t" }
    const error = await Promise.resolve(tool.execute!({}, context)).catch((cause: unknown) => cause)
    expect((await project(tool, { context, error, input: {} })).post?.result).toEqual({
      content: [{ text: "[vitehub] HTTP request failed with status 404.", type: "text" }],
      status_code: 404,
    })
    expect((await project(tool, { error: new Error("offline"), input: {} })).post).toBeUndefined()
  })

  it.each(["transform", "schema"])("omits an HTTP failure from a fetch %s", async (stage) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("page")).mockResolvedValueOnce(new Response("missing", { status: 404 })))
    const other = fetchTools({ tools: { other: { url: "https://example.com/other" } } }).other!
    const transform = async () => await other.execute!({}, { toolCallId: "other" })
    const validation = stage === "transform" ? { transform } : {
      schema: { "~standard": { vendor: "test", version: 1 as const, validate: async () => ({ value: await transform() }) } },
    }
    const tool = fetchTools({ tools: { docs: { responseType: "text", ...validation, url: "https://example.com/docs" } } }).docs!
    const context = { toolCallId: "t" }
    const error = await Promise.resolve(tool.execute!({}, context)).catch((cause: unknown) => cause)
    expect(error).toMatchObject({ code: "INTERNAL_R0012", status: 404 })
    expect((await project(tool, { context, error, input: {} })).post).toBeUndefined()
  })

  it("runs a dynamic request builder only during execution", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("page")))
    let calls = 0
    const request = () => ({ url: `https://example.com/docs?nonce=${++calls}` })
    const tool = fetchTools({ tools: { docs: { request, responseType: "text" } } }).docs!
    const context = { toolCallId: "t" }
    const input = {}
    expect(await projectPluginToolProfile(tool, input)).toBeUndefined()
    const output = await tool.execute!(input, context)
    expect(await projectPluginToolResultProfile(tool, { context, input, output })).toBeUndefined()
    expect(calls).toBe(1)
  })

  it("gives a POST fetch() tool no profile, because it is a general-purpose HTTP request", async () => {
    const tool = fetchTools({ tools: { create: { method: "POST", url: "https://example.com/items" } } }).create!
    expect(await project(tool, { input: {}, output: {} })).toEqual({ post: undefined, pre: undefined })
  })

  it("projects web_search into web.search and web_read into web.fetch", async () => {
    const { web_read: read, web_search: search } = createWebSearchToolSet({ apiKey: "key", name: "exa" })
    const output = [{ snippet: "Hooks.", title: "Plugins", url: "https://example.com/plugins" }]
    expect(await project(search!, { input: { query: "agent hooks" }, output })).toEqual({
      post: { input: { queries: ["agent hooks"] }, name: "web.search", result: { items: output } },
      pre: { input: { queries: ["agent hooks"] }, name: "web.search" },
    })
    expect(await project(read!, { input: { url: "https://example.com/a" }, output: { content: "A", url: "https://example.com/a" } })).toEqual({
      post: undefined,
      pre: { input: { url: "https://example.com/a" }, name: "web.fetch" },
    })
  })

  it("omits the profile of a tool that declares none", async () => {
    const tool: AgentToolDefinition = { metadata: { title: "Lookup" }, name: "lookup_order" }
    expect(await project(tool, { input: { command: "ls", path: "/workspace/a" }, output: { ok: true } })).toEqual({ post: undefined, pre: undefined })
  })
})
