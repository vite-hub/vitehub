import { afterAll, beforeEach, expect, it, vi } from "vitest"

import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"

import { createWorkflow, deferWorkflow, startWorkflow } from "../src/runtime/client.ts"
import { enterWorkflowRequestEvent, enterWorkflowRuntimeEvent, getWorkflowRuntimeEvent, runWithWorkflowRuntimeEvent, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const mode = enableViteHubTestMode()

function requestEvent() {
  const log = { set: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const pending: Promise<unknown>[] = []
  const req = Object.assign(new Request("https://shop.example/orders", { method: "POST" }), { context: { log } })
  return { event: { req, waitUntil: (promise: Promise<unknown>) => pending.push(promise) }, log, pending }
}

beforeEach(async () => {
  await mode.reset()
  setWorkflowRuntimeConfig({ driver: "openworkflow" })
  setWorkflowRuntimeRegistry({ digest: async () => ({ handler: vi.fn() }), onboarding: async () => ({ handler: vi.fn() }) })
})

afterAll(async () => {
  await mode.reset()
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
  setWorkflowRuntimeConfig(undefined)
  setWorkflowRuntimeRegistry(undefined)
})

it("names the runs that a request starts on its wide event, once each", async () => {
  const { event, log, pending } = requestEvent()
  const digest = createWorkflow<{ day: number }>("digest")

  await runWithWorkflowRuntimeEvent(event, async () => {
    await unwrap(startWorkflow("onboarding", { userId: 1 }, { id: "run-1" }))
    await unwrap(startWorkflow("onboarding", { userId: 1 }, { id: "run-1" }))
    deferWorkflow("onboarding", { userId: 2 })
    await Promise.all(pending)
    await unwrap(digest.start({ day: 1 }, { id: "run-2" }))
  })

  expect(log.set.mock.calls).toEqual([
    [{ workflow: { started: 1, runIds: ["run-1"] } }],
    [{ workflow: { started: 2, runIds: ["run-2"] } }],
  ])
})

it("names the runs of a request that the Workflow middleware entered, and keeps the provider event", async () => {
  const { event, log } = requestEvent()

  const providerEvent = await new Promise<unknown>((resolve, reject) => setImmediate(() => {
    enterWorkflowRequestEvent(event)
    unwrap(startWorkflow("onboarding", { userId: 1 }, { id: "run-3" })).then(() => resolve(getWorkflowRuntimeEvent()), reject)
  }))

  expect(log.set.mock.calls).toEqual([[{ workflow: { started: 1, runIds: ["run-3"] } }]])
  expect(providerEvent).not.toBe(event)
})

it("sets nothing without a request log, or for the event of an earlier request", async () => {
  const { event, log } = requestEvent()
  await new Promise<void>(resolve => setImmediate(() => {
    enterWorkflowRuntimeEvent(event)
    resolve()
  }))

  await runWithWorkflowRuntimeEvent({ req: new Request("https://shop.example/orders") }, () => unwrap(startWorkflow("onboarding", { userId: 1 })))
  await unwrap(startWorkflow("onboarding", { userId: 2 }))

  expect(log.set).not.toHaveBeenCalled()
})
