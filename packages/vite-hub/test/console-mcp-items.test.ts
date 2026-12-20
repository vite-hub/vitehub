// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils"
import { afterEach, expect, it, vi } from "vitest"

import { McpClient, consoleMcpAdapter } from "../src/console/runtime/client/mcp-adapter"
import type { ConsoleMcpConnection, ConsoleMcpPage } from "../src/console/runtime/mcp-client"

const request = vi.hoisted(() => vi.fn())
vi.mock("../src/console/runtime/client/request", () => ({ requestConsoleOperation: request }))

const oauth: ConsoleMcpConnection = { auth: "oauth", createdAt: "2026-01-01", id: "mcp_test", label: "Test", status: "connected", url: "https://app.example/mcp" }
const client = consoleMcpAdapter({ connections: [oauth], servers: [] }, vi.fn(), vi.fn())

enableAutoUnmount(afterEach)
afterEach(() => request.mockReset())

it("requests templates only after the resource list that shares its OAuth grant, with no cursor", async () => {
  type Page = ConsoleMcpPage & { connection: ConsoleMcpConnection }
  let finishResources!: (page: Page) => void
  const resources = new Promise<Page>(resolve => { finishResources = resolve })
  request.mockReturnValueOnce(resources).mockResolvedValue({ connection: oauth, items: [] })
  const server = { name: "Library", capabilities: { completions: false, logging: false, prompts: false, resources: true, tools: false } }
  const resourcesClient = consoleMcpAdapter({ connections: [{ ...oauth, server }], servers: [] }, vi.fn(), vi.fn())
  mount(McpClient, { props: { client: resourcesClient, connection: oauth.id, view: "resources" } })
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
  await flushPromises()
  expect(request.mock.calls.map(([, input]) => input)).toEqual([{ id: "mcp_test", kind: "resources" }])
  finishResources({ connection: oauth, items: [] })
  await flushPromises()
  expect(request.mock.calls.map(([, input]) => input)).toEqual([{ id: "mcp_test", kind: "resources" }, { id: "mcp_test", kind: "resource-templates" }])
})

it("clears a selected tool when the server returns an empty list", async () => {
  request.mockResolvedValue({ connection: oauth, items: [] })
  const wrapper = mount(McpClient, { props: { client, connection: oauth.id, view: "tools", selected: "echo" } })
  await vi.waitFor(() => expect(wrapper.emitted("update:selected")).toEqual([[undefined]]))
})

const connection: ConsoleMcpConnection = {
  auth: "bearer", createdAt: "2026-01-01", grant: { hint: "1234", refreshable: false, scopes: [] },
  id: "mcp_test", label: "Test", session: "session", status: "connected", url: "https://app.example/mcp",
}
const overview = { connections: [connection], servers: [] }

it("runs through the account endpoint, keeping grant and session updates in Console", async () => {
  const update = vi.fn()
  const client = consoleMcpAdapter(overview, update, vi.fn())
  const { signal } = new AbortController()
  const input = { arguments: { page: 2 }, id: connection.id, tool: "read" }
  const next = { ...connection, session: "new" }
  const outcome = { durationMs: 42, result: { content: [] } }
  request.mockResolvedValue({ connection: next, ...outcome })
  expect(client.connections[0]).toMatchObject({ id: connection.id, secondary: "Token ••••1234" })
  expect(client.connections[0]).not.toHaveProperty("grant")
  expect(client.connections[0]).not.toHaveProperty("session")
  await expect(client.call!(input, signal)).resolves.toEqual(outcome)
  expect(request).toHaveBeenCalledWith("mcp-client.call", input, { account: true, path: "/api/mcp-client", signal })
  expect(update).toHaveBeenCalledWith(next)
})

it("ignores a late reply when the selected account changes", async () => {
  const update = vi.fn()
  const reload = vi.fn()
  const client = consoleMcpAdapter(overview, update, reload)
  const controller = new AbortController()
  request.mockResolvedValue({ connection, items: [] })
  const pending = client.list({ id: connection.id, kind: "tools" }, controller.signal)
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  expect(update).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()
})

it("refreshes the account list after a failed request and keeps the original error", async () => {
  const reload = vi.fn()
  const client = consoleMcpAdapter(overview, vi.fn(), reload)
  const error = new Error("Sign in again")
  request.mockRejectedValue(error)
  await expect(client.read!({ id: connection.id, uri: "app://me" }, new AbortController().signal)).rejects.toBe(error)
  expect(reload).toHaveBeenCalledOnce()
})
