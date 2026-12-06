import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ConsoleRequestError } from "../src/console/runtime/client/request.ts"
import { cancelConsoleWorkflow, controlConsoleWorkflow, isConsoleWorkflowRunActive, parseConsoleWorkflowPayload, readConsoleWorkflow, sendConsoleWorkflowEvent, startConsoleWorkflow } from "../src/console/runtime/client/workflow.ts"
import { operationRpcFetch, operationRpcRequest } from "../../internal/test-utils/operation-rpc.ts"

const base = "/app/_vitehub/api/workflow"
const calls: Array<{ input: unknown, operation: string }> = []
let answer: unknown

beforeEach(() => {
  calls.length = 0
  vi.stubGlobal("fetch", operationRpcFetch(vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    calls.push(operationRpcRequest(init?.body))
    const result = answer as { ok: boolean, status?: number }
    return Response.json(result, { status: result.ok ? 200 : result.status })
  })))
})

afterEach(() => vi.unstubAllGlobals())

describe("Console Workflow actions", () => {
  it("starts a run through workflow.start", async () => {
    answer = { ok: true, value: { run: { id: "wrun_1", provider: "vercel", status: "queued", workflow: "welcome" } } }
    await expect(startConsoleWorkflow(base, "welcome", { name: "ada" })).resolves.toEqual({ id: "wrun_1", provider: "vercel", status: "queued", workflow: "welcome" })
    expect(calls).toEqual([{ input: { payload: { name: "ada" }, workflow: "welcome" }, operation: "workflow.start" }])
  })

  it("starts without a payload and shows a result as JSON", async () => {
    answer = { ok: true, value: { run: { id: "wrun_1", provider: "vercel", result: { reply: "ADA" }, status: "completed", workflow: "welcome" } } }
    const run = await startConsoleWorkflow(base, "welcome", undefined)
    expect(calls[0]).toEqual({ input: { workflow: "welcome" }, operation: "workflow.start" })
    expect(run.result).toBe(JSON.stringify({ reply: "ADA" }, null, 2))
  })

  it("reads, cancels, pauses, resumes, restarts, and sends events through their operations", async () => {
    answer = { ok: true, value: { run: { id: "wrun_1", provider: "vercel", status: "cancelled", workflow: "welcome" } } }
    await readConsoleWorkflow(base, { id: "wrun_1", workflow: "welcome" })
    await cancelConsoleWorkflow(base, { id: "wrun_1", workflow: "welcome" })
    await controlConsoleWorkflow(base, "pause", { id: "wrun_1", workflow: "welcome" })
    await controlConsoleWorkflow(base, "resume", { id: "wrun_1", workflow: "welcome" })
    await controlConsoleWorkflow(base, "restart", { id: "wrun_1", workflow: "welcome" })
    answer = { ok: true, value: { id: "wrun_1" } }
    await sendConsoleWorkflowEvent(base, { id: "wrun_1", workflow: "welcome" }, "approved", { by: "ada" })
    expect(calls).toEqual([
      { input: { runId: "wrun_1", workflow: "welcome" }, operation: "workflow.get" },
      { input: { runId: "wrun_1", workflow: "welcome" }, operation: "workflow.cancel" },
      { input: { runId: "wrun_1", workflow: "welcome" }, operation: "workflow.pause" },
      { input: { runId: "wrun_1", workflow: "welcome" }, operation: "workflow.resume" },
      { input: { runId: "wrun_1", workflow: "welcome" }, operation: "workflow.restart" },
      { input: { payload: { by: "ada" }, runId: "wrun_1", type: "approved", workflow: "welcome" }, operation: "workflow.send-event" },
    ])
  })

  it("keeps the code and message of a refused call, such as a read-only grant", async () => {
    answer = { code: "CONSOLE_ACCESS_DENIED", message: "This Console access to the \"workflows\" section is read-only.", ok: false, status: 403 }
    await expect(startConsoleWorkflow(base, "welcome", undefined)).rejects.toMatchObject({ message: expect.stringContaining("read-only"), status: 403 })
    await expect(startConsoleWorkflow(base, "welcome", undefined)).rejects.toBeInstanceOf(ConsoleRequestError)
  })

  it("reads a payload field as JSON, and an empty field as no payload", () => {
    expect(parseConsoleWorkflowPayload("  ")).toBeUndefined()
    expect(parseConsoleWorkflowPayload('{"a":1}')).toEqual({ a: 1 })
    expect(() => parseConsoleWorkflowPayload("{")).toThrow("not valid JSON")
  })

  it("offers Cancel only for runs that can still change", () => {
    expect(["queued", "running", "waiting", "paused", "completed", "failed", "cancelled"].map(isConsoleWorkflowRunActive)).toEqual([true, true, true, true, false, false, false])
  })
})
