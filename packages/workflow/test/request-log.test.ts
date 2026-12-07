import { afterAll, beforeEach, expect, it, vi } from "vitest"

import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"

import { defineWorkflow } from "../src/definition.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { enterWorkflowRuntimeEvent, getWorkflowRuntimeEvent, runWithWorkflowRequestEvent, runWithWorkflowRuntimeEvent, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const mode = enableViteHubTestMode()
const definition = defineWorkflow<{ day?: number, userId?: number }>({ run: vi.fn() })

function requestEvent() {
  const log = { set: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const pending: Promise<unknown>[] = []
  const req = Object.assign(new Request("https://shop.example/orders", { method: "POST" }), { context: { log } })
  return { event: { req, waitUntil: (promise: Promise<unknown>) => pending.push(promise) }, log, pending }
}

beforeEach(async () => {
  await mode.reset()
  setWorkflowRuntimeConfig({ driver: "openworkflow" })
  setWorkflowRuntimeRegistry({ digest: async () => ({ default: definition }), onboarding: async () => ({ default: definition }) })
})

afterAll(async () => {
  await mode.reset()
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
  setWorkflowRuntimeConfig(undefined)
  setWorkflowRuntimeRegistry(undefined)
})

it("names the runs that a request starts on its wide event, once each", async () => {
  const { event, log, pending } = requestEvent()
  const onboarding = useWorkflow("onboarding")
  const digest = useWorkflow("digest")

  await runWithWorkflowRuntimeEvent(event, async () => {
    await unwrap(onboarding.start({ userId: 1 }, { id: "run-1" }))
    await unwrap(onboarding.start({ userId: 1 }, { id: "run-1" }))
    onboarding.defer({ userId: 2 })
    await Promise.all(pending)
    await unwrap(digest.start({ day: 1 }, { id: "run-2" }))
  })

  expect(log.set.mock.calls).toEqual([
    [{ workflow: { started: 1, runIds: ["run-1"] } }],
    [{ workflow: { started: 2, runIds: ["run-2"] } }],
  ])
})

it("names the runs in the Workflow request scope and keeps the provider event", async () => {
  const { event, log } = requestEvent()

  const providerEvent = await runWithWorkflowRequestEvent(event, async () => {
    await unwrap(useWorkflow("onboarding").start({ userId: 1 }, { id: "run-3" }))
    return getWorkflowRuntimeEvent()
  })

  expect(log.set.mock.calls).toEqual([[{ workflow: { started: 1, runIds: ["run-3"] } }]])
  expect(providerEvent).not.toBe(event)
})

it("sets nothing without a request log, or for the event of an earlier request", async () => {
  const { event, log } = requestEvent()
  await new Promise<void>(resolve => setImmediate(() => {
    enterWorkflowRuntimeEvent(event)
    resolve()
  }))

  await runWithWorkflowRuntimeEvent({ req: new Request("https://shop.example/orders") }, () => unwrap(useWorkflow("onboarding").start({ userId: 1 })))
  await unwrap(useWorkflow("onboarding").start({ userId: 2 }))

  expect(log.set).not.toHaveBeenCalled()
})
