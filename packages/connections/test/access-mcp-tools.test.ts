import { expect, it, vi } from "vitest"

import { defineConnection } from "../src/definition.ts"
import { approvalIdOf, connect, mailConnection, testProvider } from "./helpers.ts"
import { rejection } from "./support/fs.ts"
import { connectMail, runtimeWith } from "./support/runtime.ts"

const mcp = "https://mail.example.com/mcp"
function connection(approve = "version-1") {
  return defineConnection<object>({
    access: { server: { mcpTools: { list: "allow", save: { approve } } } },
    provider: { ...testProvider(), mcp },
    scopes: [],
  })
}
function tool(name: string) {
  return JSON.stringify({ jsonrpc: "2.0", method: "tools/call", id: 1, params: { name, arguments: { id: 42 } } })
}
const write = { method: "POST", body: tool("save") }

async function pending(token = {}) {
  const test = await connectMail(connection(), token)
  await expect(test.runtime.client("mail", {}).fetch(mcp, write)).rejects.toMatchObject({ code: "CONNECTIONS_APPROVAL_REQUIRED" })
  const { approvals } = await test.runtime.approvals()
  expect(approvals[0]?.input).toMatchObject({ body: write.body, schemaHash: "version-1", tool: "save" })
  return { ...test, id: approvals[0]!.id }
}

it("allows only listed MCP calls", async () => {
  const test = await connectMail(connection())
  const client = test.runtime.client("mail", {})
  await client.fetch(mcp, { method: "POST", body: tool("list") })
  const calls = test.provider.calls.length
  for (const body of [tool("other"), tool("constructor"), "{}", "[]", "invalid"]) {
    await expect(client.fetch(mcp, { method: "POST", body })).rejects.toMatchObject({ code: "CONNECTIONS_DENIED" })
  }
  expect(test.provider.calls).toHaveLength(calls)
})

it("sends the approved arguments once before the deadline", async () => {
  const test = await pending()
  test.now.value += 899_999
  const approve = () => test.runtime.approve({ actor: "user:owner", id: test.id })
  const results = await Promise.allSettled([approve(), approve()])
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1)
  expect(test.provider.calls.filter(call => call.url === mcp)).toMatchObject([{ body: write.body }])
})

async function requestTool() {
  const test = await connectMail(defineConnection<object>({
    access: { server: { approve: true, write: ["fetch"] } },
    provider: { ...testProvider(), mcp },
    scopes: [],
  }))
  const error = await rejection(test.runtime.client("mail", {}).fetch(mcp, write))
  return { ...test, id: approvalIdOf(error) }
}

it.each([899_999, 900_000])("checks a tool approval after %i ms without opening the queue", async (elapsed) => {
  const { runtime, now, provider, id } = await requestTool()
  now.value += elapsed
  const approval = runtime.approve({ actor: "user:owner", id })
  if (elapsed < 900_000) await expect(approval).resolves.toMatchObject({ approval: { status: "executed" } })
  else await expect(approval).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_APPROVAL" })
  expect(provider.calls.filter(call => call.url === mcp)).toHaveLength(elapsed < 900_000 ? 1 : 0)
})

it("removes a tool request from the pending count and queue at 15 minutes", async () => {
  const { runtime, now, id } = await requestTool()
  now.value += 899_999
  expect(await runtime.pendingCounts()).toEqual({ mail: 1 })
  expect((await runtime.approvals({ status: "pending" })).approvals).toMatchObject([{ id }])
  now.value++
  expect(await runtime.pendingCounts()).toEqual({ mail: 0 })
  expect((await runtime.approvals({ status: "pending" })).approvals).toEqual([])
})

it.each([null, ""])("records a rejected tool approval as failed with body %j", async (body) => {
  const test = await pending()
  const runtime = runtimeWith(test, { definition: connection(), fetch: async () => new Response(body, { status: 403 }) })
  await expect(runtime.approve({ actor: "user:owner", id: test.id })).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
  expect((await runtime.approvals({ status: "failed" })).approvals).toMatchObject([{ id: test.id }])
})

