import { afterAll, beforeEach, expect, it, vi } from "vitest"

import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"

import { defineWorkflow } from "../src/definition.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { runWithWorkflowRuntimeEvent, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const mode = enableViteHubTestMode()
const runSpy = vi.fn()
const definition = defineWorkflow<{ day?: number, userId?: number }>({ run: runSpy })

beforeEach(async () => {
  await mode.reset()
  runSpy.mockClear()
  setWorkflowRuntimeConfig({ driver: "openworkflow" })
  setWorkflowRuntimeRegistry({ onboarding: async () => ({ default: definition }), digest: async () => ({ default: definition }) })
})

afterAll(async () => {
  await mode.reset()
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
  setWorkflowRuntimeConfig(undefined)
  setWorkflowRuntimeRegistry(undefined)
})

it("records valid starts without a provider or run(), and reset empties the list", async () => {
  const onboarding = useWorkflow("onboarding")
  const digest = useWorkflow("digest")
  const started = await unwrap(onboarding.start({ userId: 1 }, { id: "run-1" }))
  expect(started).toEqual({ id: "run-1", payload: { userId: 1 }, provider: "openworkflow", status: "queued" })
  expect(await unwrap(onboarding.start({ userId: 2 }, { id: "run-1" }))).toEqual(started)
  const pending: Promise<unknown>[] = []
  await runWithWorkflowRuntimeEvent({ waitUntil: (promise: Promise<unknown>) => pending.push(promise) }, () => {
    expect(digest.defer({ day: 1 })).toBeUndefined()
    expect(digest.defer({ day: 3 })).toBeUndefined()
    expect(pending).toHaveLength(2)
  })
  await Promise.all(pending)
  await unwrap(digest.start({ day: 2 }))

  expect(mode.peek("workflow")).toMatchObject([
    { deferred: false, id: "run-1", payload: { userId: 1 }, workflow: "onboarding" },
    { deferred: true, payload: { day: 1 }, workflow: "digest" },
    { deferred: true, payload: { day: 3 }, workflow: "digest" },
    { deferred: false, payload: { day: 2 }, workflow: "digest" },
  ])
  expect(await unwrap(onboarding.cancel("run-1"))).toMatchObject({ id: "run-1", status: "cancelled" })
  expect(await unwrap(onboarding.get("run-1"))).toMatchObject({ status: "cancelled" })
  expect(await unwrap(onboarding.get("missing"))).toEqual({ id: "missing", provider: "openworkflow", status: "unknown" })
  expect(runSpy).not.toHaveBeenCalled()

  await mode.reset()
  expect(mode.peek("workflow")).toBeUndefined()
})

it("rejects starts, reads, cancellations, and events when Workflow is disabled", async () => {
  setWorkflowRuntimeConfig(false)
  const onboarding = useWorkflow("onboarding")
  await expect(onboarding.start({})).rejects.toMatchObject({ code: "WORKFLOW_DISABLED" })
  await expect(onboarding.get("run-1")).rejects.toMatchObject({ code: "WORKFLOW_DISABLED" })
  await expect(onboarding.cancel("run-1")).rejects.toMatchObject({ code: "WORKFLOW_DISABLED" })
  await expect(onboarding.sendEvent("run-1", { type: "approved" })).rejects.toMatchObject({ code: "WORKFLOW_DISABLED" })
  expect(mode.peek("workflow")).toBeUndefined()
})

it("rejects unknown Definitions before starts and cancellations, and logs deferred failures", async () => {
  const missing = useWorkflow("missing")
  await expect(missing.start({})).rejects.toMatchObject({ code: "WORKFLOW_DEFINITION_NOT_FOUND" })
  await expect(missing.cancel("run-1")).rejects.toMatchObject({ code: "WORKFLOW_DEFINITION_NOT_FOUND" })
  const pending: Promise<unknown>[] = []
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  try {
    await runWithWorkflowRuntimeEvent({ waitUntil: (promise: Promise<unknown>) => pending.push(promise) }, () => {
      expect(missing.defer({})).toBeUndefined()
      expect(missing.defer()).toBeUndefined()
      expect(pending).toHaveLength(2)
    })
    await Promise.all(pending)
    expect(log).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledWith('[vitehub] Deferred Workflow start failed for "missing"', expect.objectContaining({ code: "WORKFLOW_DEFINITION_NOT_FOUND" }))
  }
  finally {
    log.mockRestore()
  }
  expect(mode.peek("workflow")).toBeUndefined()
})

it.each(["cloudflare", "openworkflow", "vercel"] as const)("captures %s cancellations and custom run IDs", async (driver) => {
  setWorkflowRuntimeConfig({ driver })
  const onboarding = useWorkflow("onboarding")
  const run = await unwrap(onboarding.start({}, { id: "custom" }))
  expect(run).toMatchObject({ id: "custom", provider: driver, status: "queued" })
  expect(await unwrap(onboarding.cancel(run.id))).toMatchObject({ provider: driver, status: "cancelled" })
  expect(await unwrap(onboarding.get(run.id))).toMatchObject({ status: "cancelled" })
})

it("accepts an event for a recorded run without loading a provider, and rejects one for an unknown run", async () => {
  const onboarding = useWorkflow("onboarding")
  const started = await unwrap(onboarding.start({}))

  expect(await onboarding.sendEvent(started.id, { payload: "approved", type: "approval" })).toEqual([undefined, { id: started.id }])
  expect(await onboarding.sendEvent("missing", { type: "approval" })).toMatchObject([{ code: "WORKFLOW_RUN_NOT_FOUND" }, undefined])
})
