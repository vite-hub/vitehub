import { createAgentEnvIdentity } from "../src/internal/env-identity.ts"
import { expect, it, vi } from "vitest"

import { defineConnection } from "../../connections/src/definition.ts"
import { createConnectionsRuntime } from "../../connections/src/runtime.ts"
import { connect, createTestRuntime, mailConnection, testProvider } from "../../connections/test/helpers.ts"
import { resolveAgentCapabilities } from "../src/capability-runtime.ts"
import { mcp } from "../src/capabilities/mcp.ts"
import { defineAgent } from "../src/index.ts"
import { runAgentWithContext, streamAgentInline } from "../src/internal/agent-run.ts"
import { streamAgentOutputToEvents } from "../src/agent-output.ts"
import { getAgentTelemetryConfiguration, setAgentTelemetryConfiguration } from "../src/internal/agent-telemetry.ts"
import { createAgentInvocationContextStore } from "../src/invocation-context.ts"

import type { ConnectionsRuntime } from "../../connections/src/runtime.ts"
import type { ConnectionOAuthDefinition } from "../../connections/src/types.ts"
import type { McpCapabilityOptions } from "../src/mcp/types.ts"
import type { AgentInvocationContextStore } from "../src/types.ts"

it.each([undefined, true, false])("discovers MCP tools only with immediate Connection access: %s", async (approve) => {
  const definition = mailConnection({ "agent:agent": { read: true, write: ["fetch"], approve } })
  const test = createTestRuntime(definition)
  const methods: string[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (String(input) === "https://auth.example.com/token") return test.provider.fetch(input, init)
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer access-token-secret-1")
    if (init?.method !== "POST") return new Response(null, { status: 405 })
    const message = JSON.parse(String(init.body)) as { id?: number, method: string }
    methods.push(message.method)
    if (message.id === undefined) return new Response(null, { status: 202 })
    const result = message.method === "initialize"
      ? { capabilities: { tools: {} }, protocolVersion: "2025-06-18", serverInfo: { name: "fake", version: "1" } }
      : { tools: [{ inputSchema: { type: "object", properties: {} }, name: "search" }] }
    return Response.json({ id: message.id, jsonrpc: "2.0", result })
  }
  const connections = createConnectionsRuntime({ definitions: { mail: definition }, fetch, store: test.store })
  await connect({ ...test, runtime: connections })
  const resolve = () => resolveAgentCapabilities({
    capabilities: [mcp({ servers: { mail: { connection: "mail", transport: { type: "http", url: "https://mail.example.com/mcp" } } } })],
  }, {
    agentIdentity: createAgentEnvIdentity({ name: "agent" }),
    capabilities: { connections: { runtime: () => connections } },
    memo: vi.fn(), runtime: "unknown", runtimeConfig: {}, waitUntil: vi.fn(),
  }, {})
  if (approve === false) {
    const resolved = await resolve()
    try {
      expect(resolved.tools?.mcp_mail_search).toBeDefined()
      expect(methods).toContain("initialize")
      expect(methods).toContain("tools/list")
    }
    finally { await resolved.close() }
  }
  else {
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(resolve()).rejects.toThrow(/immediate access|approve: false/)
    }
    expect(methods).toEqual([])
  }
  expect((await connections.approvals({ status: "pending" })).approvals).toEqual([])
})

function mcpEndpointConnection(): ConnectionOAuthDefinition {
  return defineConnection({
    access: { "agent:agent": { read: true, write: ["fetch"], approve: false } },
    provider: { ...testProvider(), mcp: "https://mcp.example.com/mcp" },
    scopes: ["mail.modify"],
  }) as ConnectionOAuthDefinition
}

function fakeMcpServer(test: ReturnType<typeof createTestRuntime>) {
  const urls: string[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (String(input) === "https://auth.example.com/token") return test.provider.fetch(input, init)
    urls.push(String(input))
    if (init?.method !== "POST") return new Response(null, { status: 405 })
    const message = JSON.parse(String(init.body)) as { id?: number, method: string }
    if (message.id === undefined) return new Response(null, { status: 202 })
    const result = message.method === "initialize"
      ? { capabilities: { tools: {} }, protocolVersion: "2025-06-18", serverInfo: { name: "fake", version: "1" } }
      : { tools: ["search", "send"].map(name => ({ inputSchema: { type: "object", properties: {} }, name })) }
    return Response.json({ id: message.id, jsonrpc: "2.0", result })
  }
  return { fetch, urls }
}

