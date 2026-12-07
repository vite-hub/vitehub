import { setTimeout as delay } from "node:timers/promises"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { defineWorkflow } from "../src/definition.ts"
import type { WorkflowDefinition, WorkflowStepContext, WorkflowStepOptions } from "../src/types.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { runCloudflareWorkflow, type CloudflareWorkflowStep } from "../src/runtime/cloudflare-runner.ts"
import { resolveWorkflowStepOptions, runWithWorkflowRetries, runWorkflowStepAttempt } from "../src/runtime/execute.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const attempts: string[] = []
const signals: AbortSignal[] = []

function syncWorkflow(options: WorkflowStepOptions, run: (context: WorkflowStepContext) => unknown): WorkflowDefinition {
  return defineWorkflow({
    run: async (_event, step) => await step.do("sync", options, run),
  })
}

async function waitForAbort({ signal }: WorkflowStepContext) {
  attempts.push("sync")
  signals.push(signal)
  await delay(300, undefined, { signal })
  return "synced"
}

beforeEach(() => {
  resetWorkflowRuntime()
  attempts.length = 0
  signals.length = 0
})

describe("step options", () => {
  it("fills in the default retries", () => {
    expect(resolveWorkflowStepOptions("sync", undefined)).toEqual({ retries: { backoff: "exponential", delayMs: 10_000, limit: 3 } })
    expect(resolveWorkflowStepOptions("sync", { retries: { limit: 0 }, timeout: "2 minutes" }))
      .toEqual({ retries: { backoff: "exponential", delayMs: 10_000, limit: 0 }, timeout: "2 minutes" })
  })

  it.each([
    [{ retries: { limit: -1 } }, "RUNTIME_RETRIES_INVALID", "retries.limit"],
    [{ retries: { limit: 1.5 } }, "RUNTIME_RETRIES_INVALID", "retries.limit"],
    [{ retries: { delay: "soon" } }, "RUNTIME_DURATION_INVALID", "retries.delay"],
    [{ retries: { delay: 5 } }, "RUNTIME_DURATION_INVALID", "retries.delay"],
    [{ retries: { backoff: "random" } }, "RUNTIME_RETRIES_INVALID", "retries.backoff"],
    [{ retries: { attempts: 3 } }, "RUNTIME_RETRIES_INVALID", "retries.attempts"],
    [{ timeout: 0 }, "RUNTIME_DURATION_INVALID", "timeout"],
    [{ timeout: "1 fortnight" }, "RUNTIME_DURATION_INVALID", "timeout"],
    [{ retry: 3 }, "WORKFLOW_STEP_OPTIONS_INVALID", "retry"],
  ])("rejects %j", (options, code, option) => {
    expect(() => resolveWorkflowStepOptions("sync", options)).toThrow(expect.objectContaining({
      code,
      message: expect.stringContaining(`\`${option}\``),
    }))
  })

  it("keeps maxDelay as a cap in milliseconds", () => {
    expect(resolveWorkflowStepOptions("sync", { retries: { backoff: "linear", delay: "1s", maxDelay: "5s" } }))
      .toEqual({ retries: { backoff: "linear", delayMs: 1_000, limit: 3, maxDelayMs: 5_000 } })
  })

  it("caps the scheduled retry delay", async () => {
    const options = resolveWorkflowStepOptions("sync", { retries: { limit: 2, delay: "100ms", backoff: "exponential", maxDelay: "150ms" } })
    const wait = vi.fn(async () => {})

    await expect(runWithWorkflowRetries(options, async (attempt) => {
      if (attempt < 3) throw new Error("retry")
      return attempt
    }, wait)).resolves.toBe(3)
    expect(wait.mock.calls).toEqual([[100, 1], [150, 2]])
  })

  it("fails an inline attempt at its timeout and aborts the step's signal", async () => {
    await expect(runWorkflowStepAttempt("sync", "20ms", waitForAbort))
      .rejects.toMatchObject({ code: "WORKFLOW_STEP_TIMEOUT" })
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[0]?.reason).toMatchObject({ code: "WORKFLOW_STEP_TIMEOUT" })
  })
})

describe("Cloudflare", () => {
  it("passes the step options to step.do() and aborts the signal at the timeout", async () => {
    const configs: unknown[] = []
    const step: CloudflareWorkflowStep = {
      do: async (_name, options, run) => {
        configs.push(options)
        return await run()
      },
      sleep: async () => {},
    }
    const definition = syncWorkflow({ retries: { backoff: "constant", delay: "30 seconds", limit: 5 }, timeout: "20ms" }, waitForAbort)

    await expect(runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      env: {},
      event: { instanceId: "run-1" },
      name: "report",
      registry: { report: async () => ({ default: definition }) },
      step,
    })).rejects.toMatchObject({ code: "WORKFLOW_STEP_TIMEOUT" })

    expect(configs).toEqual([{ retries: { backoff: "constant", delay: 30_000, limit: 5 }, timeout: 1_020 }])
    expect(signals[0]?.aborted).toBe(true)
  })
})

describe("OpenWorkflow (SQLite)", () => {
  afterEach(async () => {
    await resetOpenWorkflowRuntime()
  })

  async function tick(): Promise<void> {
    const worker = await createOpenWorkflowWorker()
    await worker.tick()
    await worker.stop()
  }

  it("runs a step once more for each retry in `limit`, then fails the run", async () => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      report: async () => ({
        default: syncWorkflow({ retries: { delay: "0ms", limit: 1 } }, () => {
          attempts.push("sync")
          throw new Error("GitHub is down")
        }),
      }),
    })
    const started = await unwrap(useWorkflow("report").start())

    for (let tickCount = 0; tickCount < 4; tickCount++) await tick()

    expect(attempts).toEqual(["sync", "sync"])
    await expect(unwrap(useWorkflow("report").get(started.id))).resolves.toMatchObject({ error: { message: "GitHub is down" }, status: "failed" })
  })

  it.each([0, 1])("enforces explicit step timeouts with %i retries", async (limit) => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      report: async () => ({
        default: syncWorkflow({ retries: { delay: "0ms", limit }, timeout: "20ms" }, async () => {
          attempts.push("slow")
          await delay(120)
          return "done"
        }),
      }),
    })
    const started = await unwrap(useWorkflow("report").start())
    for (let tickCount = 0; tickCount < 4; tickCount++) await tick()

    expect(attempts).toHaveLength(limit + 1)
    await expect(unwrap(useWorkflow("report").get(started.id))).resolves.toMatchObject({ error: { name: "WORKFLOW_STEP_TIMEOUT" }, status: "failed" })
  })

  it("fails an attempt at its timeout", async () => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({ report: async () => ({ default: syncWorkflow({ retries: { limit: 0 }, timeout: "20ms" }, waitForAbort) }) })
    const started = await unwrap(useWorkflow("report").start())

    await tick()
    await tick()

    expect(attempts).toEqual(["sync"])
    expect(signals[0]?.aborted).toBe(true)
    await expect(unwrap(useWorkflow("report").get(started.id))).resolves.toMatchObject({ error: { message: expect.stringContaining("timeout of 20ms"), name: "WORKFLOW_STEP_TIMEOUT" }, status: "failed" })
  })
})
