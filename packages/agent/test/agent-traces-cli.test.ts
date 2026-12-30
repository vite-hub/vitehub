import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { runAgentTracesCli } from "../src/internal/agent-traces-cli.ts"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"

const directories: string[] = []
const line = "support ran 7.3s, 6 model calls, 5 tool calls, 5.4K tokens, 0 errors"
const trace = { agent: "support", id: "otlp_a", origin: "otlp", session: "s1", startedAt: "2026-12-19T10:00:00.000Z", status: "completed", summary: { durationMs: 7_300, errors: 0, line, modelCalls: 6, tokens: 5_400, toolCalls: 5 } }

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
})

function setup(outputs: Record<string, unknown>) {
  let stdout = ""
  let stderr = ""
  const fetch = vi.fn(async (url: string | URL | Request, request?: RequestInit) => {
    const { operation } = operationRpcRequest(url, request?.body)
    return operationRpcResponse(url, { ok: true, output: outputs[operation] })
  })
  const context = {
    cwd: "/app",
    env: { VITEHUB_DEV_SERVER_URL: "http://localhost:5173" } as NodeJS.ProcessEnv,
    fetch,
    rootDir: "/app",
    stderr: { write: (chunk: string | Uint8Array) => { stderr += String(chunk) } },
    stdout: { write: (chunk: string | Uint8Array) => { stdout += String(chunk) } },
  }
  const sent = () => fetch.mock.calls.map(([url, request]) => operationRpcRequest(url, request?.body))
  return { context, out: () => stdout, err: () => stderr, sent }
}

describe("vitehub agent traces", () => {
  it("lists runs with their summary line and passes the filters to traces.list", async () => {
    const { context, out, sent } = setup({ "traces.list": { cursor: "next", traces: [trace] } })
    expect(await runAgentTracesCli(["list", "--agent", "support", "--origin", "otlp", "--status", "completed", "--session", "s1", "--limit", "5"], context)).toBe(0)
    expect(sent()).toEqual([{ input: { agent: "support", limit: 5, origin: "otlp", session: "s1", status: "completed" }, operation: "traces.list" }])
    expect(out()).toContain(`otlp_a  otlp    completed  ${line}`)
    expect(out()).toContain("--cursor next")
  })

  it("keeps the cursor when no runs match on this page", async () => {
    const { context, out } = setup({ "traces.list": { cursor: "next", traces: [] } })
    expect(await runAgentTracesCli(["list", "--origin", "otlp"], context)).toBe(0)
    expect(out()).toContain("--cursor next")
  })

  it("prints the JSON result with --json", async () => {
    const { context, out } = setup({ "traces.get": { trace } })
    expect(await runAgentTracesCli(["get", "otlp_a", "--json"], context)).toBe(0)
    expect(JSON.parse(out())).toEqual({ trace })
  })

  it("asks for content only with --content", async () => {
    const { context, out, sent } = setup({ "traces.get": { content: { input: "hi" }, trace } })
    expect(await runAgentTracesCli(["get", "otlp_a"], context)).toBe(0)
    expect(out()).not.toContain("hi")
    expect(await runAgentTracesCli(["get", "otlp_a", "--content"], context)).toBe(0)
    expect(sent().map(call => call.input)).toEqual([{ id: "otlp_a" }, { content: true, id: "otlp_a" }])
    expect(out()).toContain(line)
    expect(out()).toContain("hi")
  })

  it("lists spans with their timing and tokens", async () => {
    const span = { durationMs: 1_200, id: "a", inputTokens: 100, kind: "chat", model: "claude", name: "claude", outputTokens: 20, startedAt: "2026-12-19T10:00:00.000Z", status: "ok" }
    const { context, out, sent } = setup({ "traces.spans": { spans: [span] } })
    expect(await runAgentTracesCli(["spans", "otlp_a", "--kind", "chat", "--limit", "10"], context)).toBe(0)
    expect(sent()[0]).toEqual({ input: { id: "otlp_a", kind: "chat", limit: 10 }, operation: "traces.spans" })
    expect(out()).toContain("chat  claude  ok      1200ms    120")
  })

  it("prints retained tool arguments only with --content", async () => {
    const span = { content: { input: "lookup" }, id: "a", kind: "tool", name: "search", startedAt: trace.startedAt, status: "ok" }
    const { context, out } = setup({ "traces.spans": { spans: [span] } })
    expect(await runAgentTracesCli(["spans", trace.id, "--json"], context)).toBe(0)
    expect(out()).not.toContain("lookup")
    expect(await runAgentTracesCli(["spans", trace.id, "--content"], context)).toBe(0)
    expect(out()).toContain("lookup")
  })

  it("imports each line of a JSONL file through traces.import", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-traces-"))
    directories.push(directory)
    const payloads = [{ resourceSpans: [{ id: 1 }] }, { resourceSpans: [{ id: 2 }] }]
    await writeFile(join(directory, "capture.jsonl"), `${payloads.map(payload => JSON.stringify(payload)).join("\n")}\n\n`)
    const { context, out, sent } = setup({ "traces.import": { acceptedSpans: 3, addedRuns: 0, addedSpans: 2, rejectedSpans: 1, runIds: ["otlp_a"] } })
    expect(await runAgentTracesCli(["import", join(directory, "capture.jsonl")], { ...context, cwd: directory })).toBe(0)
    expect(sent()).toEqual(payloads.map(payload => ({ input: { payload }, operation: "traces.import" })))
    expect(out()).toBe("Added 4 spans and 0 runs (2 spans rejected).\notlp_a\n")
  })

  it("names the line of a JSONL file that is not a JSON object", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-traces-"))
    directories.push(directory)
    await writeFile(join(directory, "capture.jsonl"), `${JSON.stringify({ resourceSpans: [] })}\n42\n`)
    const { context, err, sent } = setup({})
    expect(await runAgentTracesCli(["import", join(directory, "capture.jsonl")], { ...context, cwd: directory })).toBe(1)
    expect(err()).toContain("Line 2 is not a JSON object.")
    expect(sent()).toEqual([])
  })

  it("fails before any call when the file or the id is missing", async () => {
    const { context, err, sent } = setup({})
    expect(await runAgentTracesCli(["import", "/no/such/file.jsonl"], context)).toBe(1)
    expect(err()).toContain("Could not read /no/such/file.jsonl")
    expect(await runAgentTracesCli(["get"], context)).toBe(1)
    expect(await runAgentTracesCli(["list", "--limit", "0"], context)).toBe(1)
    expect(await runAgentTracesCli(["nope"], context)).toBe(1)
    expect(sent()).toEqual([])
  })
})