it.each(["expired", "changed"])("requires a fresh approval when the request is %s", async (reason) => {
  const test = await pending()
  if (reason === "expired") test.now.value += 900_000
  const runtime = runtimeWith(test, { definition: connection(reason === "changed" ? "version-2" : "version-1") })
  await expect(runtime.approve({ actor: "user:owner", id: test.id })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_APPROVAL" })
  expect(test.provider.calls.filter(call => call.url === mcp)).toHaveLength(0)
})

it("sends the message it checked", async () => {
  const test = await connectMail(connection())
  const client = test.runtime.client("mail", {})
  await client.fetch(mcp, { method: "POST", body: JSON.stringify(JSON.parse(tool("list")), null, 2) })
  await expect(client.fetch(mcp, { method: "POST", body: " " + write.body })).rejects.toMatchObject({ code: "CONNECTIONS_APPROVAL_REQUIRED" })
  const { approvals } = await test.runtime.approvals()
  expect(approvals[0]?.input).toMatchObject({ body: write.body })
  await test.runtime.approve({ actor: "user:owner", id: approvals[0]!.id })
  expect(test.provider.calls.filter(call => call.url === mcp)).toMatchObject([{ body: tool("list") }, { body: write.body }])
})

it("lets the caller cancel a request", async () => {
  const test = await connectMail(connection())
  const body = JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } })
  await test.runtime.client("mail", {}).fetch(mcp, { body, method: "POST" })
  expect(test.provider.calls.filter(call => call.url === mcp)).toMatchObject([{ body }])
})

it("rejects unsafe integer arguments before dispatch or approval", async () => {
  const test = await connectMail(connection())
  const client = test.runtime.client("mail", {})
  for (const name of ["list", "save"]) {
    const body = tool(name).replace("42", "9007199254740993")
    await expect(client.fetch(mcp, { method: "POST", body })).rejects.toMatchObject({ code: "CONNECTIONS_DENIED" })
  }
  expect((await test.runtime.approvals()).approvals).toHaveLength(0)
  expect(test.provider.calls.filter(call => call.url === mcp)).toHaveLength(0)
})

