import { expect, it, vi } from "vitest"

import { createMemoryWorkflowStep, createWorkflowStep } from "../../workflow/src/runtime/execute.ts"
import { defineAgent, runAgentStep } from "../src/index.ts"

function steps(memo: Map<string, unknown>) {
  return createWorkflowStep(createMemoryWorkflowStep(memo), { driver: "openworkflow" })
}

it("reuses completed children after a parent restarts and distinguishes repeated labels", async () => {
  const memo = new Map<string, unknown>()
  const run = vi.fn(async () => "ready")
  const agent = defineAgent({ name: "reviewer", driver: { run }, runtime: false })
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
  const agent = defineAgent({ name: "reviewer", driver: { run }, runtime: false })
  await expect(runAgentStep(steps(memo), "review", agent, { prompt: "one" })).rejects.toThrow()
  expect([...memo.keys()]).toEqual(["review delivery"])
  await expect(runAgentStep(steps(memo), "review", agent, { prompt: "one" })).resolves.toMatchObject({ text: "ready" })
})

it("honors the step retry budget and backoff", async () => {
  const run = vi.fn(async () => { throw new Error("offline") })
  const agent = defineAgent({ name: "reviewer", driver: { run }, runtime: false })
  const provider = createMemoryWorkflowStep()
  const execute = vi.spyOn(provider, "do")
  const step = createWorkflowStep(provider, { driver: "openworkflow" })
  await expect(runAgentStep(step, "review", agent, { prompt: "one" }, {
    retries: { limit: 2, delay: "1ms", backoff: "exponential" },
  })).rejects.toThrow()
  expect(run).toHaveBeenCalledTimes(3)
  expect(execute.mock.calls[1]?.[1].retries.limit).toBe(2)
})

it("aborts the child at the attempt timeout", async () => {
  const aborted = vi.fn()
  const agent = defineAgent({ name: "reviewer",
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

it("delegates a multi-day pause and event wait to the host before starting the child", async () => {
  const order: string[] = []
  const step = createWorkflowStep({
    ...createMemoryWorkflowStep(),
    sleep: async (_name, ms) => { order.push(`sleep ${ms}`) },
    waitForEvent: async (_name, options) => {
      order.push(`wait ${options.type} ${options.timeout}`)
      return { type: "ready", payload: "report", timestamp: new Date(0) }
    },
  }, { driver: "cloudflare" })
  const agent = defineAgent({ name: "reviewer",
    runtime: false,
    driver: { run: async ({ input }) => {
      order.push("run")
      expect(input.context?.workflowEvent).toMatchObject({ type: "ready", payload: "report" })
      return "done"
    } },
  })
  await runAgentStep(step, "review", agent, { prompt: "read" }, {
    delay: "2 days", waitForEvent: { type: "ready", timeout: "1 hour" },
  })
  expect(order).toEqual(["sleep 172800000", "wait ready 3600000", "run"])
})

it("returns null without starting the child when the event times out", async () => {
  const step = createWorkflowStep({
    ...createMemoryWorkflowStep(),
    waitForEvent: async () => null,
  }, { driver: "openworkflow" })
  const run = vi.fn(async () => "unexpected")
  const agent = defineAgent({ name: "reviewer", driver: { run }, runtime: false })
  await expect(runAgentStep(step, "review", agent, { prompt: "read" }, {
    waitForEvent: { type: "ready", timeout: "1 day" },
  })).resolves.toBeNull()
  expect(run).not.toHaveBeenCalled()
})

it.each(["sleep", "event"])("stops a pending %s on caller cancellation", async (kind) => {
  const controller = new AbortController()
  const pending = () => new Promise<never>(() => {})
  const step = createWorkflowStep({
    ...createMemoryWorkflowStep(), sleep: pending, waitForEvent: pending,
  }, { driver: "openworkflow" })
  const run = vi.fn(async () => "unexpected")
  const agent = defineAgent({ name: "reviewer", driver: { run }, runtime: false })
  const result = runAgentStep(step, "review", agent, { prompt: "read", abortSignal: controller.signal },
    kind === "sleep" ? { delay: "1 day" } : { waitForEvent: { type: "ready" } })
  controller.abort(new Error("cancelled"))
  await expect(result).rejects.toThrow("cancelled")
  expect(run).not.toHaveBeenCalled()
}, 1000)

it("rejects a checkpoint for a different child or payload", async () => {
  const memo = new Map<string, unknown>()
  const run = vi.fn(async () => "ready")
  const agent = defineAgent({ name: "reviewer", driver: { run }, runtime: false })
  const other = defineAgent({ name: "editor", driver: { run }, runtime: false })
  await runAgentStep(steps(memo), "review", agent, { prompt: "one", context: { a: 1, b: 2 } })
  await runAgentStep(steps(memo), "review", agent, { context: { b: 2, a: 1 }, prompt: "one" })
  for (const [child, prompt] of [[other, "one"], [agent, "two"]] as const) {
    await expect(runAgentStep(steps(memo), "review", child, { prompt, context: { a: 1, b: 2 } }))
      .rejects.toMatchObject({ code: "AGENT_WORKFLOW_CHILD_CHANGED" })
  }
  expect(run).toHaveBeenCalledOnce()
})

it("keeps the delivery key across a lost result and separates repeated steps", async () => {
  const memo = new Map<string, unknown>()
  const keys: unknown[] = []
  const effects = new Set<unknown>()
  const agent = defineAgent({
    name: "writer",
    runtime: false,
    driver: { run: async ({ input }) => {
      const key = input.context?.workflowIdempotencyKey
      keys.push(key)
      effects.add(key)
      if (keys.length === 1) throw new Error("lost acknowledgement")
      return "done"
    } },
  })
  const write = (step: ReturnType<typeof steps>, prompt = "one") => runAgentStep(step, "write", agent, { prompt })
  await expect(write(steps(memo))).rejects.toThrow()
  await expect(write(steps(memo), "changed")).rejects.toMatchObject({ code: "AGENT_WORKFLOW_CHILD_CHANGED" })
  const resumed = steps(memo)
  await write(resumed)
  await write(resumed)
  expect(keys[0]).toEqual(expect.any(String))
  expect(keys[0]).toBe(keys[1])
  expect(keys[2]).not.toBe(keys[0])
  expect(effects.size).toBe(2)
})

it("runs and replays the input captured before the caller mutates it", async () => {
  const memo = new Map<string, unknown>()
  const run = vi.fn()
  const agent = defineAgent({
    name: "reviewer",
    runtime: false,
    driver: { run: async ({ input }) => {
      run()
      expect(input.context?.label).toBe("original")
      return String(input.prompt)
    } },
  })
  const input = { prompt: "one", context: { label: "original" } }
  const pending = runAgentStep(steps(memo), "review", agent, input)
  input.prompt = "two"
  input.context.label = "changed"
  await expect(pending).resolves.toMatchObject({ text: "one" })
  const replay = await runAgentStep(steps(memo), "review", agent, { prompt: "one", context: { label: "original" } })
  expect(replay).toMatchObject({ text: "one" })
  expect(run).toHaveBeenCalledOnce()
})
