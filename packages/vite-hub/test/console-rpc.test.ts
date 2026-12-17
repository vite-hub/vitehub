
import * as v from "valibot"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { defineOperation } from "@vite-hub/internal/operations"

import { createMemoryAgentInvocationStore, defineAgentInvocations } from "@vite-hub/agent/server"
import { consoleStateKey } from "../src/console/internal.ts"

import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { installConsoleInvocations } from "../src/console/runtime/server/invocations.ts"
import { installConsoleOperations } from "../src/console/runtime/server/operation-contributions.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { installViteHubConsoleOperations } from "./support/console-operations.ts"
import { handleConsoleRpcRequest } from "./support/console-rpc.ts"
import { operationRpcResponseResult } from "./support/operation-rpc.ts"

const callURL = "http://vitehub.local/_vitehub/rpc"

const headers = { "content-type": "application/json", [consoleRpcHeader]: "1" }

function call(operation: string, body: string, init: RequestInit = {}): Promise<Response> {
  return handleConsoleRpcRequest(new Request(`${callURL}/${operation}`, {
    body,
    headers,
    method: "POST",
    ...init,
  }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(globalThis, consoleStateKey)
})

beforeEach(async () => {
  await installViteHubConsoleOperations()
})

describe("Console RPC", () => {
  it.each(["team/run", "team%2Frun", "%E0%A4%A"])("preserves decoded invocation ids: %s", async (id) => {
    const store = createMemoryAgentInvocationStore()
    const timestamp = "2026-08-23T12:00:00.000Z"
    await store.create({ id, createdAt: timestamp, updatedAt: timestamp, status: "completed", observations: [], traceId: "trace-rpc-encoded" })
    installConsoleInvocations(process.cwd(), defineAgentInvocations({ store }))
    const response = await call("invocations.get", JSON.stringify({ id }))
    expect(response.status).toBe(200)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ ok: true, value: { invocation: { id } } })
  })

  it("returns operation results and errors with no-store headers", async () => {
    installConsoleSections("/console-rpc-test", ["agents"])
    const success = await call("sections.list", JSON.stringify({}))
    expect(success.status).toBe(200)
    expect(success.headers.get("cache-control")).toBe("no-store")
    expect(success.headers.get("x-content-type-options")).toBe("nosniff")
    expect(success.headers.get("x-robots-tag")).toBe("noindex, nofollow")
    await expect(operationRpcResponseResult(success)).resolves.toMatchObject({ ok: true, value: { sections: ["agents"] } })

    const failure = await call("definitions.list", "{}")
    expect(failure.status).toBe(400)
    await expect(operationRpcResponseResult(failure)).resolves.toMatchObject({ code: "WHOCALLS_INVALID_INPUT", fix: expect.stringContaining("Correct each field"), message: expect.stringContaining("section"), ok: false, status: 400 })
  })

  it("preserves upstream search status messages in RPC errors", async () => {
    const response = await call("search.query", JSON.stringify({ search: "x".repeat(257) }))
    expect(response.status).toBe(400)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({
      message: "Console search must be at most 256 characters.",
      ok: false,
      status: 400,
    })
  })

  it("rejects malformed calls before running an operation", async () => {
    const cases: Array<[Promise<Response>, number]> = [
      [handleConsoleRpcRequest(new Request(`${callURL}/sections.list`, { headers: { [consoleRpcHeader]: "1" } })), 405],
      [handleConsoleRpcRequest(new Request("http://vitehub.local/_vitehub/rpc/__sse", { body: "{}", headers, method: "POST" })), 404],
      [handleConsoleRpcRequest(new Request("http://vitehub.local/_vitehub/rpc/other/_vitehub/rpc", { body: "{}", headers, method: "POST" })), 404],
      [handleConsoleRpcRequest(new Request("http://vitehub.local/_vitehub/rpc/__call", { body: "{}", headers, method: "POST" })), 404],
      [call("sections.list", "{"), 400],
      [call("sections.list", `{"operation":"sections.list","input":{}}`), 400],
      [call("sections.list", JSON.stringify({ m: "sections.list", a: [] })), 400],
      [call("sections.list", JSON.stringify({ m: "sections.list", a: [], t: "q", i: "1", o: true })), 400],
      [call("sections.list", JSON.stringify({ m: "sections.list", a: [{}, {}], t: "q", i: "1" })), 400],
      [call("sections.list", JSON.stringify([])), 400],
      [call("sections.list", JSON.stringify({ limit: 10 })), 400],
      [call("sections.list", JSON.stringify({ method: "DELETE" })), 400],
    ]
    for (const [index, [pending, status]] of cases.entries()) {
      const response = await pending
      expect(response.status, `case ${index}`).toBe(status)
      expect(response.headers.get("cache-control")).toBe("no-store")
      await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ ok: false, status })
    }
  })

  it.each([
    {},
    { [consoleRpcHeader]: "0" },
    { origin: "https://untrusted.example" },
    { origin: "https://untrusted.example", [consoleRpcHeader]: "1" },
    { origin: "null" },
    { origin: "null", "sec-fetch-site": "same-origin" },
    { origin: "http://vitehub.local:8080" },
    { origin: "https://untrusted.example", "sec-fetch-site": "none" },
    { "sec-fetch-site": "cross-site", [consoleRpcHeader]: "1" },
    { "sec-fetch-site": "same-site", [consoleRpcHeader]: "1" },
    { "sec-fetch-site": "none" },
  ])("rejects foreign browser calls before running an operation: %j", async (headers) => {
    for (const method of ["GET", "POST", "OPTIONS"]) {
      const response = await handleConsoleRpcRequest(new Request(`${callURL}/sections.list`, {
        body: method === "POST" ? "{}" : undefined,
        headers,
        method,
      }))
      expect(response.status).toBe(403)
      expect(response.headers.has("access-control-allow-origin")).toBe(false)
      await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ code: "CONSOLE_ORIGIN_REJECTED", fix: expect.stringContaining("Origin"), message: "Cross-origin Console requests are not allowed.", ok: false, status: 403 })
    }
  })

  it.each([
    { origin: "https://vitehub.local" },
    { "sec-fetch-site": "same-origin" },
    { origin: "https://vitehub.local", "sec-fetch-site": "same-origin" },
    { [consoleRpcHeader]: "1" },
  ])("accepts same-origin evidence or the marker under a mounted Console path: %j", async (headers) => {
    installConsoleSections("/console-rpc-test", ["agents"])
    const response = await handleConsoleRpcRequest(new Request("https://vitehub.local/tools/_vitehub/rpc/sections.list", {
      body: "{}",
      headers: { "content-type": "application/json", ...headers },
      method: "POST",
    }))
    expect(response.status).toBe(200)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ ok: true, value: { sections: ["agents"] } })
  })

  it("accepts browser same-origin metadata behind TLS termination", async () => {
    const response = await handleConsoleRpcRequest(new Request(`${callURL}/sections.list`, {
      body: "{}",
      headers: { "content-type": "application/json", origin: "https://vitehub.local", "sec-fetch-site": "same-origin" },
      method: "POST",
    }))
    expect(response.status).toBe(200)
  })

  it("limits the complete call body", async () => {
    const oversized = await call("agents.invoke", JSON.stringify({ prompt: "x".repeat(16 * 1_024 * 1_024) }))
    expect(oversized.status).toBe(413)
    await expect(operationRpcResponseResult(oversized)).resolves.toMatchObject({ code: "WHOCALLS_BODY_TOO_LARGE", fix: "Send a smaller input.", message: expect.stringContaining("larger than"), ok: false, status: 413 })
  })

  it.each(["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__", "then", "nothing.here"])("refuses the call %s as an unknown operation", async (name) => {
    const response = await call(name, "{}")
    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({
      changed: "no",
      durationMs: expect.any(Number),
      failure: expect.objectContaining({ code: "WHOCALLS_UNKNOWN_OPERATION", why: `This app has no operation named \`${name}\`.` }),
      ok: false,
      operation: name,
    })
  })

  it("says that an operation that runs app code needs console.invoke", async () => {
    const start = defineOperation({
      description: "Start a fixture run.",
      input: v.object({}),
      invoke: true,
      kind: "write",
      mcp: { catalog: true },
      name: "fixture.start",
      report: () => "Started a fixture run.",
      run: () => ({ started: true }),
      section: "fixture",
    })
    installConsoleOperations([{ operations: [start], plugin: "fixture-plugin" }], { invoke: false })
    try {
      const held = await call("fixture.start", JSON.stringify({}))
      expect(held.status).toBe(404)
      const failure = await operationRpcResponseResult(held)
      expect(failure).toMatchObject({ code: "WHOCALLS_UNKNOWN_OPERATION", message: expect.stringContaining("console.invoke"), status: 404 })
      expect(failure).toMatchObject({ fix: expect.stringContaining("invoke: true") })

      const missing = await operationRpcResponseResult(await call("fixture.nothing", JSON.stringify({})))
      expect(missing).toMatchObject({ code: "WHOCALLS_UNKNOWN_OPERATION", message: "This app has no operation named `fixture.nothing`." })
      expect(missing).toMatchObject({ fix: expect.not.stringContaining("Reload") })
    }
    finally {
      installConsoleOperations([])
    }
  })

  it("sends a thrown operation error with its code and message, and without the stack", async () => {
    installConsoleSections("/console-rpc-test", ["agents"])
    const response = await call("definitions.list", "{}")
    expect(response.status).toBe(400)
    const body = await response.json()
    expect(body).toEqual({ changed: "no", durationMs: expect.any(Number), failure: { code: "WHOCALLS_INVALID_INPUT", fix: expect.any(String), issues: expect.any(Array), why: expect.stringContaining("section") }, ok: false, operation: "definitions.list" })
    expect(JSON.stringify(body)).not.toMatch(/stack|\bat .*\.ts:\d+/)
  })

  it("answers a body that is not JSON", async () => {
    const response = await call("sections.list", "{")
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ changed: "no", durationMs: expect.any(Number), failure: expect.objectContaining({ code: "WHOCALLS_INVALID_JSON", why: "The request body is not JSON." }), ok: false, operation: "sections.list" })
  })

  it("enforces the non-invocation limit on raw body bytes", async () => {
    const body = "{}".padEnd(64 * 1_024, " ")
    expect((await call("sections.list", body)).status).toBe(200)
    const response = await call("sections.list", `${body} `)
    expect(response.status).toBe(413)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ code: "WHOCALLS_BODY_TOO_LARGE", fix: "Send a smaller input.", message: `The request body is larger than ${64 * 1_024} bytes.`, ok: false, status: 413 })
  })

  it("cancels oversized ordinary bodies before reading the remaining body", async () => {
    const encoder = new TextEncoder()
    const chunks = [
      encoder.encode("{}".padEnd(32 * 1_024, " ")),
      encoder.encode(" ".repeat(32 * 1_024)),
      encoder.encode(" "),
      encoder.encode(" ".repeat(32 * 1_024)),
    ]
    const cancel = vi.fn()
    let reads = 0
    const body = new ReadableStream<Uint8Array>({
      cancel,
      pull(controller) {
        const chunk = chunks[reads++]
        if (chunk) controller.enqueue(chunk)
        else controller.close()
      },
    }, { highWaterMark: 0 })
    const response = await handleConsoleRpcRequest(new Request(`${callURL}/sections.list`, {
      body,
      duplex: "half",
      headers,
      method: "POST",
    } as RequestInit))
    expect(response.status).toBe(413)
    expect(cancel).toHaveBeenCalledOnce()
    expect(reads).toBe(3)
  })

  it("counts UTF-8 bytes for non-invocation bodies", async () => {
    const body = JSON.stringify({ prompt: "é".repeat(40 * 1_024) })
    expect(body.length).toBeLessThan(64 * 1_024)
    expect((await call("sections.list", body)).status).toBe(413)
  })

  it("keeps the invocation allowance for a body with no input fields", async () => {
    const response = await call("agents.invoke", "{}".padEnd(80 * 1_024, " "))
    expect(response.status).toBe(400)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ code: "WHOCALLS_INVALID_INPUT", ok: false, status: 400 })
  })

  it("keeps the larger allowance for invocation envelopes", async () => {
    const response = await call("agents.invoke", JSON.stringify({ prompt: "x".repeat(80 * 1_024) }))
    expect(response.status).toBe(400)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ code: "WHOCALLS_INVALID_INPUT", message: expect.stringContaining("agents.invoke rejected its input"), ok: false, status: 400 })
  })

  it("keeps the invocation allowance for a body split across stream chunks", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ prompt: "x".repeat(80 * 1_024) }))
    let offset = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset === bytes.length) controller.close()
        else {
          controller.enqueue(bytes.subarray(offset, offset + 1_024))
          offset = Math.min(offset + 1_024, bytes.length)
        }
      },
    })
    const response = await handleConsoleRpcRequest(new Request(`${callURL}/agents.invoke`, {
      body,
      duplex: "half",
      headers,
      method: "POST",
    } as RequestInit))
    expect(response.status).toBe(400)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ code: "WHOCALLS_INVALID_INPUT" })
  })

  it.each([
    { a: [{ prompt: "x".repeat(80 * 1_024) }], m: "agents.invoke", t: "q", i: "1" },
    { m: "agents.invoke", prompt: "x".repeat(80 * 1_024) },
  ])("allows a large body only for the invocation operation in the URL, whatever the body names", async (body) => {
    expect((await call("sections.list", JSON.stringify(body))).status).toBe(413)
  })

  it("runs only the operation in the URL when the body names another one", async () => {
    const response = await call("agents.invoke", JSON.stringify({ m: "sections.list", prompt: "x".repeat(80 * 1_024) }))
    expect(response.status).toBe(400)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ code: "WHOCALLS_INVALID_INPUT", ok: false })
  })

  it("caps invocation bodies after selecting the larger allowance", async () => {
    expect((await call("agents.invoke", JSON.stringify({ prompt: "x".repeat(16 * 1_024 * 1_024) }))).status).toBe(413)
  })
})
