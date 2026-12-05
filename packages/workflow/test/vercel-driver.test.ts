import { afterEach, expect, it, vi } from "vitest"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { vercelEventToken } from "../src/integrations/vercel.ts"
import { vercelNativeRegistryKey } from "../src/runtime/delay.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { setVercelWorkflowRuntimeLoader, vercelCapabilities } from "../src/runtime/vercel.ts"
import { unwrap } from "./unwrap.ts"

import type { VercelEvent, VercelRun, VercelWorkflowRuntime } from "../src/runtime/vercel.ts"

const workflowId = "workflow//./onboard//OnboardNative"

interface StoredRun {
  events: VercelEvent[]
  result?: unknown
  status: string
  workflowName: string
}

function hookNotFound(): Error {
  return Object.assign(new Error("Hook not found"), { name: "HookNotFoundError" })
}

function install(runs: Record<string, StoredRun> = {}) {
  const inline = vi.fn(async () => "inline")
  const toRun = (id: string): VercelRun => {
    const stored = runs[id]
    return {
      cancel: vi.fn(async () => {
        if (stored) stored.status = "cancelled"
      }),
      completedAt: Promise.resolve(undefined),
      createdAt: Promise.resolve(new Date("2026-01-01T00:00:00Z")),
      exists: Promise.resolve(Boolean(stored)),
      returnValue: Promise.resolve(stored?.result),
      runId: id,
      startedAt: Promise.resolve(undefined),
      get status() {
        return Promise.resolve(stored?.status ?? "pending")
      },
      workflowName: Promise.resolve(stored?.workflowName ?? ""),
    }
  }
  const runtime = {
    getRun: vi.fn(toRun),
    listEvents: vi.fn(async (id: string) => runs[id]?.events ?? []),
    listSteps: vi.fn(async () => []),
    resumeHook: vi.fn<VercelWorkflowRuntime["resumeHook"]>(async () => ({})),
    start: vi.fn<VercelWorkflowRuntime["start"]>(async () => {
      runs["wrun-1"] = { events: [], status: "pending", workflowName: workflowId }
      return toRun("wrun-1")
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

  expect(run).toMatchObject({ id: "wrun-1", provider: "vercel", status: "queued" })
  expect(runtime.start).toHaveBeenCalledWith({ workflowId }, [{ payload: { email: "ada@example.com" }, startAt: Date.parse("2026-01-01T01:00:00Z") }])
  expect(inline).not.toHaveBeenCalled()
})

it("rejects a caller run ID, because Workflow DevKit assigns its own", async () => {
  const { runtime } = install()

  expect(await useWorkflow("onboard").start({}, { id: "mine" })).toMatchObject([{ code: "WORKFLOW_RUN_ID_UNSUPPORTED" }, undefined])
  expect(runtime.start).not.toHaveBeenCalled()
})

it("reports the capabilities of Workflow DevKit and rejects pause, resume and restart", async () => {
  install({ "wrun-1": { events: [], status: "running", workflowName: workflowId } })
  const workflow = useWorkflow("onboard")

  expect(workflow.capabilities).toEqual(vercelCapabilities)
  for (const operation of [workflow.pause, workflow.resume, workflow.restart]) {
    expect(await operation("wrun-1")).toMatchObject([{ code: "WORKFLOW_OPERATION_UNSUPPORTED" }, undefined])
  }
})

it.each([
  { events: [], expected: "running", status: "running" },
  { events: [{ correlationId: "wait-1", eventType: "wait_created" }], expected: "waiting", status: "running" },
  { events: [{ correlationId: "wait-1", eventType: "wait_created" }, { correlationId: "wait-1", eventType: "wait_completed" }], expected: "running", status: "running" },
  { events: [], expected: "queued", status: "pending" },
  { events: [], expected: "completed", status: "completed" },
])("maps a $status run with $events.length events to $expected", async ({ events, expected, status }) => {
  install({ "wrun-1": { events, result: "done", status, workflowName: workflowId } })

  expect(await unwrap(useWorkflow("onboard").get("wrun-1"))).toMatchObject({ id: "wrun-1", provider: "vercel", status: expected })
})

it("reports a run of another Workflow as unknown", async () => {
  install({ "wrun-1": { events: [], status: "running", workflowName: "workflow//./other//OtherNative" } })

  expect(await unwrap(useWorkflow("onboard").get("wrun-1"))).toEqual({ id: "wrun-1", provider: "vercel", status: "unknown" })
})

it("cancels a running run and returns an ended run as it is", async () => {
  const { runtime } = install({
    "wrun-1": { events: [], status: "running", workflowName: workflowId },
    "wrun-2": { events: [], status: "completed", workflowName: workflowId },
  })

  expect(await unwrap(useWorkflow("onboard").cancel("wrun-1"))).toMatchObject({ status: "cancelled" })
  expect(await unwrap(useWorkflow("onboard").cancel("wrun-2"))).toMatchObject({ status: "completed" })
  expect(runtime.getRun.mock.results.filter(result => result.type === "return" && vi.mocked(result.value.cancel).mock.calls.length)).toHaveLength(1)
})

it("resumes the event hook of the run", async () => {
  const { runtime } = install({ "wrun-1": { events: [], status: "running", workflowName: workflowId } })

  expect(await useWorkflow("onboard").sendEvent("wrun-1", { payload: { by: "ada" }, type: "approved" })).toMatchObject([undefined, { id: "wrun-1" }])
  expect(runtime.resumeHook).toHaveBeenCalledWith(vercelEventToken("wrun-1"), expect.objectContaining({ payload: { by: "ada" }, type: "approved" }))
})

it("waits for the event hook of a run that has not suspended yet", async () => {
  const { runtime } = install({ "wrun-1": { events: [], status: "pending", workflowName: workflowId } })
  runtime.resumeHook.mockRejectedValueOnce(hookNotFound()).mockRejectedValueOnce(hookNotFound())

  expect(await useWorkflow("onboard").sendEvent("wrun-1", { type: "approved" })).toMatchObject([undefined, { id: "wrun-1" }])
  expect(runtime.resumeHook).toHaveBeenCalledTimes(3)
})

it("rejects an event for a run that ended or does not exist", async () => {
  const { runtime } = install({ "wrun-1": { events: [], status: "completed", workflowName: workflowId } })
  runtime.resumeHook.mockRejectedValue(hookNotFound())

  expect(await useWorkflow("onboard").sendEvent("wrun-1", { type: "approved" })).toMatchObject([{ code: "WORKFLOW_EVENT_NOT_WAITING" }, undefined])
  expect(await useWorkflow("onboard").sendEvent("wrun-404", { type: "approved" })).toMatchObject([{ code: "WORKFLOW_RUN_NOT_FOUND" }, undefined])
  expect(runtime.resumeHook).toHaveBeenCalledTimes(2)
})

it("stops waiting for the event hook after ten seconds", async () => {
  const { runtime } = install({ "wrun-1": { events: [], status: "running", workflowName: workflowId } })
  runtime.resumeHook.mockRejectedValue(hookNotFound())
  vi.useFakeTimers()

  const sent = useWorkflow("onboard").sendEvent("wrun-1", { type: "approved" })
  await vi.advanceTimersByTimeAsync(10_200)

  expect(await sent).toMatchObject([{ code: "WORKFLOW_EVENT_NOT_WAITING" }, undefined])
})
