import { afterEach, expect, it, vi } from "vitest"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { vercelEventToken } from "../src/integrations/vercel.ts"
import { vercelNativeRegistryKey } from "../src/runtime/delay.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { vercelCapabilities } from "../src/capabilities.ts"
import { setVercelWorkflowRuntimeLoader, vercelRunIdToken } from "../src/runtime/vercel.ts"
import { unwrap } from "./unwrap.ts"

import type { VercelEvent, VercelRun, VercelWorkflowRuntime } from "../src/runtime/vercel.ts"

const workflowId = "workflow//./onboard//OnboardNative"

interface StoredRun {
  events: VercelEvent[]
  result?: unknown
  resultError?: Error
  status: string
  workflowName: string
}

function hookNotFound(): Error {
  return Object.assign(new Error("Hook not found"), { name: "HookNotFoundError" })
}

function install(runs: Record<string, StoredRun> = {}) {
  const inline = vi.fn(async () => "inline")
  const hooks = new Map<string, string>()
  const toRun = (id: string): VercelRun => {
    const stored = runs[id]
    return {
      cancel: vi.fn(async () => {
        if (stored) stored.status = "cancelled"
      }),
      completedAt: Promise.resolve(undefined),
      createdAt: Promise.resolve(new Date("2026-01-01T00:00:00Z")),
      exists: Promise.resolve(Boolean(stored)),
      get returnValue() {
        return stored?.resultError ? Promise.reject(stored.resultError) : Promise.resolve(stored?.result)
      },
      runId: id,
      startedAt: Promise.resolve(undefined),
      get status() {
        return Promise.resolve(stored?.status ?? "pending")
      },
      workflowName: Promise.resolve(stored?.workflowName ?? ""),
    }
  }
  const runtime = {
    getHookByToken: vi.fn(async (token: string) => {
      const runId = hooks.get(token)
      if (!runId) throw hookNotFound()
      return { runId }
    }),
    getRun: vi.fn(toRun),
    listEvents: vi.fn(async (id: string) => runs[id]?.events ?? []),
    listRuns: async () => ({ data: [], hasMore: false }),
    listSteps: vi.fn(async () => []),
    resumeHook: vi.fn<VercelWorkflowRuntime["resumeHook"]>(async () => ({})),
    start: vi.fn<VercelWorkflowRuntime["start"]>(async (_workflow, _args, options) => {
      const token = options?.experimental_hook?.token
      const owner = token === undefined ? undefined : hooks.get(token)
      if (owner) throw Object.assign(new Error("No run was created"), { conflictingRunId: owner, name: "HookConflictError" })
      const runId = `wrun_${Object.keys(runs).length + 1}`
      runs[runId] = { events: [], status: "pending", workflowName: workflowId }
      if (token !== undefined) hooks.set(token, runId)
      return toRun(runId)
    }),
  } satisfies VercelWorkflowRuntime
  setVercelWorkflowRuntimeLoader(async () => runtime)
  setWorkflowRuntimeConfig({ driver: "vercel" })
  setWorkflowRuntimeRegistry(Object.assign(
    { onboard: async () => ({ default: defineWorkflow({ run: inline }) }) },
    { [Symbol.for(vercelNativeRegistryKey)]: Object.freeze({ onboard: workflowId }) },
  ))
  return { inline, runtime }
}

afterEach(() => {
  vi.useRealTimers()
  setVercelWorkflowRuntimeLoader()
  resetWorkflowRuntime()
})

it("starts the generated Workflow DevKit entry and gives it the start time of a delayed run", async () => {
  const { inline, runtime } = install()
  vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z"), toFake: ["Date"] })

  const run = await unwrap(useWorkflow("onboard").start({ email: "ada@example.com" }, { delay: "1 hour" }))

  expect(run).toMatchObject({ id: "wrun_1", driver: "vercel", status: "queued" })
  expect(runtime.start).toHaveBeenCalledWith({ workflowId }, [{ payload: { email: "ada@example.com" }, startAt: Date.parse("2026-01-01T01:00:00Z") }])
  expect(inline).not.toHaveBeenCalled()
})

