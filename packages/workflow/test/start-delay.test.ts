import { afterEach, describe, expect, it, vi } from "vitest"
import { sleep as workflowSleep } from "workflow"

import { defineWorkflow } from "../src/definition.ts"
import { vercelWorkflowSleepSymbol } from "../src/internal/vite-build.ts"
import { getCloudflareWorkflowBindingName } from "../src/integrations/cloudflare.ts"
import { runCloudflareWorkflow } from "../src/runtime/cloudflare-runner.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { getOpenWorkflowRuntime, resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { enterWorkflowRuntimeEvent, resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

import type { CloudflareWorkflowStep } from "../src/runtime/cloudflare-runner.ts"

afterEach(async () => {
  resetWorkflowRuntime()
  await resetOpenWorkflowRuntime()
})

async function waitFor(check: () => Promise<boolean>, timeout = 2_000) {
  const end = Date.now() + timeout
  while (!await check()) {
    if (Date.now() > end) throw new Error("Timed out")
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

function remindWorkflow(seen: unknown[]) {
  return defineWorkflow<{ to: string }>({
    run: (event) => {
      seen.push(event.payload)
      return "sent"
    },
  })
}

describe("inline runs", () => {
  function inlineWorkflow() {
    const seen: unknown[] = []
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({ remind: async () => ({ default: remindWorkflow(seen) }) })
    return { remind: useWorkflow("remind"), seen }
  }

  it("reports queued and runs the workflow after the delay", async () => {
    const { remind, seen } = inlineWorkflow()
    const startedAt = Date.now()

    const run = await unwrap(remind.start({ to: "ada" }, { delay: "150ms" }))

    expect(run.status).toBe("queued")
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(seen).toEqual([])
    await expect(unwrap(remind.get(run.id))).resolves.toMatchObject({ status: "queued" })
    await waitFor(async () => (await unwrap(remind.get(run.id))).status === "completed")
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(140)
    expect(seen).toEqual([{ to: "ada" }])
  })

  it("warns once per Workflow about a delayed inline run outside `vite dev`", async () => {
    const { remind, seen } = inlineWorkflow()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.stubEnv("NODE_ENV", "production")
    try {
      await unwrap(remind.start({ to: "a" }, { delay: "50ms", id: "later-a" }))
      await unwrap(remind.start({ to: "b" }, { delay: "50ms", id: "later-b" }))
      expect(warn).toHaveBeenCalledOnce()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("The Workflow \"remind\" starts later in an inline run. A timer in this process holds the run, so a restart loses it."))
      await waitFor(async () => seen.length === 2)
    }
    finally {
      vi.unstubAllEnvs()
      warn.mockRestore()
    }
  })

  it("accepts a duration string and a future Date", async () => {
    const { remind, seen } = inlineWorkflow()

    const byString = await unwrap(remind.start({ to: "a" }, { delay: "100ms", id: "by-string" }))
    const byDate = await unwrap(remind.start({ to: "b" }, { delay: new Date(Date.now() + 100), id: "by-date" }))

    await expect(unwrap(remind.get(byString.id))).resolves.toMatchObject({ status: "queued" })
    await expect(unwrap(remind.get(byDate.id))).resolves.toMatchObject({ status: "queued" })
    await waitFor(async () => seen.length === 2)
  })

  it("starts now for a Date in the past", async () => {
    const { remind, seen } = inlineWorkflow()

    const run = await unwrap(remind.start({ to: "ada" }, { delay: new Date(Date.now() - 60_000) }))

    await waitFor(async () => (await unwrap(remind.get(run.id))).status === "completed", 500)
    expect(seen).toHaveLength(1)
  })

  it.each([
    -1,
    150,
    Number.NaN,
    "-1 hour",
    "soon",
    "10",
    "1 month",
  ])("rejects the delay %s with RUNTIME_DURATION_INVALID", async (delay) => {
    const { remind, seen } = inlineWorkflow()

    await expect(remind.start({ to: "ada" }, { delay: delay as never })).resolves.toMatchObject([{ code: "RUNTIME_DURATION_INVALID" }, undefined])
    expect(seen).toEqual([])
  })

  it("shows the string form when the delay is a number", async () => {
    const { remind } = inlineWorkflow()

    await expect(remind.start({ to: "ada" }, { delay: 300_000 as never })).resolves.toMatchObject([{ fix: expect.stringContaining("\"5m\"") }, undefined])
  })

  it.each([new Date(Number.NaN), "300000000000 weeks"])("rejects the delay %s, which a Date cannot hold, with WORKFLOW_START_DELAY_INVALID", async (delay) => {
    const { remind, seen } = inlineWorkflow()

    await expect(remind.start({ to: "ada" }, { delay: delay as never })).resolves.toMatchObject([{ code: "WORKFLOW_START_DELAY_INVALID" }, undefined])
    expect(seen).toEqual([])
  })
})

describe("OpenWorkflow", () => {
  const config = { driver: "openworkflow", sqlite: { path: ":memory:" } } as const

  it("keeps a delayed run queued until its start time", async () => {
    const seen: unknown[] = []
    setWorkflowRuntimeConfig(config)
    setWorkflowRuntimeRegistry({ remind: async () => ({ default: remindWorkflow(seen) }) })
    const remind = useWorkflow("remind")
    const before = Date.now()

    const run = await unwrap(remind.start({ to: "ada" }, { delay: "1 hour", id: "remind-ada" }))

    expect(run).toMatchObject({ id: "remind-ada", status: "queued" })
    const runtime = await getOpenWorkflowRuntime(config)
    const stored = await runtime.backend.getWorkflowRun({ workflowRunId: (await runtime.findRunId("remind", "remind-ada")) ?? "remind-ada" })
    expect(stored?.availableAt?.getTime()).toBeGreaterThanOrEqual(before + 3_600_000)

    const worker = await createOpenWorkflowWorker()
    await worker.tick()
    expect(seen).toEqual([])
    await expect(unwrap(remind.get("remind-ada"))).resolves.toMatchObject({ status: "queued" })

    const db: { prepare(sql: string): { run(...values: unknown[]): unknown } } = Reflect.get(runtime.backend, "db")
    db.prepare(`UPDATE "workflow_runs" SET "available_at" = ?`).run(new Date(Date.now() - 1_000).toISOString())
    await worker.tick()
    await waitFor(async () => (await unwrap(remind.get("remind-ada"))).status === "completed")
    await worker.stop()
    expect(seen).toEqual([{ to: "ada" }])
  })
})

describe("Cloudflare", () => {
  function cloudflareBinding() {
    const binding = {
      createBatch: vi.fn(async (batch: { id: string, params: unknown }[]) => batch.map(({ id }) => ({ id, status: async () => ({ status: "queued" }) }))),
      get: vi.fn(async (id: string) => ({ id, status: async () => ({ status: "waiting" }) })),
    }
    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    setWorkflowRuntimeRegistry({ remind: async () => ({ default: defineWorkflow({ run: async () => "sent" }) }) })
    enterWorkflowRuntimeEvent({ req: { runtime: { cloudflare: { env: { [getCloudflareWorkflowBindingName("remind")]: binding } } } } })
    return binding
  }

  it("sends the start time next to the payload", async () => {
    const binding = cloudflareBinding()
    const startAt = new Date(Date.now() + 3_600_000)

    const run = await unwrap(useWorkflow("remind").start({ to: "ada" }, { delay: startAt, id: "remind-ada" }))

    expect(run).toMatchObject({ id: "remind-ada", payload: { to: "ada" }, status: "queued" })
    expect(binding.createBatch).toHaveBeenCalledWith([{ id: "remind-ada", params: { "~vitehubStartAt": startAt.getTime(), payload: { to: "ada" } } }])
  })

  it("sends the payload alone without a delay", async () => {
    const binding = cloudflareBinding()

    await unwrap(useWorkflow("remind").start({ to: "ada" }, { id: "remind-now" }))

    expect(binding.createBatch).toHaveBeenCalledWith([{ id: "remind-now", params: { to: "ada" } }])
  })

  function fakeStep() {
    const calls: unknown[][] = []
    const step: CloudflareWorkflowStep = {
      do: async (_name, _options, run) => await run(),
      sleep: async () => {},
      sleepUntil: async (...args) => {
        calls.push(["sleepUntil", ...args])
      },
    }
    return { calls, step }
  }

  it("sleeps until the start time before run() and gives run() the plain payload", async () => {
    const { calls, step } = fakeStep()
    const seen: unknown[] = []
    const startAt = Date.now() + 3_600_000

    const result = await runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      env: {},
      event: { instanceId: "remind-ada", payload: { "~vitehubStartAt": startAt, payload: { to: "ada" } } },
      name: "remind",
      registry: {
        remind: async () => ({ default: defineWorkflow<{ to: string }>({
          run: (event) => {
            calls.push(["run"])
            seen.push(event.payload)
            return "sent"
          },
        }) }),
      },
      step,
    })

    expect(result).toBe("sent")
    expect(calls).toEqual([["sleepUntil", "vitehub-delay", new Date(startAt)], ["run"]])
    expect(seen).toEqual([{ to: "ada" }])
  })

  it("does not sleep for a run without a delay", async () => {
    const { calls, step } = fakeStep()
    const seen: unknown[] = []

    await runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      env: {},
      event: { instanceId: "remind-now", payload: { to: "ada" } },
      name: "remind",
      registry: { remind: async () => ({ default: remindWorkflow(seen) }) },
      step,
    })

    expect(calls).toEqual([])
    expect(seen).toEqual([{ to: "ada" }])
  })
})

describe("Workflow DevKit entry", () => {
  const sleepSymbol = Symbol.for(vercelWorkflowSleepSymbol)

  afterEach(() => {
    Reflect.deleteProperty(globalThis, sleepSymbol)
  })

  it.skip("uses the function that Workflow DevKit sleep() calls (TODO(U5))", async () => {
    const sleep = vi.fn(async () => {})
    Reflect.set(globalThis, sleepSymbol, sleep)
    const at = new Date(Date.now() + 60_000)

    await workflowSleep(at)

    expect(sleep).toHaveBeenCalledWith(at)
  })
})
