import { afterEach, expect, it, vi } from "vitest"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { vercelNativeRegistryKey } from "../src/runtime/delay.ts"
import { enableWorkflowDevRuns } from "../src/runtime/dev-runs.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { setVercelWorkflowRuntimeLoader } from "../src/runtime/vercel.ts"

import type { VercelWorkflowRuntime } from "../src/runtime/vercel.ts"
import { unwrap } from "./unwrap.ts"

afterEach(() => {
  resetWorkflowRuntime()
})

function registerWorkflow(nativeIds?: unknown) {
  const run = vi.fn(async (email: string) => ({ inline: email }))
  const runtime: VercelWorkflowRuntime = {
    getHookByToken: vi.fn(async () => {
      throw new Error("A dev server must not read a Workflow DevKit hook.")
    }),
    getRun: vi.fn(() => {
      throw new Error("A dev server must not read a Workflow DevKit run.")
    }),
    listEvents: vi.fn(async () => []),
    listRuns: async () => ({ data: [], hasMore: false }),
    listSteps: vi.fn(async () => []),
    resumeHook: vi.fn(async () => ({})),
    start: vi.fn(async () => {
      throw new Error("'start' received an invalid workflow function.")
    }),
  }
  setVercelWorkflowRuntimeLoader(async () => runtime)
  setWorkflowRuntimeConfig({ driver: "vercel" })
  setWorkflowRuntimeRegistry(Object.assign(
    { onboard: async () => ({ default: defineWorkflow<{ email: string }>({ run: async event => await run(event.payload.email) }) }) },
    nativeIds === undefined ? {} : { [Symbol.for(vercelNativeRegistryKey)]: nativeIds },
  ))
  return { run, runtime }
}

it("runs a discovered Workflow inline on a development server", async () => {
  enableWorkflowDevRuns()
  const { run, runtime } = registerWorkflow()

  const started = await unwrap(useWorkflow("onboard").start({ email: "ada@example.com" }))
  expect(started).toMatchObject({ driver: "vercel", metadata: { mode: "inline" } })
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

  await expect(unwrap(useWorkflow("onboard").start({ email: "ada@example.com" }, { id: "run-1" }))).resolves.toMatchObject({ driver: "vercel", id: "run-1" })
})

it("starts the Workflow on Workflow DevKit when the Vercel build generated its entry", async () => {
  const { run, runtime } = registerWorkflow({ onboard: "workflow//./onboard//OnboardNative" })

  expect(await useWorkflow("onboard").start({ email: "ada@example.com" })).toMatchObject([{ code: "WORKFLOW_PROVIDER_OPERATION_FAILED" }, undefined])
  expect(runtime.start).toHaveBeenCalledWith({ workflowId: "workflow//./onboard//OnboardNative" }, [{ payload: { email: "ada@example.com" } }])
  expect(run).not.toHaveBeenCalled()
})

it.each([
  ["a non-string id", { onboard: 42 }],
  ["an inherited name", Object.create({ onboard: "workflow//./onboard//OnboardNative" }) as Record<string, string>],
  ["a non-object map", "workflow//./onboard//OnboardNative"],
])("runs the Workflow inline when the Vercel registry holds %s", async (_label, nativeIds) => {
  enableWorkflowDevRuns()
  const { run, runtime } = registerWorkflow(nativeIds)

  await unwrap(useWorkflow("onboard").start({ email: "ada@example.com" }))
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
  expect(runtime.start).not.toHaveBeenCalled()
})