it("reloads the tool fingerprint before replay in the same runtime", async () => {
  let fingerprint = "version-1"
  const test = await connectMail(async () => connection(fingerprint))
  const client = test.runtime.client("mail", {})
  await expect(client.fetch(mcp, { ...write, headers: { "mcp-session-id": "old" } })).rejects.toMatchObject({ code: "CONNECTIONS_APPROVAL_REQUIRED" })
  const { approvals } = await test.runtime.approvals()
  fingerprint = "version-2"
  await expect(test.runtime.approve({ actor: "user:owner", id: approvals[0]!.id })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_APPROVAL" })
  expect(test.provider.calls.filter(call => call.url === mcp)).toHaveLength(0)
  await expect(client.fetch(mcp, write)).rejects.toMatchObject({ code: "CONNECTIONS_APPROVAL_REQUIRED" })
  const pendingCalls = await test.runtime.approvals({ status: "pending" })
  expect(pendingCalls.approvals[0]?.input).toMatchObject({ schemaHash: fingerprint })
})

it("preserves decimal arguments during normalization", async () => {
  const test = await connectMail(connection())
  const body = tool("list").replace("42", "9007199254740990.5")
  await test.runtime.client("mail", {}).fetch(mcp, { method: "POST", body })
  expect(test.provider.calls.filter(call => call.url === mcp)).toMatchObject([{ body }])
})

it.each([true, false])("checks permission changes before the next call with initial MCP enabled %s", async (initialMcp) => {
  const initial = initialMcp ? connection() : mailConnection({ server: { write: ["fetch"] } })
  let allowed = true
  const test = await connectMail(async () => allowed ? initial : defineConnection<object>({
    access: { server: { mcpTools: { list: { approve: "version-2" } } } },
    provider: { ...testProvider(), mcp },
    scopes: [],
  }))
  const client = test.runtime.client("mail", {})
  const request = { method: "POST", body: tool("list") }
  await client.fetch(mcp, request)
  allowed = false
  if (!initialMcp) {
    await expect(client.fetch(mcp, request)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
    await connect(test)
  }
  await expect(client.fetch(mcp, request)).rejects.toMatchObject({ code: "CONNECTIONS_APPROVAL_REQUIRED" })
  expect(test.provider.calls.filter(call => call.url === mcp)).toHaveLength(1)
})

it("denies catalog methods that reach a tool-restricted endpoint", async () => {
  const endpoint = "https://mail.example.com/mail/v1/users/me/messages/m1/modify"
  const test = await connectMail(async () => defineConnection({
    access: { server: { write: ["mail.messages.modify"], mcpTools: { list: "allow" } } },
    api: { mail: ["messages.modify"] },
    provider: { ...testProvider(), mcp: endpoint },
    scopes: ["mail.modify"],
  }))
  const client = test.runtime.client("mail", {})
  await expect(client.call("mail.messages.modify", { userId: "me", id: "m1", requestBody: JSON.parse(tool("save")) })).rejects.toMatchObject({ code: "CONNECTIONS_DENIED" })
  expect(test.provider.calls.filter(call => call.url === endpoint)).toHaveLength(0)
})

it.each([
  { id: 1, reply: { error: { code: -32602, message: "Invalid arguments" } }, code: "CONNECTIONS_PROVIDER_FAILED" },
  { id: 1, reply: { result: { isError: true, content: [] } }, code: "CONNECTIONS_PROVIDER_FAILED" },
  { id: 1, reply: { error: {} }, code: "CONNECTIONS_EXECUTION_UNKNOWN" },
  { id: 2, reply: { result: { content: [] } }, code: "CONNECTIONS_EXECUTION_UNKNOWN" },
])("checks the approved MCP reply $reply for id $id", async ({ id, reply, code }) => {
  for (const stream of [false, true]) {
    const test = await pending()
    const message = { jsonrpc: "2.0", id, ...reply }
    const runtime = runtimeWith(test, {
      definition: connection(),
      fetch: async () => stream
        ? new Response(`data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\ndata: ${JSON.stringify(message)}\r\n\r\n`, { headers: { "content-type": "text/event-stream" } })
        : Response.json(message),
    })
    await expect(runtime.approve({ actor: "user:owner", id: test.id })).rejects.toMatchObject({ code })
    expect(await runtime.activity({ name: "mail" })).toContainEqual(expect.objectContaining({ action: "use", operation: "fetch", outcome: "failed" }))
    expect((await runtime.approvals({ status: "failed" })).approvals).toMatchObject([{ id: test.id, error: code }])
  }
})

it("requires a request ID before asking for tool approval", async () => {
  const test = await connectMail(connection())
  for (const id of [undefined, null, {}]) {
    const body = JSON.stringify({ ...JSON.parse(write.body), id })
    await expect(test.runtime.client("mail", {}).fetch(mcp, { ...write, body })).rejects.toMatchObject({ code: "CONNECTIONS_DENIED" })
  }
  expect((await test.runtime.approvals()).approvals).toHaveLength(0)
})

it.each(["success", "tool error", "protocol error", "server error", "stream"])("returns the approved tool response once for %s", async (kind) => {
  const test = await pending()
  const answer = { content: [{ type: "text", text: "mail result" }], isError: kind === "tool error" }
  const failure = { error: { code: -32602, message: "Invalid parameters" } }
  const protocolError = kind === "protocol error" || kind === "server error"
  const message = { jsonrpc: "2.0", id: 1, ...protocolError ? failure : { result: answer } }
  const runtime = runtimeWith(test, {
    definition: connection(),
    fetch: async () => kind === "stream"
      ? new Response(`data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\ndata: ${JSON.stringify(message)}\r\n\r\n`, { headers: { "content-type": "text/event-stream" } })
      : Response.json(message, { status: kind === "server error" ? 500 : 200 }),
  })
  const approve = () => runtime.approve({ actor: "user:owner", id: test.id })
  if (kind.endsWith("error")) {
    const result = protocolError ? failure : answer
    await expect(approve()).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED", result })
    expect(await test.store.approvals.get(test.id)).toMatchObject({ status: "failed", error: "CONNECTIONS_PROVIDER_FAILED" })
  }
  else {
    const { approval, result } = await approve()
    expect(approval.status).toBe("executed")
    expect(result).toEqual(answer)
  }
  const stored = JSON.stringify(await test.store.approvals.get(test.id))
  expect(stored).not.toContain("mail result")
  expect(stored).not.toContain("Invalid parameters")
  await expect(approve()).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_REQUEST" })
})

it.each([
  { reply: "unreadable", status: 200 },
  { reply: "mismatched", status: 200 },
  { reply: "unreadable", status: 400 },
  { reply: "mismatched", status: 400 },
  { reply: "unreadable", status: 500 },
  { reply: "mismatched", status: 500 },
])("records an unknown outcome for a $reply tool reply with status $status", async ({ reply, status }) => {
  const test = await pending()
  const runtime = runtimeWith(test, {
    definition: connection(),
    fetch: async () => reply === "unreadable"
      ? new Response("{", { status })
      : Response.json({ jsonrpc: "2.0", id: 2, result: { content: [] } }, { status }),
  })
  const approve = () => runtime.approve({ actor: "user:owner", id: test.id })
  await expect(approve()).rejects.toMatchObject({ code: "CONNECTIONS_EXECUTION_UNKNOWN" })
  expect(await test.store.approvals.get(test.id)).toMatchObject({ status: "failed", error: "CONNECTIONS_EXECUTION_UNKNOWN" })
  await expect(approve()).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_REQUEST" })
})

it("returns the approved tool error when the grant cannot refresh", async () => {
  const test = await pending({ refresh_token: undefined })
  const error = { code: -32000, message: "Unauthorized" }
  let calls = 0
  const runtime = runtimeWith(test, {
    definition: connection(),
    fetch: async () => {
      calls++
      return Response.json({ jsonrpc: "2.0", id: 1, error }, { status: 401 })
    },
  })
  await expect(runtime.approve({ actor: "user:owner", id: test.id })).rejects.toMatchObject({
    code: "CONNECTIONS_PROVIDER_FAILED",
    result: { error },
  })
  expect(calls).toBe(1)
  expect(await test.store.state.get("mail")).toMatchObject({ status: "reauth_required" })
})

function sessionServer(test: Awaited<ReturnType<typeof connectMail>>) {
  const live = new Set(["first"])
  const calls: Array<{ method: string, session: string | null, version: string | null }> = []
  const server = { calls, live, start: async (): Promise<Response | undefined> => undefined }
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (!String(input).startsWith(mcp)) return await test.provider.fetch(input, init)
    const { id, method } = JSON.parse(String(init?.body))
    const headers = new Headers(init?.headers)
    if (headers.has("content-length") && Number(headers.get("content-length")) !== String(init?.body).length) return new Response(null, { status: 400 })
    const session = headers.get("mcp-session-id")
    calls.push({ method, session, version: headers.get("mcp-protocol-version") })
    if (method === "initialize") {
      const refused = await server.start()
      if (refused) return refused
      live.add("second")
      return Response.json({ jsonrpc: "2.0", id, result: { capabilities: {}, protocolVersion: "2025-03-26", serverInfo: {} } }, { headers: { "mcp-session-id": "second" } })
    }
    if (!session || !live.has(session)) return new Response(null, { status: 404 })
    if (id === undefined) return new Response(null, { status: 202 })
    return Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "saved" }] } })
  }
  return { fetch, server }
}

