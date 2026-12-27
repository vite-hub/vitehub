import { readFileSync } from "node:fs"

import { agentTraceObservationNames } from "@vite-hub/agent"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "@vite-hub/agent/server"
import { operationCliPath } from "@vite-hub/internal/operations"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { agentConsoleOperations } from "../src/agent/console/operations.ts"
import { consoleState } from "../src/console/internal.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { getConsoleInvocations, installConsoleInvocations } from "../src/console/runtime/server/invocations.ts"
import { installConsoleOperations } from "../src/console/runtime/server/operation-contributions.ts"
import { handleConsoleRpcRequest } from "./support/console-rpc.ts"
import { installViteHubConsoleOperations } from "./support/console-operations.ts"
import { operationRpcResponseResult } from "./support/operation-rpc.ts"

const capture = readFileSync(new URL("./fixtures/otlp/claude-code.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean)

function call(operation: string, input: unknown = {}) {
  return handleConsoleRpcRequest(new Request(`http://vitehub.local/_vitehub/rpc/${operation}`, {
    body: JSON.stringify(input),
    headers: { "content-type": "application/json", [consoleRpcHeader]: "1" },
    method: "POST",
  }))
}

async function result(operation: string, input?: unknown): Promise<{ ok: boolean, value?: any }> {
  return await operationRpcResponseResult(await call(operation, input)) as { ok: boolean, value?: any }
}

async function importCapture(): Promise<string[]> {
  const ids = new Set<string>()
  for (const line of capture) {
    const imported = await result("traces.import", { payload: JSON.parse(line) })
    expect(imported.ok).toBe(true)
    for (const id of imported.value.runIds) ids.add(id)
  }
  return [...ids]
}

beforeEach(async () => {
  await installViteHubConsoleOperations()
  installConsoleInvocations("/project", defineAgentInvocations({ store: createMemoryAgentInvocationStore() }))
})

afterEach(() => {
  delete consoleState().invocations
  installConsoleAccess({ mode: "open" })
  installConsoleOperations([])
})

describe("traces operations", () => {
  it("imports the capture, then lists runs with one summary line each", async () => {
    const ids = await importCapture()
    expect(await importCapture()).toEqual(ids)
    const id = ids.find(value => value.endsWith("328d52"))
    expect((await result("traces.get", { id })).value.trace.summary.durationMs).toBe(9269)
    const listed = await result("traces.list")
    expect(listed.value.traces.map((trace: { id: string }) => trace.id).sort()).toEqual([...ids].sort())
    for (const trace of listed.value.traces) {
      expect(trace).toMatchObject({ origin: "otlp", status: "completed" })
      expect(trace.summary.line).toMatch(/^.+ ran \S+, \d+ model calls?, \d+ tool calls?, \S+ tokens?, \d+ errors?$/)
    }
    expect(listed.value.traces.reduce((total: number, trace: { summary: { modelCalls: number } }) => total + trace.summary.modelCalls, 0)).toBeGreaterThan(0)
  })

  it("loads matching traces together and fills a gap when a run disappears between reads", async () => {
    await importCapture()
    const journal = getConsoleInvocations()
    const ids = (await journal.list({ limit: 3 })).invocations.map(summary => summary.id)
    const getMany = journal.getMany.bind(journal)
    const batch = vi.spyOn(journal, "getMany").mockImplementationOnce((selected, options) => getMany(selected.slice(1), options))
    await result("traces.list", { origin: "native" })
    expect(batch).not.toHaveBeenCalled()
    const page = await result("traces.list", { limit: 2, origin: "otlp" })
    expect(batch.mock.calls).toEqual([
      [ids.slice(0, 2), { observationNames: agentTraceObservationNames }],
      [ids.slice(2), { observationNames: agentTraceObservationNames }],
    ])
    expect(page.value.traces.map((trace: { id: string }) => trace.id)).toEqual(ids.slice(1))
  })

  it("lists traces from a journal without batch reads", async () => {
    await importCapture()
    const journal = getConsoleInvocations()
    const expected = await result("traces.list")
    Reflect.deleteProperty(journal, "getMany")
    expect(await result("traces.list")).toEqual(expected)
  })

  it("filters by origin, status, agent, and session and bounds the page", async () => {
    await importCapture()
    expect((await result("traces.list", { origin: "native" })).value.traces).toEqual([])
    expect((await result("traces.list", { status: "failed" })).value.traces).toEqual([])
    const [first] = (await result("traces.list")).value.traces
    expect((await result("traces.list", { agent: "no-such-agent" })).value.traces).toEqual([])
    expect((await result("traces.list", { session: "no-such-session" })).value.traces).toEqual([])
    if (first.session) expect((await result("traces.list", { session: first.session })).value.traces.length).toBeGreaterThan(0)
    const page = await result("traces.list", { limit: 2 })
    expect(page.value.traces).toHaveLength(2)
    expect(page.value.cursor).toEqual(expect.any(String))
    const next = await result("traces.list", { cursor: page.value.cursor, limit: 2 })
    expect(next.value.traces.map((trace: { id: string }) => trace.id)).not.toContain(page.value.traces[0].id)
  })

  it("filters by the root agent and session when a child arrives first", async () => {
    const traceId = "0af7651916cd43dd8448eb211c80319c"
    const root = "00000000000000a1"
    const timing = { startTimeUnixNano: "1700000000000000000", endTimeUnixNano: "1700000001000000000" }
    const send = async (span: Record<string, unknown>) => result("traces.import", {
      payload: { resourceSpans: [{ scopeSpans: [{ spans: [{ ...timing, traceId, ...span }] }] }] },
    })
    expect((await send({ name: "chat", parentSpanId: root, spanId: "00000000000000a2" })).ok).toBe(true)
    const attributes = [
      { key: "gen_ai.operation.name", value: { stringValue: "invoke_agent" } },
      { key: "gen_ai.agent.name", value: { stringValue: "support" } },
      { key: "gen_ai.conversation.id", value: { stringValue: "session-a" } },
    ]
    expect((await send({ attributes, name: "invoke_agent support", spanId: root })).ok).toBe(true)
    const filtered = await result("traces.list", { agent: "support", session: "session-a" })
    expect(filtered.value.traces).toMatchObject([{ agent: "support", session: "session-a", id: `otlp_${traceId}` }])
  })

  it("reads one run and its spans in pages", async () => {
    await importCapture()
    const { traces } = (await result("traces.list")).value
    const busiest = traces.reduce((best: typeof traces[number], trace: typeof traces[number]) => trace.summary.modelCalls + trace.summary.toolCalls > best.summary.modelCalls + best.summary.toolCalls ? trace : best)
    const got = await result("traces.get", { id: busiest.id })
    expect(got.value.trace.summary).toEqual(busiest.summary)
    expect(got.value.content).toBeUndefined()
    const all = await result("traces.spans", { id: busiest.id })
    expect(all.value.spans.length).toBeGreaterThan(0)
    expect(all.value.spans.filter((span: { kind: string }) => span.kind === "chat")).toHaveLength(busiest.summary.modelCalls)
    expect(all.value.spans.filter((span: { kind: string }) => span.kind === "tool")).toHaveLength(busiest.summary.toolCalls)
    expect(all.value.spans.every((span: { content?: unknown }) => span.content === undefined)).toBe(true)
    const first = await result("traces.spans", { id: busiest.id, limit: 1 })
    expect(first.value.spans).toHaveLength(1)
    expect(first.value.cursor).toBe("1")
    const tools = await result("traces.spans", { id: busiest.id, kind: "tool" })
    expect(tools.value.spans.every((span: { kind: string }) => span.kind === "tool")).toBe(true)
  })

  it("answers 404 for a run that the journal does not have", async () => {
    expect((await call("traces.get", { id: "otlp_missing" })).status).toBe(404)
    expect((await call("traces.spans", { id: "otlp_missing" })).status).toBe(404)
  })

  it("keeps the disabled journal empty when a trace import is attempted", async () => {
    installConsoleInvocations("/project")
    const response = await call("traces.import", { payload: JSON.parse(capture[0]!) })
    expect(response.status).toBe(409)
    expect((await result("traces.list")).value.traces).toEqual([])
  })

  it("rejects a payload that is not OTLP traces, and accepts one above the default body limit", async () => {
    expect((await call("traces.import", { payload: { resourceSpans: "nope" } })).status).toBe(400)
    const payload = JSON.parse(capture[0]!)
    const [span] = payload.resourceSpans[0].scopeSpans[0].spans
    span.attributes.push(...["a", "b"].map(key => ({ key: `padding.${key}`, value: { stringValue: "x".repeat(60_000) } })))
    expect((await call("traces.import", { payload })).status).toBe(200)
  })

  it("sums a native run into the same summary line", async () => {
    const store = createMemoryAgentInvocationStore()
    installConsoleInvocations("/project", defineAgentInvocations({ store }))
    const started = "2026-12-19T10:00:00.000Z"
    const finished = "2026-12-19T10:00:07.300Z"
    const model = (name: string, sequence: number, timestamp: string, extra: Record<string, unknown> = {}) => ({ attributes: { "model.call.id": "g:1", ...extra }, name, sequence, timestamp, type: "run" as const })
    await store.create({
      agentName: "support",
      completedAt: finished,
      createdAt: started,
      id: "run_1",
      observations: [
        model("agent.model.call.start", 1, started),
        model("agent.model.call.finish", 2, finished, { "gen_ai.usage.input_tokens": 5_000, "gen_ai.usage.output_tokens": 400 }),
      ],
      startedAt: started,
      status: "completed",
      traceId: "t1",
      updatedAt: finished,
    })
    const { value } = await result("traces.list")
    expect(value.traces).toEqual([expect.objectContaining({ id: "run_1", origin: "native", summary: expect.objectContaining({ line: "support ran 7.3s, 1 model call, 0 tool calls, 5.4K tokens, 0 errors" }) })])
  })

  it("exposes list, get, and spans to MCP and the CLI, and keeps import to the CLI", () => {
    const traces = agentConsoleOperations.filter(operation => operation.name.startsWith("traces."))
    expect(traces.map(operation => operation.name)).toEqual(["traces.get", "traces.import", "traces.list", "traces.spans"])
    expect(traces.filter(operation => operation.mcp && "catalog" in operation.mcp).map(operation => operation.name)).toEqual(["traces.get", "traces.list", "traces.spans"])
    expect(traces.find(operation => operation.name === "traces.import")?.exclude?.mcp).toEqual(expect.any(String))
    expect(traces.map(operation => operationCliPath(operation).namespace)).toEqual(["traces", "traces", "traces", "traces"])
  })
})