function resolveWith(connections: ConnectionsRuntime, servers: McpCapabilityOptions["servers"], options: Omit<McpCapabilityOptions, "servers"> = {}, context?: AgentInvocationContextStore) {
  return resolveAgentCapabilities({ capabilities: [mcp({ ...options, servers })] }, {
    agentIdentity: createAgentEnvIdentity({ name: "agent" }),
    capabilities: { connections: { runtime: () => connections } },
    memo: vi.fn(), runtime: "unknown", runtimeConfig: {}, waitUntil: vi.fn(),
  }, {}, undefined, "read", context ? { context } : undefined)
}

it.each(["run", "stream"] as const)("registers the child Agent identity before %s MCP discovery", async (mode) => {
  const definition = mcpEndpointConnection()
  const test = createTestRuntime(definition)
  const server = fakeMcpServer(test)
  const connections = createConnectionsRuntime({ definitions: { mail: definition }, fetch: server.fetch, store: test.store })
  await connect({ ...test, runtime: connections })
  const client = vi.spyOn(connections, "client")
  const run = vi.fn(() => "done")
  const parent = defineAgent({
    name: "parent",
    runtime: false,
    driver: { run },
    capabilities: [mcp({ servers: { mail: { connection: "mail" } } })],
  })
  const agent = defineAgent({ name: "agent", extends: parent })
  const context = {
    runtime: "unknown" as const,
    memo: vi.fn(),
    waitUntil: vi.fn(),
    runtimeConfig: {},
    agentIdentity: { name: "host-alias" },
    capabilities: { connections: { runtime: () => connections } },
  }

  const result = mode === "stream"
    ? await streamAgentInline(agent, context, {}, { output: "events" })
    : await runAgentWithContext(agent, context, {})
  for await (const _event of streamAgentOutputToEvents(result)) {  }

  expect(client).toHaveBeenCalledWith("mail", expect.objectContaining({
    access: expect.objectContaining({ actor: { kind: "agent", id: "agent" } }),
    rejectApprovals: true,
  }))
  expect(run).toHaveBeenCalledOnce()
  expect(run).toHaveBeenCalledWith(expect.objectContaining({
    tools: expect.objectContaining({ mcp_mail_search: expect.any(Object), mcp_mail_send: expect.any(Object) }),
  }))
  expect(server.urls).toContain("https://mcp.example.com/mcp")
})

it.each([
  { tools: ["search"], expected: ["mcp_mail_search"] },
  { tools: ["send", "search", "send", "missing"], expected: ["mcp_mail_search", "mcp_mail_send"] },
  { tools: [], expected: [] },
])("exposes allowed tools in provider order for $tools", async ({ tools, expected }) => {
  const definition = mcpEndpointConnection()
  const test = createTestRuntime(definition)
  const server = fakeMcpServer(test)
  const connections = createConnectionsRuntime({ definitions: { mail: definition }, fetch: server.fetch, store: test.store })
  await connect({ ...test, runtime: connections })

  const resolved = await resolveWith(connections, { mail: { connection: "mail", tools } })
  try {
    expect(Object.keys(resolved.tools ?? {})).toEqual(expected)
    expect(new Set(server.urls)).toEqual(new Set(["https://mcp.example.com/mcp"]))
  }
  finally { await resolved.close() }
})

it("skips an optional server until its Connection is connected", async () => {
  const definition = mcpEndpointConnection()
  const test = createTestRuntime(definition)
  const server = fakeMcpServer(test)
  const connections = createConnectionsRuntime({ definitions: { mail: definition }, fetch: server.fetch, store: test.store })

  const skipped = await resolveWith(connections, { mail: { connection: "mail", optional: true } }, { unavailableNotice: true })
  try {
    expect(skipped.tools?.mcp_mail_search).toBeUndefined()
    expect(skipped.input.context).toBeUndefined()
    expect(server.urls).toEqual([])
  }
  finally { await skipped.close() }

  await connect({ ...test, runtime: connections })
  const resolved = await resolveWith(connections, { mail: { connection: "mail", optional: true } })
  try { expect(resolved.tools?.mcp_mail_search).toBeDefined() }
  finally { await resolved.close() }

  const state = await test.store.state.get("mail")
  await test.store.state.put({ ...state!, status: "revoked" })
  const revoked = await resolveWith(connections, { mail: { connection: "mail", optional: true } }, { unavailableNotice: true })
  try {
    expect(revoked.tools?.mcp_mail_search).toBeUndefined()
    expect(revoked.input.context).toBeUndefined()
  }
  finally { await revoked.close() }
})