it("starts a run with a custom ID once and returns the first run on a second start", async () => {
  const runs: Record<string, StoredRun> = {}
  const { runtime } = install(runs)

  expect(await unwrap(useWorkflow("onboard").start({ n: 1 }, { id: "order-1" }))).toMatchObject({ id: "order-1", driver: "vercel", status: "queued" })
  expect(runtime.start).toHaveBeenCalledWith({ workflowId }, [{ id: "order-1", payload: { n: 1 } }], {
    attributes: { "vitehub.id": "order-1" },
    experimental_hook: { experimental_minRetention: 30 * 24 * 60 * 60 * 1000, token: vercelRunIdToken("onboard", "order-1") },
  })
  runs.wrun_1!.status = "running"

  expect(await unwrap(useWorkflow("onboard").start({ n: 2 }, { id: "order-1" }))).toMatchObject({ id: "order-1", driver: "vercel", status: "running" })
  expect(Object.keys(runs)).toEqual(["wrun_1"])
})

it("reads, sends an event to and cancels a run by its custom ID", async () => {
  const runs: Record<string, StoredRun> = {}
  const { runtime } = install(runs)
  await unwrap(useWorkflow("onboard").start({}, { id: "order-1" }))
  runs.wrun_1!.status = "running"

  expect(await unwrap(useWorkflow("onboard").get("order-1"))).toMatchObject({ id: "order-1", driver: "vercel", status: "running" })
  expect(await useWorkflow("onboard").sendEvent("order-1", { type: "approved" })).toMatchObject([undefined, { id: "order-1" }])
  expect(runtime.resumeHook).toHaveBeenCalledWith(vercelEventToken("wrun_1"), expect.objectContaining({ type: "approved" }))
  expect(await unwrap(useWorkflow("onboard").cancel("order-1"))).toMatchObject({ id: "order-1", status: "cancelled" })
})

it("gets and dedupes a completed custom-ID run whose result expired", async () => {
  const runs: Record<string, StoredRun> = {}
  install(runs)
  const handle = useWorkflow("onboard")
  await unwrap(handle.start({}, { id: "order-1" }))
  runs.wrun_1!.status = "completed"
  runs.wrun_1!.resultError = Object.assign(new Error("Result expired"), { name: "RunExpiredError" })

  for (const [error, run] of [await handle.get("order-1"), await handle.start({}, { id: "order-1" })]) {
    expect(error).toBeUndefined()
    expect(run).toMatchObject({ id: "order-1", status: "completed" })
    expect(run).not.toHaveProperty("result")
  }
  expect(Object.keys(runs)).toEqual(["wrun_1"])
  runs.wrun_1!.resultError = new Error("Unavailable")
  const [error] = await handle.get("order-1")
  expect(error).toBeDefined()
})

it("does not resume an event hook owned by a different Workflow", async () => {
  const { runtime } = install({ wrun_1: { events: [], status: "running", workflowName: "another-workflow" } })
  const [error] = await useWorkflow("onboard").sendEvent("wrun_1", { type: "approved" })
  expect(error).toMatchObject({ code: "WORKFLOW_RUN_NOT_FOUND" })
  expect(runtime.resumeHook).not.toHaveBeenCalled()
})

it("reports a custom ID that no run has as unknown", async () => {
  install()

  expect(await unwrap(useWorkflow("onboard").get("order-404"))).toEqual({ id: "order-404", driver: "vercel", name: "onboard", status: "unknown" })
  expect(await useWorkflow("onboard").sendEvent("order-404", { type: "approved" })).toMatchObject([{ code: "WORKFLOW_RUN_NOT_FOUND" }, undefined])
})

it("reports the capabilities of Workflow DevKit and rejects pause, resume and restart", async () => {
  install({ "wrun_1": { events: [], status: "running", workflowName: workflowId } })
  const workflow = useWorkflow("onboard")

  expect(workflow.capabilities).toEqual(vercelCapabilities)
  for (const operation of [workflow.pause, workflow.resume, workflow.restart]) {
    expect(await operation("wrun_1")).toMatchObject([{ code: "WORKFLOW_OPERATION_UNSUPPORTED" }, undefined])
  }
})

