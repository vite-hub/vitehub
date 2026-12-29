import { expect, it } from "vitest"

import { defineConnection } from "../src/definition.ts"
import { approvalIdOf, connect, createTestRuntime, mailConnection, testProvider } from "./helpers.ts"
import { MAIL_MODIFY_URL, runtimeWith } from "./support/runtime.ts"

const mcp = "https://mail.example.com/mcp"
const definition = defineConnection<object>({
  access: { server: "mcp" },
  provider: { ...testProvider(), mcp },
  scopes: [],
})
const write = { body: JSON.stringify({ jsonrpc: "2.0", method: "tools/call", id: 1, params: { name: "save", arguments: {} } }), method: "POST" }

it("expires only tool calls at the configured MCP endpoint after 15 minutes (#8440)", async () => {
  const test = createTestRuntime(defineConnection<object>({
    access: { server: { approve: true, write: ["fetch"] } },
    provider: { ...testProvider(), mcp },
    scopes: [],
  }))
  await connect(test)
  const client = test.runtime.client("mail", {})
  const calls = test.provider.calls.length
  const request = (url: string) => client.fetch(url, write).catch(approvalIdOf)
  const id = String(await request(mcp))
  const original = await test.store.approvals.get(id)
  const legacy = { ...original!, id: "legacy" }
  if (legacy.input && typeof legacy.input === "object") Reflect.deleteProperty(legacy.input, "tool")
  await test.store.approvals.create(legacy)
  await test.store.approvals.create({ ...legacy, id: "untouched" })
  await request(mcp)
  await request("https://mail.example.com/other")
  test.now.value += 15 * 60_000 - 1
  expect(await test.runtime.pendingCounts()).toEqual({ mail: 5 })
  test.now.value++
  await expect(test.runtime.approve({ actor: "user:owner", id })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_APPROVAL" })
  await expect(test.runtime.approve({ actor: "user:owner", id: legacy.id })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_APPROVAL" })
  expect(await test.store.approvals.get(legacy.id)).toBeUndefined()
  expect(test.provider.calls).toHaveLength(calls)
  expect(await test.runtime.pendingCounts()).toEqual({ mail: 1 })
  expect((await test.runtime.approvals({ status: "pending" })).approvals).toHaveLength(1)
  await test.store.approvals.create({ ...legacy, id: "on-create" })
  await request(mcp)
  expect(await test.store.approvals.get("on-create")).toBeUndefined()
})

async function setup(respond: () => Response) {
  const test = createTestRuntime(definition)
  await connect(test)
  test.provider.tokenResponses.push({ body: { access_token: "access-2", expires_in: 3600 } })
  let calls = 0
  const runtime = runtimeWith(test, {
    definition,
    fetch: async (input, init) => {
      if (String(input) !== mcp) return test.provider.fetch(input, init)
      calls++
      return calls === 1 ? respond() : Response.json({ ok: true })
    },
  })
  return { calls: () => calls, client: runtime.client("mail", {}), test }
}

it("refreshes for the next call without repeating a write", async () => {
  const { calls, client, test } = await setup(() => new Response(null, { status: 401 }))
  expect((await client.fetch(mcp, write)).status).toBe(401)
  expect(calls()).toBe(1)
  expect(test.provider.tokenResponses).toHaveLength(0)
  expect((await client.fetch(mcp)).status).toBe(200)
})

it.each([307, 308] as const)("returns a %i redirect without repeating a write", async (status) => {
  const { calls, client } = await setup(() => Response.redirect(mcp, status))
  expect((await client.fetch(mcp, write)).status).toBe(status)
  expect(calls()).toBe(1)
})

it("reports an incomplete write response as an unknown outcome", async () => {
  const { calls, client } = await setup(() => { throw new TypeError("Connection closed") })
  await expect(client.fetch(mcp, write)).rejects.toMatchObject({ code: "CONNECTIONS_EXECUTION_UNKNOWN" })
  expect(calls()).toBe(1)
})

it.each(["tasks/cancel", "extensions/create"])("does not repeat %s after refresh or redirect", async (method) => {
  for (const status of [401, 307, 308] as const) {
    const { calls, client } = await setup(() => status === 401 ? new Response(null, { status }) : Response.redirect(mcp, status))
    const body = JSON.stringify({ jsonrpc: "2.0", method, id: 1, params: { taskId: "1" } })
    expect((await client.fetch(mcp, { body, method: "POST" })).status).toBe(status)
    expect(calls()).toBe(1)
  }
})

it.each(["initialize", "notifications/initialized", "tools/list", "ping", "resources/read"])("retries %s after refresh and redirects", async (method) => {
  for (const status of [401, 307, 308] as const) {
    const { calls, client } = await setup(() => status === 401 ? new Response(null, { status }) : Response.redirect(mcp, status))
    const body = JSON.stringify({ jsonrpc: "2.0", method, id: 1 })
    expect((await client.fetch(mcp, { body, method: "POST" })).status).toBe(200)
    expect(calls()).toBe(2)
  }
})

it.each([408, 503])("keeps the raw write response for a %i", async (status) => {
  const { calls, client } = await setup(() => new Response("Try later", { status }))
  const response = await client.fetch(mcp, write)
  expect(response.status).toBe(status)
  expect(await response.text()).toBe("Try later")
  expect(calls()).toBe(1)
})

it.each([301, 302, 303, 307, 308] as const)("follows an OAuth POST redirect only as a GET for %i", async (status) => {
  const oauth = mailConnection({ server: { read: true, write: ["fetch"] } })
  const test = createTestRuntime(oauth)
  await connect(test)
  const methods: string[] = []
  const runtime = runtimeWith(test, {
    definition: oauth,
    fetch: async (_input, init) => {
      methods.push(init?.method ?? "GET")
      if (methods.length === 1) return Response.redirect("https://result.example.com/", status)
      expect(init?.body).toBeUndefined()
      expect(new Headers(init?.headers).has("authorization")).toBe(false)
      return new Response(null, { status: status === 303 ? 401 : 200 })
    },
  })
  const response = await runtime.client("mail", {}).fetch(MAIL_MODIFY_URL, write)
  expect(response.status).toBe(status === 303 ? 401 : status < 303 ? 200 : status)
  expect(methods).toEqual(status <= 303 ? ["POST", "GET"] : ["POST"])
})

it("preserves MCP read transport failures", async () => {
  const { calls, client } = await setup(() => { throw new TypeError("Connection closed") })
  const body = JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 })
  await expect(client.fetch(mcp, { body, method: "POST" })).rejects.toThrow("Connection closed")
  expect(calls()).toBe(1)
})

it("preserves cancellation before an MCP write starts", async () => {
  const { calls, client } = await setup(() => Response.json({}))
  await expect(client.fetch(mcp, { ...write, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" })
  expect(calls()).toBe(0)
})

it.each([303, 307, 308] as const)("does not refresh after an MCP read follows %i and returns 401", async (status) => {
  const test = createTestRuntime(definition)
  await connect(test)
  test.provider.tokenResponses.push({ body: { access_token: "access-2", expires_in: 3600 } })
  const methods: string[] = []
  const runtime = runtimeWith(test, {
    definition,
    fetch: async (input, init) => {
      if (String(input) !== mcp) return test.provider.fetch(input, init)
      methods.push(init?.method ?? "GET")
      return methods.length === 1 ? Response.redirect(mcp, status) : new Response(null, { status: 401 })
    },
  })
  const body = JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 })
  expect((await runtime.client("mail", {}).fetch(mcp, { method: "POST", body })).status).toBe(401)
  expect(methods).toEqual(["POST", status === 303 ? "GET" : "POST"])
  expect(test.provider.tokenResponses).toHaveLength(1)
})