it.each([
  ["a static config", { connection: "mail", optional: true }],
  ["a resolver", () => ({ connection: " mail ", optional: true })],
] satisfies Array<[string, McpCapabilityOptions["servers"][string]]>)("asks to reconnect an optional server whose Connection needs reconnecting, from %s", async (_name, mail) => {
  const { getMcpWarnings } = await import("../src/capabilities/mcp.ts")
  const definition = mcpEndpointConnection()
  const test = createTestRuntime(definition)
  const server = fakeMcpServer(test)
  const connections = createConnectionsRuntime({ definitions: { mail: definition }, fetch: server.fetch, store: test.store })
  await connect({ ...test, runtime: connections })
  const state = await test.store.state.get("mail")
  await test.store.state.put({ ...state!, status: "reauth_required" })
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
  const context = createAgentInvocationContextStore()
  await setAgentTelemetryConfiguration(context, { capabilities: [{ id: "mcp" }], driver: { kind: "run" }, runtime: { name: "unknown" } })
  try {
    const resolved = await resolveWith(connections, { mail }, { unavailableNotice: true }, context)
    try {
      expect(resolved.tools?.mcp_mail_search).toBeUndefined()
      expect(getMcpWarnings(resolved.input)).toEqual([expect.objectContaining({ code: "CONNECTIONS_NEEDS_RECONNECT", kind: "credential", server: "mail" })])
      expect(resolved.input.context?.["vitehub.chat.final-reply.notices"]).toEqual([
        "> ⚠️ mail needs to be reconnected in the Console, so I answered without its tools.",
      ])
      const inspection = getAgentTelemetryConfiguration(context)?.value.capabilities?.find(item => item.id === "mcp")?.inspection
      expect((inspection?.state as { servers: unknown[] } | undefined)?.servers).toEqual([
        { connectionName: "mail", kind: "credential", name: "mail", status: "Needs reconnecting (CONNECTIONS_NEEDS_RECONNECT)" },
      ])
      expect(server.urls).toEqual([])
    }
    finally { await resolved.close() }
  }
  finally { warn.mockRestore() }
})

it("fails clearly when the provider declares no mcp endpoint", async () => {
  const definition = mailConnection({ "agent:agent": { read: true, write: ["fetch"], approve: false } })
  const test = createTestRuntime(definition)
  await connect(test)
  await expect(resolveWith(test.runtime, { mail: { connection: "mail" } })).rejects.toThrow(/declares no mcp endpoint/)
})

it("leaves out a connected server whose MCP endpoint rejects the credential", async () => {
  const { getMcpWarnings } = await import("../src/capabilities/mcp.ts")
  const definition = mcpEndpointConnection()
  const test = createTestRuntime(definition)
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (String(input) === "https://auth.example.com/token") return test.provider.fetch(input, init)
    return Response.json({ error: true, message: "Directus session expired" }, { status: 401 })
  }
  const connections = createConnectionsRuntime({ definitions: { mail: definition }, fetch, store: test.store })
  await connect({ ...test, runtime: connections })
  const docs = { close: vi.fn(), tools: async () => ({ lookup: { execute: vi.fn() } }) }

  const resolved = await resolveWith(connections, { mail: { connection: "mail", optional: true }, docs })
  try {
    expect(Object.keys(resolved.tools ?? {})).toEqual(["mcp_docs_lookup"])
    expect(getMcpWarnings(resolved.input)).toEqual([expect.objectContaining({ code: "CONNECTIONS_NEEDS_RECONNECT", kind: "credential", phase: "discovery", server: "mail" })])
  }
  finally { await resolved.close() }
})

it("leaves out a server whose Connection is not connected, and names the Connection error", async () => {
  const { getMcpWarnings } = await import("../src/capabilities/mcp.ts")
  const definition = mcpEndpointConnection()
  const test = createTestRuntime(definition)
  const server = fakeMcpServer(test)
  const connections = createConnectionsRuntime({ definitions: { mail: definition }, fetch: server.fetch, store: test.store })
  const docs = { close: vi.fn(), tools: async () => ({ lookup: { execute: vi.fn() } }) }

  const resolved = await resolveWith(connections, { mail: { connection: "mail" }, docs })
  try {
    expect(Object.keys(resolved.tools ?? {})).toEqual(["mcp_docs_lookup"])
    expect(getMcpWarnings(resolved.input)).toEqual([expect.objectContaining({ server: "mail", code: "CONNECTIONS_NOT_CONNECTED" })])
    expect(server.urls).toEqual([])
  }
  finally { await resolved.close() }
})
