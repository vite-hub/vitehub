import { createConsoleKeyPair } from "@vite-hub/internal/console-signature"
import { operationCredentialHint } from "@vite-hub/internal/operations"
import { describe, expect, it, vi } from "vitest"

import { runAgentInvocationsCli } from "../src/cli.ts"
import { isRuntimeRecord } from "../src/internal/runtime-type.ts"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"

function stream() {
  let value = ""
  return {
    output: () => value,
    write(chunk: string | Uint8Array) {
      value += String(chunk)
      return true
    },
  }
}

function summary(id: string, status: string) {
  return { createdAt: "2026-10-06T10:00:00.000Z", cursor: id, id, status, traceId: `trace-${id}`, updatedAt: "2026-10-06T10:01:00.000Z" }
}

interface ConsoleCall {
  headers: Headers
  input: Record<string, unknown>
  method: string
  url: string
}

function deployedConsole(reply: (call: ConsoleCall) => unknown) {
  const calls: ConsoleCall[] = []
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const envelope = operationRpcRequest(url, init?.body)
    if (!isRuntimeRecord(envelope.input)) throw new Error("Invalid Console call")
    const call = { headers: new Headers(init?.headers), input: envelope.input, method: envelope.operation, url }
    calls.push(call)
    const value = reply(call)
    return value instanceof Response ? value : operationRpcResponse(url, { ok: true, output: value })
  })
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch }
}

const signingKey = { VITEHUB_CONSOLE_PRIVATE_KEY_CI: (await createConsoleKeyPair()).privateKey }

async function run(args: string[], fetch: typeof globalThis.fetch, env: NodeJS.ProcessEnv = signingKey) {
  const stdout = stream()
  const stderr = stream()
  const exitCode = await runAgentInvocationsCli(args, { env, stderr, stdout }, { fetch, sleep: async () => undefined })
  return { exitCode, stderr: stderr.output(), stdout: stdout.output() }
}

