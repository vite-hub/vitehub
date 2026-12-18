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
