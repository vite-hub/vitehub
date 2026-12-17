import { expect, it, vi } from "vitest"

import { createMemoryWorkflowStep, createWorkflowStep } from "../../workflow/src/runtime/execute.ts"
import { defineAgent, runAgentStep } from "../src/index.ts"

function steps(memo: Map<string, unknown>) {
  return createWorkflowStep(createMemoryWorkflowStep(memo), { driver: "openworkflow" })
}

it("reuses completed children after a parent restarts and distinguishes repeated labels", async () => {
  const memo = new Map<string, unknown>()
  const run = vi.fn(async () => "ready")
  const agent = defineAgent({ driver: { run }, runtime: false })
  for (const step of [steps(memo), steps(memo)]) {
    for (const prompt of ["one", "two"]) {
      expect(await runAgentStep(step, "review", agent, { prompt })).toMatchObject({ text: "ready" })
    }
  }
  expect(run).toHaveBeenCalledTimes(2)
})

it("does not checkpoint a failure or retry a child by default", async () => {
  const memo = new Map<string, unknown>()
  const run = vi.fn(async () => "ready").mockRejectedValueOnce(new Error("offline"))
  const agent = defineAgent({ driver: { run }, runtime: false })
  await expect(runAgentStep(steps(memo), "review", agent, { prompt: "one" })).rejects.toThrow()
  expect(memo.size).toBe(0)
  await expect(runAgentStep(steps(memo), "review", agent, { prompt: "one" })).resolves.toMatchObject({ text: "ready" })
})

it("honors the step retry budget and backoff", async () => {
  const run = vi.fn(async () => { throw new Error("offline") })
  const agent = defineAgent({ driver: { run }, runtime: false })
  const provider = createMemoryWorkflowStep()
  const execute = vi.spyOn(provider, "do")
  const step = createWorkflowStep(provider, { driver: "openworkflow" })
  await expect(runAgentStep(step, "review", agent, { prompt: "one" }, {
    retries: { limit: 2, delay: "1ms", backoff: "exponential" },
  })).rejects.toThrow()
  expect(run).toHaveBeenCalledTimes(3)
  expect(execute.mock.calls[0]?.[1].retries.limit).toBe(2)
})

it("aborts the child at the attempt timeout", async () => {
  const aborted = vi.fn()
  const agent = defineAgent({
    runtime: false,
    driver: { run: async ({ input }) => {
      await new Promise<void>(resolve => input.abortSignal?.addEventListener("abort", () => {
        aborted()
        resolve()
      }, { once: true }))
      return "late"
    } },
  })
  await expect(runAgentStep(steps(new Map()), "review", agent, { prompt: "one" }, { timeout: "100ms" })).rejects.toMatchObject({ code: "WORKFLOW_STEP_TIMEOUT" })
  expect(aborted).toHaveBeenCalledOnce()
})
