import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest"

import { onRunFailed } from "@vite-hub/runtime/internal/run-failed"

import { defineWorkflow } from "../src/definition.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { runCloudflareWorkflow } from "../src/runtime/cloudflare-runner.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { registerInlineWorkflowDefinition, resetWorkflowRuntime, runWithWorkflowRuntimeEvent, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

import type { RunFailedEvent } from "@vite-hub/runtime/internal/run-failed"
import type { CloudflareWorkflowStep } from "../src/runtime/cloudflare-runner.ts"

let events: RunFailedEvent[] = []
let stop: () => void

beforeEach(async () => {
  resetWorkflowRuntime()
  await resetOpenWorkflowRuntime()
  events = []
  stop = onRunFailed((event) => {
    events.push(event)
  })
})

afterEach(async () => {
  stop()
  await resetOpenWorkflowRuntime()
})

it("sends workflow.failed when an inline run fails", async () => {
  setWorkflowRuntimeConfig({ driver: "vercel" })
  setWorkflowRuntimeRegistry({
    "charge-card": async () => defineWorkflow({ run: async () => {
      throw Object.assign(new TypeError("card declined"), { code: "CARD_DECLINED" })
    } }),
  })
  const workflow = useWorkflow("charge-card")

  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  const listener = vi.fn(() => pending)
  const unsubscribe = onRunFailed(listener)
  const wake = vi.fn<(task: Promise<unknown>) => void>()
  onTestFinished(async () => {
    release()
    await wake.mock.calls[0]?.[0]
    unsubscribe()
  })
  await runWithWorkflowRuntimeEvent({ waitUntil: wake }, () => unwrap(workflow.start({}, { id: "inline-1" })))
  await vi.waitFor(async () => expect((await unwrap(workflow.get("inline-1"))).status).toBe("failed"))
  expect(listener).toHaveBeenCalledOnce()
  expect(wake).toHaveBeenCalledOnce()
  expect(events).toEqual([{ event: "workflow.failed", workflow: "charge-card", runId: "inline-1", error: { message: "card declined", code: "CARD_DECLINED" }, failedAt: expect.any(String) }])
})

it("sends workflow.failed once when Cloudflare replays a failed instance", async () => {
  const checkpoints = new Map<string, unknown>()
  const step: CloudflareWorkflowStep = {
    async do<TResult>(name: string, _options: unknown, run: () => Promise<TResult>): Promise<TResult> {
      if (checkpoints.has(name)) return structuredClone(checkpoints.get(name)) as TResult
      const result = await run()
      checkpoints.set(name, result)
      return result
    },
    sleep: async () => {},
  }
  const work = vi.fn(async () => { throw new Error("CSV is empty") })
  const run = () => runCloudflareWorkflow({
    config: { driver: "cloudflare" },
    env: {},
    event: { instanceId: "cf-1" },
    name: "import-orders",
    registry: { "import-orders": async () => defineWorkflow({ run: work }) },
    step,
  })
  await expect(run()).rejects.toThrow("CSV is empty")
  await expect(run()).rejects.toThrow("CSV is empty")

  expect(events).toEqual([expect.objectContaining({ event: "workflow.failed", workflow: "import-orders", runId: "cf-1", error: { message: "CSV is empty" } })])
})

it("skips the internal Workflow of an Agent turn, which reports invocation.failed instead", async () => {
  setWorkflowRuntimeConfig({ driver: "vercel" })
  registerInlineWorkflowDefinition("agent-turn", { internalAgentWorkflow: true, run: async () => {
    throw new Error("model down")
  } })
  const workflow = useWorkflow("agent-turn")

  await unwrap(workflow.start({}, { id: "turn-1" }))
  await vi.waitFor(async () => expect((await unwrap(workflow.get("turn-1"))).status).toBe("failed"))

  expect(events).toEqual([])
})

it("sends workflow.failed for an OpenWorkflow run only when no retry is left", async () => {
  let failStep = true
  setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
  setWorkflowRuntimeRegistry({
    "onboard-user": async () => defineWorkflow({
      run: async (_event, step) => await step.do("create user", () => {
        if (failStep) throw new Error("The user store is down.")
        return { id: "user-1" }
      }),
    }),
    "send-digest": async () => defineWorkflow({
      run: async () => {
        throw new Error("SMTP timeout")
      },
    }),
  })

  const retried = await unwrap(useWorkflow("onboard-user").start({}))
  const failed = await unwrap(useWorkflow("send-digest").start({}))
  const worker = await createOpenWorkflowWorker()
  await worker.tick()
  await worker.stop()

  expect((await unwrap(useWorkflow("onboard-user").get(retried.id))).status).not.toBe("failed")
  expect((await unwrap(useWorkflow("send-digest").get(failed.id))).status).toBe("failed")
  expect(events).toEqual([expect.objectContaining({ event: "workflow.failed", workflow: "send-digest", runId: failed.id, error: expect.objectContaining({ message: "SMTP timeout" }) })])
  failStep = false
})
