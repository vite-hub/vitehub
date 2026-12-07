import { setTimeout as delay } from "node:timers/promises"
import { runInNewContext } from "node:vm"

import { FatalError } from "workflow"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { defineWorkflow } from "../src/definition.ts"
import { NonRetryableError } from "../src/index.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { runCloudflareWorkflow } from "../src/runtime/cloudflare-runner.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import type { CloudflareWorkflowStep } from "../src/runtime/cloudflare-runner.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const calls: string[] = []
const caught: unknown[] = []

const declineInRun = defineWorkflow({ run: async () => {
  calls.push("charge")
  throw new NonRetryableError("card declined")
} })

const declineInStep = defineWorkflow({
  run: async (_event, step) => {
    await step.do("charge", () => {
      calls.push("charge")
      throw new NonRetryableError("card declined", { cause: new Error("issuer said no") })
    })
    return await step.do("ship", () => calls.push("ship"))
  },
})

const refundAfterDecline = defineWorkflow({
  run: async (_event, step) => {
    try {
      await step.do("charge", () => {
        calls.push("charge")
        throw new NonRetryableError("card declined")
      })
    }
    catch (error) {
      caught.push(error)
    }
    await step.sleep("cool down", "200ms")
    return "refunded"
  },
})

beforeEach(() => {
  resetWorkflowRuntime()
  calls.length = 0
  caught.length = 0
})

describe("NonRetryableError", () => {
  it("has the fields that Cloudflare and Workflow DevKit read", () => {
    const cause = new Error("issuer said no")
    const error = new NonRetryableError("card declined", { cause })

    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ cause, fatal: true, isRetryable: false, message: "card declined", name: "NonRetryableError" })
  })

  it("is a FatalError for the installed Workflow DevKit, so a Vercel step does not retry", () => {
    expect(FatalError.is(new NonRetryableError("card declined"))).toBe(true)
  })
})

describe("Cloudflare", () => {
  class CloudflareNonRetryableError extends Error {}
  function cloudflareStep(): CloudflareWorkflowStep {
    return {
      sleep: async () => {},
      do: async (_name, _options, run) => {
        for (let attempt = 1; ; attempt++) {
          try {
            return await run()
          }
          catch (error) {
            if (error instanceof CloudflareNonRetryableError || attempt === 3) throw error
          }
        }
      },
    }
  }

  it.each([
    ["step.do()", declineInStep],
    ["run()", declineInRun],
  ])("stops the retries of %s", async (_label, definition) => {
    const createNonRetryableError = vi.fn((error: Error) => new CloudflareNonRetryableError(error.message))

    await expect(runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      createNonRetryableError,
      env: {},
      event: { instanceId: "run-1" },
      name: "decline",
      registry: { decline: async () => ({ default: definition }) },
      step: cloudflareStep(),
    })).rejects.toThrow(CloudflareNonRetryableError)

    expect(calls).toEqual(["charge"])
    expect(createNonRetryableError).toHaveBeenCalledWith(expect.objectContaining({ message: "card declined", name: "NonRetryableError" }))
  })

  it("finds the error by its name when it comes from another bundle without `isRetryable`", async () => {
    const foreign = runInNewContext("Object.assign(new Error('card declined'), { name: 'NonRetryableError' })") as Error
    const createNonRetryableError = vi.fn((error: Error) => new CloudflareNonRetryableError(error.message))

    await expect(runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      createNonRetryableError,
      env: {},
      event: { instanceId: "run-1" },
      name: "decline",
      registry: { decline: async () => ({ default: defineWorkflow({ run: () => { calls.push("charge"); throw foreign } }) }) },
      step: cloudflareStep(),
    })).rejects.toThrow(CloudflareNonRetryableError)

    expect(calls).toEqual(["charge"])
  })
})

describe("Inline runs", () => {
  it.each([
    ["step.do()", declineInStep],
    ["run()", declineInRun],
  ])("fail at once from %s and report the message", async (_label, definition) => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({ decline: async () => ({ default: definition }) })

    const started = await unwrap(useWorkflow("decline").start())

    await vi.waitFor(async () => {
      await expect(unwrap(useWorkflow("decline").get(started.id))).resolves.toMatchObject({
        error: { message: "card declined", name: "NonRetryableError" },
        status: "failed",
      })
    })
    expect(calls).toEqual(["charge"])
  })
})

describe("OpenWorkflow (SQLite)", () => {
  beforeEach(() => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      decline: async () => ({ default: declineInRun }),
      declineInStep: async () => ({ default: declineInStep }),
      refund: async () => ({ default: refundAfterDecline }),
    })
  })

  afterEach(async () => {
    await resetOpenWorkflowRuntime()
  })

  async function tick(): Promise<void> {
    const worker = await createOpenWorkflowWorker()
    await worker.tick()
    await worker.stop()
  }

  it("fails the run at once when step.do() throws it, and reports the step as failed", async () => {
    const started = await unwrap(useWorkflow("declineInStep").start())

    await tick()
    await tick()

    const run = await unwrap(useWorkflow("declineInStep").get(started.id))
    expect(run).toMatchObject({ error: { message: "card declined", name: "NonRetryableError" }, status: "failed" })
    expect(run.steps).toEqual([
      expect.objectContaining({ attempt: 1, error: { message: "card declined" }, name: "charge", status: "failed" }),
    ])
    expect(calls).toEqual(["charge"])
  })

  it("fails the run at once when run() throws it", async () => {
    const started = await unwrap(useWorkflow("decline").start())

    await tick()
    await tick()

    await expect(unwrap(useWorkflow("decline").get(started.id))).resolves.toMatchObject({
      error: { message: "card declined", name: "NonRetryableError" },
      status: "failed",
    })
    expect(calls).toEqual(["charge"])
  })

  it("throws the same error again on replay, without running the step again", async () => {
    const started = await unwrap(useWorkflow("refund").start())

    await tick()
    await expect(unwrap(useWorkflow("refund").get(started.id))).resolves.toMatchObject({ status: "waiting" })

    await delay(300)
    await tick()

    await expect(unwrap(useWorkflow("refund").get(started.id))).resolves.toMatchObject({ result: "refunded", status: "completed" })
    expect(calls).toEqual(["charge"])
    expect(caught).toHaveLength(2)
    for (const error of caught) {
      expect(error).toBeInstanceOf(NonRetryableError)
      expect(error).toMatchObject({ isRetryable: false, message: "card declined", name: "NonRetryableError" })
    }
  })
})