describe("vitehub agent invocations with a deployed Console", () => {
  it("cancels through the Console RPC endpoint with a signed call", async () => {
    const host = deployedConsole(() => ({ delivery: "local", id: "ainv_1", outcome: "requested", status: "running" }))
    const result = await run(["cancel", "ainv_1", "--url", "https://agent.example.com"], host.fetch)

    expect(result).toMatchObject({ exitCode: 0, stdout: "ainv_1 cancel requested\n" })
    expect(host.calls).toHaveLength(1)
    const [call] = host.calls
    expect(call!.url).toBe("https://agent.example.com/_vitehub/rpc/invocations.cancel")
    expect(call!.method).toBe("invocations.cancel")
    expect(call!.input).toEqual({ id: "ainv_1" })
    expect(call!.headers.get("x-vitehub-console")).toBe("1")
    expect(call!.headers.get("x-vitehub-signature")).toContain("key=CI")
    expect(call!.headers.has("cookie")).toBe(false)
  })

  it.each([
    ["https://agent.example.com", "https://agent.example.com/_vitehub/rpc/invocations.list"],
    ["https://example.com/app/", "https://example.com/app/_vitehub/rpc/invocations.list"],
    ["http://localhost:3000", "http://localhost:3000/_vitehub/rpc/invocations.list"],
  ])("resolves the Console RPC endpoint from the app URL %s", async (url, endpoint) => {
    const host = deployedConsole(() => ({ invocations: [] }))
    expect((await run(["list", "--url", url], host.fetch)).exitCode).toBe(0)
    expect(host.calls[0]!.url).toBe(endpoint)
  })


  it.each([
    ["http://agent.example.com", "must use HTTPS"],
    ["https://agent.example.com/?token=secret", "must not contain credentials, a query, or a fragment"],
    ["https://user:secret@agent.example.com", "must not contain credentials, a query, or a fragment"],
  ])("rejects the Console URL %s before it sends a request", async (url, message) => {
    const host = deployedConsole(() => ({ invocations: [] }))
    const result = await run(["list", "--url", url], host.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(message)
    expect(result.stderr).not.toContain("secret")
    expect(host.calls).toHaveLength(0)
  })

  it("filters list results by status across Console pages", async () => {
    const pages = [
      { cursor: "page-2", invocations: [summary("a", "completed"), summary("b", "running")] },
      { invocations: [summary("c", "running"), summary("d", "failed")] },
    ]
    const host = deployedConsole(() => pages.shift())
    const result = await run(["list", "--url", "https://agent.example.com", "--status", "running", "--json"], host.fetch)

    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout).invocations.map((record: { id: string }) => record.id)).toEqual(["b", "c"])
    expect(host.calls.map(call => call.input)).toEqual([{ limit: 100, status: ["running"] }, { cursor: "page-2", limit: 100, status: ["running"] }])
  })

  it("rejects an unknown status for the Console", async () => {
    const host = deployedConsole(() => ({ invocations: [] }))
    const result = await run(["list", "--url", "https://agent.example.com", "--status", "stuck"], host.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("--status must be one of pending, running, completed, failed, cancelled.")
  })

  it("stops listing at the requested limit", async () => {
    const host = deployedConsole(() => ({ cursor: "next", invocations: [summary("a", "running"), summary("b", "running")] }))
    const result = await run(["list", "--url", "https://agent.example.com", "--limit", "2"], host.fetch)
    expect(result.stdout.trim().split("\n")).toHaveLength(2)
    expect(host.calls.map(call => call.input)).toEqual([{ limit: 2 }])
  })

  it("shows replay history in the Invocation detail", async () => {
    const host = deployedConsole(() => ({
      invocation: summary("ainv_1", "completed"),
      observations: ["agent.replay.resumed", "agent.replay.blocked"].map((name, index) => ({
        name, sequence: index + 1, timestamp: "2026-10-06T10:00:01.000Z", type: "lifecycle",
      })),
    }))
    const result = await run(["get", "ainv_1", "--url", "https://agent.example.com"], host.fetch)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toMatch(/agent.replay.resumed[\s\S]*agent.replay.blocked/)
  })

  it("tails with the Console observation cursor and prints each observation once", async () => {
    const observation = (sequence: number, name: string) => ({ name, sequence, timestamp: `2026-10-06T10:00:0${sequence}.000Z`, type: "run" })
    const replies = [
      { invocation: summary("ainv_1", "running"), observationCursor: "1-a", observations: [observation(1, "agent.invocation.start")] },
      { appendObservations: true, invocation: summary("ainv_1", "cancelled"), observationCursor: "2-b", observations: [observation(2, "agent.invocation.cancel")] },
    ]
    const host = deployedConsole(() => replies.shift())
    const result = await run(["tail", "ainv_1", "--url", "https://agent.example.com"], host.fetch)

    expect(result.exitCode).toBe(1)
    expect(result.stdout.trim().split("\n").map(line => line.split(" ")[2])).toEqual(["agent.invocation.start", "agent.invocation.cancel"])
    expect(host.calls.map(call => call.input)).toEqual([
      { id: "ainv_1" },
      { id: "ainv_1", observationCount: 1, observationCursor: "1-a" },
    ])
  })

  it("forwards summaryCursor and reuses cached invocation summaries while tailing", async () => {
    const observation = (sequence: number, name: string) => ({ name, sequence, timestamp: `2026-10-06T10:00:0${sequence}.000Z`, type: "run" })
    const replies = [
      { invocation: summary("ainv_2", "running"), observationCursor: "1-a", observations: [observation(1, "agent.invocation.start")], summaryCursor: "sum-a|2026-10-06T10:00:00.000Z" },
      { appendObservations: true, invocationUpdatedAt: "2026-10-06T10:00:02.000Z", observationCursor: "2-b", observations: [observation(2, "agent.tool.start")], summaryCursor: "sum-a|2026-10-06T10:00:02.000Z" },
      { appendObservations: true, invocation: summary("ainv_2", "completed"), observationCursor: "3-c", observations: [observation(3, "agent.invocation.finish")], summaryCursor: "sum-b|2026-10-06T10:00:03.000Z" },
    ]
    const host = deployedConsole(() => replies.shift())
    const result = await run(["tail", "ainv_2", "--url", "https://agent.example.com"], host.fetch)

    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim().split("\n").map(line => line.split(" ")[2])).toEqual([
      "agent.invocation.start",
      "agent.tool.start",
      "agent.invocation.finish",
    ])
    expect(host.calls.map(call => call.input)).toEqual([
      { id: "ainv_2" },
      { id: "ainv_2", observationCount: 1, observationCursor: "1-a", summaryCursor: "sum-a|2026-10-06T10:00:00.000Z" },
      { id: "ainv_2", observationCount: 2, observationCursor: "2-b", summaryCursor: "sum-a|2026-10-06T10:00:02.000Z" },
    ])
  })

  it.each([
    [401, { failure: { why: "Unauthorized", status: 401 }, ok: false }, "Console authentication failed with HTTP 401: Unauthorized. Set VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>"],
    [302, undefined, "Console authentication failed with HTTP 302. Set VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>"],
    [404, { failure: { why: "Invocation not found", status: 404 }, ok: false }, "Console request failed with HTTP 404: Invocation not found."],
    [404, "<html>Not found</html>", "https://agent.example.com/ did not answer as a ViteHub app (HTTP 404). A production build answers only when `vitehub()` sets `console`."],
  ])("reports a Console HTTP %s response", async (status, body, message) => {
    const host = deployedConsole(() => new Response(typeof body === "string" ? body : body ? JSON.stringify(body) : null, { status }))
    const result = await run(["get", "ainv_1", "--url", "https://agent.example.com"], host.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(message)
  })

  it("keeps the code and fix of an app that does not have the feature", async () => {
    const off = () => Response.json({ failure: { code: "CONSOLE_FEATURE_DISABLED", fix: "Add an Agent Definition.", why: "This app does not serve `invocations.get`, because its feature is off.", status: 404 }, ok: false }, { status: 404 })
    const result = await run(["get", "ainv_1", "--url", "https://agent.example.com"], deployedConsole(off).fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("[AGENT_R0511] Console request failed with HTTP 404: CONSOLE_FEATURE_DISABLED: This app does not serve `invocations.get`, because its feature is off.\n")
    expect(result.stderr).toContain("fix: Add an Agent Definition.")
  })

  it("adds the credential hint to a 403 only when no Console credential is set", async () => {
    const forbidden = () => Response.json({ failure: { why: "Forbidden.", status: 403 }, ok: false }, { status: 403 })
    const anonymous = await run(["cancel", "ainv_1", "--url", "https://agent.example.com"], deployedConsole(forbidden).fetch, {})
    expect(anonymous.stderr).toContain(`[AGENT_R0511] Console denied the request with HTTP 403: Forbidden. ${operationCredentialHint}\n`)
    const signedIn = await run(["cancel", "ainv_1", "--url", "https://agent.example.com"], deployedConsole(forbidden).fetch)
    expect(signedIn.stderr).toContain("[AGENT_R0511] Console denied the request with HTTP 403: Forbidden.\n")
    expect(signedIn.stderr).not.toContain(operationCredentialHint)
  })

  it("exports Console invocations with bounded concurrency while preserving sorted output order", async () => {
    const items = Array.from({ length: 24 }, (_, index) => ({
      ...summary(`inv-${String(index).padStart(2, "0")}`, "completed"),
      createdAt: `2026-10-06T10:${String(index).padStart(2, "0")}:00.000Z`,
    }))
    const byId = new Map(items.map(item => [item.id, item]))
    let inFlight = 0
    let maxInFlight = 0
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const envelope = operationRpcRequest(url, init?.body)
      if (!isRuntimeRecord(envelope.input)) throw new Error("Invalid Console call")
      if (envelope.operation === "invocations.list") {
        return operationRpcResponse(url, { ok: true, output: { invocations: [...items].reverse() } })
      }
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, 5))
      inFlight -= 1
      return operationRpcResponse(url, { ok: true, output: { invocation: byId.get(String(envelope.input.id)), observations: [] } })
    })
    const result = await run(["export", "--url", "https://agent.example.com"], fetch as unknown as typeof globalThis.fetch)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(12)
    expect(result.stdout.trim().split("\n").map(line => JSON.parse(line).id)).toEqual(items.map(item => item.id))
  })
})