it.each([
  { events: [], expected: "running", status: "running" },
  { events: [{ correlationId: "wait-1", eventType: "wait_created" }], expected: "waiting", status: "running" },
  { events: [{ correlationId: "wait-1", eventType: "wait_created" }, { correlationId: "wait-1", eventType: "wait_completed" }], expected: "running", status: "running" },
  { events: [], expected: "queued", status: "pending" },
  { events: [], expected: "completed", status: "completed" },
])("maps a $status run with $events.length events to $expected", async ({ events, expected, status }) => {
  install({ "wrun_1": { events, result: "done", status, workflowName: workflowId } })

  expect(await unwrap(useWorkflow("onboard").get("wrun_1"))).toMatchObject({ id: "wrun_1", driver: "vercel", status: expected })
})

it("reports a run of another Workflow as unknown", async () => {
  install({ "wrun_1": { events: [], status: "running", workflowName: "workflow//./other//OtherNative" } })

  expect(await unwrap(useWorkflow("onboard").get("wrun_1"))).toEqual({ id: "wrun_1", driver: "vercel", name: "onboard", status: "unknown" })
})

it("cancels a running run and returns an ended run as it is", async () => {
  const { runtime } = install({
    "wrun_1": { events: [], status: "running", workflowName: workflowId },
    "wrun_2": { events: [], status: "completed", workflowName: workflowId },
  })

  expect(await unwrap(useWorkflow("onboard").cancel("wrun_1"))).toMatchObject({ status: "cancelled" })
  expect(await unwrap(useWorkflow("onboard").cancel("wrun_2"))).toMatchObject({ status: "completed" })
  expect(runtime.getRun.mock.results.filter(result => result.type === "return" && vi.mocked(result.value.cancel).mock.calls.length)).toHaveLength(1)
})

it("resumes the event hook of the run", async () => {
  const { runtime } = install({ "wrun_1": { events: [], status: "running", workflowName: workflowId } })

  expect(await useWorkflow("onboard").sendEvent("wrun_1", { payload: { by: "ada" }, type: "approved" })).toMatchObject([undefined, { id: "wrun_1" }])
  expect(runtime.resumeHook).toHaveBeenCalledWith(vercelEventToken("wrun_1"), expect.objectContaining({ payload: { by: "ada" }, type: "approved" }))
})

it("waits for the event hook of a run that has not suspended yet", async () => {
  const { runtime } = install({ "wrun_1": { events: [], status: "pending", workflowName: workflowId } })
  runtime.resumeHook.mockRejectedValueOnce(hookNotFound()).mockRejectedValueOnce(hookNotFound())

  expect(await useWorkflow("onboard").sendEvent("wrun_1", { type: "approved" })).toMatchObject([undefined, { id: "wrun_1" }])
  expect(runtime.resumeHook).toHaveBeenCalledTimes(3)
})

it("rejects an event for a run that ended or does not exist", async () => {
  const { runtime } = install({ "wrun_1": { events: [], status: "completed", workflowName: workflowId } })
  runtime.resumeHook.mockRejectedValue(hookNotFound())

  expect(await useWorkflow("onboard").sendEvent("wrun_1", { type: "approved" })).toMatchObject([{ code: "WORKFLOW_EVENT_NOT_WAITING" }, undefined])
  expect(await useWorkflow("onboard").sendEvent("wrun_404", { type: "approved" })).toMatchObject([{ code: "WORKFLOW_RUN_NOT_FOUND" }, undefined])
  expect(runtime.resumeHook).toHaveBeenCalledTimes(1)
})

it("stops waiting for the event hook after ten seconds", async () => {
  const { runtime } = install({ "wrun_1": { events: [], status: "running", workflowName: workflowId } })
  runtime.resumeHook.mockRejectedValue(hookNotFound())
  vi.useFakeTimers()

  const sent = useWorkflow("onboard").sendEvent("wrun_1", { type: "approved" })
  await vi.advanceTimersByTimeAsync(10_200)

  expect(await sent).toMatchObject([{ code: "WORKFLOW_EVENT_NOT_WAITING" }, undefined])
})