async function pendingInSession() {
  const test = await connectMail(connection())
  const { fetch, server } = sessionServer(test)
  const runtime = runtimeWith(test, { definition: connection(), fetch })
  await expect(runtime.client("mail", {}).fetch(mcp, { ...write, headers: { "content-length": String(write.body.length), "mcp-protocol-version": "2025-06-18", "mcp-session-id": "first" } })).rejects.toMatchObject({ code: "CONNECTIONS_APPROVAL_REQUIRED" })
  const { approvals } = await runtime.approvals()
  return { id: approvals[0]!.id, runtime, server }
}

it("runs an approved tool in a new session when the one it was written in has ended", async () => {
  const { id, runtime, server } = await pendingInSession()
  server.live.clear()
  await expect(runtime.approve({ actor: "user:owner", id })).resolves.toMatchObject({ approval: { status: "executed" }, result: { content: [{ text: "saved" }] } })
  expect(server.calls).toEqual([
    { method: "initialize", session: null, version: "2025-06-18" },
    { method: "notifications/initialized", session: "second", version: "2025-03-26" },
    { method: "tools/call", session: "second", version: "2025-03-26" },
  ])
})

it.each([
  { answer: "an error", code: "CONNECTIONS_PROVIDER_FAILED" },
  { answer: "a redirect to an error", code: "CONNECTIONS_PROVIDER_FAILED" },
  { answer: "nothing in time", code: "CONNECTIONS_REQUEST_FAILED" },
])("does not send an approved tool or call its result unknown when a new session gets $answer", async ({ answer, code }) => {
  const { id, runtime, server } = await pendingInSession()
  const time = new AbortController()
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(time.signal)
  server.start = async () => {
    if (answer === "nothing in time") time.abort(new DOMException("Too late", "TimeoutError"))
    time.signal.throwIfAborted()
    const redirects = answer === "a redirect to an error" && server.calls.length === 1
    return redirects ? new Response(null, { status: 307, headers: { location: `${mcp}/` } }) : new Response(null, { status: 503 })
  }
  try {
    await expect(runtime.approve({ actor: "user:owner", id })).rejects.not.toMatchObject({ code: "CONNECTIONS_EXECUTION_UNKNOWN" })
  }
  finally {
    timeout.mockRestore()
  }
  expect(server.calls.map(call => call.method)).not.toContain("tools/call")
  expect((await runtime.approvals({ status: "failed" })).approvals).toMatchObject([{ error: code, id }])
})
