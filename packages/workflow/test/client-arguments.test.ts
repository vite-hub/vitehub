import { beforeEach, expect, it } from "vitest"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"

beforeEach(() => {
  resetWorkflowRuntime()
  setWorkflowRuntimeRegistry({
    checkout: async () => ({ default: defineWorkflow({ run: async () => "done" }) }),
  })
})

it("rejects an empty run id instead of making a random one", async () => {
  const [error] = await useWorkflow("checkout").start({}, { id: "" })
  expect(error).toMatchObject({ code: "WORKFLOW_RUN_ID_INVALID" })
})

it("rejects an event without a type", async () => {
  const [, run] = await useWorkflow("checkout").start({}, { id: "checkout-1" })
  expect(run?.id).toBe("checkout-1")
  const [error] = await useWorkflow("checkout").sendEvent("checkout-1", { type: "" })
  expect(error).toMatchObject({ code: "WORKFLOW_EVENT_INVALID" })
})

it("rejects a list cursor that the inline driver did not issue", async () => {
  const [error] = await useWorkflow("checkout").list({ cursor: "nope" })
  expect(error).toMatchObject({ code: "WORKFLOW_LIST_OPTIONS_INVALID" })
})
