import { afterEach, expect, it, vi } from "vitest"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { enableWorkflowDevRuns } from "../src/runtime/dev-runs.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { setVercelWorkflowRuntimeLoader } from "../src/runtime/vercel.ts"

import type { VercelWorkflowRuntime } from "../src/runtime/vercel.ts"
import { unwrap } from "./unwrap.ts"

afterEach(() => {
  resetWorkflowRuntime()
})

function registerWorkflow() {
  const run = vi.fn(async (email: string) => ({ inline: email }))
  const runtime: VercelWorkflowRuntime = {
    getRun: vi.fn(() => {
      throw new Error("A dev server must not read a Workflow DevKit run.")
    }),
    listSteps: vi.fn(async () => []),
    resumeHook: vi.fn(async () => ({ runId: "unused" })),
    start: vi.fn(async () => {
      throw new Error("'start' received an invalid workflow function.")
    }),
  }
  setVercelWorkflowRuntimeLoader(async () => runtime)
  setWorkflowRuntimeConfig({ driver: "vercel" })
  setWorkflowRuntimeRegistry({
    onboard: async () => ({ default: defineWorkflow<{ email: string }>({ run: async event => await run(event.payload.email) }) }),
  })
  return { run, runtime }
}

it("runs a discovered Workflow inline on a development server", async () => {
  enableWorkflowDevRuns()
  const { run, runtime } = registerWorkflow()

  const started = await unwrap(useWorkflow("onboard").start({ email: "ada@example.com" }))
  expect(started).toMatchObject({ metadata: { mode: "inline" }, provider: "vercel" })
  await vi.waitFor(async () => {
    await expect(unwrap(useWorkflow("onboard").get(started.id))).resolves.toMatchObject({ status: "completed" })
  })
  const stored = await unwrap(useWorkflow("onboard").get(started.id))
  expect(stored.result).toEqual({ inline: "ada@example.com" })

  expect(run).toHaveBeenCalledOnce()
  expect(runtime.start).not.toHaveBeenCalled()
  expect(runtime.getRun).not.toHaveBeenCalled()
})

it("keeps the run id that the caller passes on a development server", async () => {
  enableWorkflowDevRuns()
  registerWorkflow()

  await expect(unwrap(useWorkflow("onboard").start({ email: "ada@example.com" }, { id: "run-1" }))).resolves.toMatchObject({ id: "run-1", provider: "vercel" })
})

it.skip("starts the Workflow on Workflow DevKit outside a development server (TODO(U5))", async () => {
  const { run, runtime } = registerWorkflow()

  expect(await useWorkflow("onboard").start({ email: "ada@example.com" })).toMatchObject([{ code: "WORKFLOW_PROVIDER_OPERATION_FAILED" }, undefined])
  expect(runtime.start).toHaveBeenCalledOnce()
  expect(run).not.toHaveBeenCalled()
})
