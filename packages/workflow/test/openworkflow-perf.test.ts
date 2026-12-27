import { randomUUID } from "node:crypto"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import * as v from "valibot"

import { createOperationRegistry } from "@vite-hub/internal/operations"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { getCloudflareWorkflowBindingName } from "../src/integrations/cloudflare.ts"
import { workflowOperations } from "../src/operations.ts"
import { vercelNativeRegistryKey } from "../src/runtime/delay.ts"
import { getOpenWorkflowRuntime, resetOpenWorkflowRuntime, setOpenWorkflowImporter } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowQueries } from "../src/runtime/openworkflow-queries.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { enterWorkflowRuntimeEvent, resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { setVercelWorkflowRuntimeLoader } from "../src/runtime/vercel.ts"
import { unwrap } from "./unwrap.ts"

import type { VercelRun, VercelWorkflowRuntime } from "../src/runtime/vercel.ts"

const registry = createOperationRegistry([{ operations: workflowOperations }])
const owConfig = { driver: "openworkflow", sqlite: { path: ":memory:" } } as const

beforeEach(() => {
  resetWorkflowRuntime()
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  setVercelWorkflowRuntimeLoader()
  await resetOpenWorkflowRuntime()
  resetWorkflowRuntime()
})

describe("OpenWorkflow replay, lookup, and batch optimizations", () => {
  it("replays a workflow with failed-step retry backoff via 1 projected query without calling listStepAttempts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const start = Date.now()
    let flakyCalls = 0
    setWorkflowRuntimeConfig(owConfig)
    setWorkflowRuntimeRegistry({
      retryFlow: async () => ({
        default: defineWorkflow({
          async run(event, step) {
            const first = await step.do("step-1", () => `ok:${event.id}`)
            const second = await step.do("flaky", { retries: { delay: "10 seconds", limit: 2 } }, ({ attempt }) => {
              flakyCalls++
              if (attempt === 1) throw new Error("transient")
              return `recovered:${attempt}`
            })
            const third = await step.do("step-3", () => `${first}|${second}`)
            return third
          },
        }),
      }),
    })

    const started = await unwrap(useWorkflow("retryFlow").start({}, { id: "retry-1" }))
    const runtime = await getOpenWorkflowRuntime(owConfig)
    const listSteps = vi.spyOn(runtime.backend, "listStepAttempts")
    const loadMetadata = vi.spyOn(runtime, "loadReplayMetadata")

    const tick = async () => {
      const worker = await createOpenWorkflowWorker()
      try {
        await worker.tick()
      }
      finally {
        await worker.stop()
      }
    }

    await tick()
    expect(flakyCalls).toBe(1)
    expect(loadMetadata).toHaveBeenCalledTimes(1)
    expect(listSteps.mock.calls.filter(([params]) => params.limit === 100)).toEqual([])

    vi.setSystemTime(start + 15_000)
    await tick()
    expect(flakyCalls).toBe(2)
    expect(loadMetadata).toHaveBeenCalledTimes(2)
    expect(await loadMetadata.mock.results[1]!.value).toMatchObject({
      attempts: [expect.objectContaining({ status: "failed", stepName: "flaky" })],
      idempotencyKey: "retry-1",
    })
    expect(listSteps.mock.calls.filter(([params]) => params.limit === 100)).toEqual([])

    const completed = await unwrap(useWorkflow("retryFlow").get(started.id))
    expect(completed.status).toBe("completed")
    expect(completed.result).toBe("ok:retry-1|recovered:2")
  })

  it("skips listStepAttempts in cancel, restart, and workflow.get operation", async () => {
    setWorkflowRuntimeConfig(owConfig)
    setWorkflowRuntimeRegistry({
      work: async () => ({ default: defineWorkflow({ run: async (_event, step) => await step.do("s1", () => 1) }) }),
    })

    const started = await unwrap(useWorkflow("work").start({ n: 1 }, { id: "op-1" }))
    const runtime = await getOpenWorkflowRuntime(owConfig)
    const listSteps = vi.spyOn(runtime.backend, "listStepAttempts")

    const inspected = await registry.call("workflow.get", { runId: started.id }, { app: { access: { mode: "local", sections: "all" }, user: null }, caller: "cli" })
    expect(inspected).toMatchObject({ ok: true, output: { run: { id: "op-1", status: "queued" } } })
    expect(listSteps).not.toHaveBeenCalled()

    const cancelled = await unwrap(useWorkflow("work").cancel("op-1"))
    expect(cancelled.status).toBe("cancelled")
    expect(listSteps).not.toHaveBeenCalled()

    const restarted = await unwrap(useWorkflow("work").restart("op-1"))
    expect(restarted.status).toBe("queued")
    expect(listSteps).not.toHaveBeenCalled()
  })

  it("skips getWorkflowRun in runOpenWorkflow when findRunId returns undefined and creates the partial idempotency index", async () => {
    setWorkflowRuntimeConfig(owConfig)
    setWorkflowRuntimeRegistry({
      work: async () => ({ default: defineWorkflow({ run: async () => "ok" }) }),
    })

    const runtime = await getOpenWorkflowRuntime(owConfig)
    const getRun = vi.spyOn(runtime.backend, "getWorkflowRun")
    await unwrap(useWorkflow("work").start({}, { id: "brand-new-1" }))
    expect(getRun).not.toHaveBeenCalled()

    const found = await runtime.findRuns("brand-new-1")
    expect(found).toHaveLength(1)
    const db = Reflect.get(runtime.backend, "db") as { prepare(sql: string): { all(...args: unknown[]): Array<{ name: string }> } }
    const indexes = db.prepare(`SELECT "name" FROM sqlite_master WHERE type = 'index' AND tbl_name = 'workflow_runs'`).all()
    expect(indexes.some(row => row.name === "vitehub_workflow_runs_ns_idempotency_key_idx")).toBe(true)
  })

  it("deduplicates duplicate custom IDs inside OpenWorkflow startBatch", async () => {
    setWorkflowRuntimeConfig(owConfig)
    setWorkflowRuntimeRegistry({
      batch: async () => ({ default: defineWorkflow<{ n: number }>({ run: event => event.payload.n }) }),
    })

    const existing = await unwrap(useWorkflow("batch").start({ n: 0 }, { id: "existing-id" }))
    const batch = await unwrap(useWorkflow("batch").startBatch([
      { id: "dup-id", payload: { n: 1 } },
      { id: "unique-id", payload: { n: 2 } },
      { id: "dup-id", payload: { n: 3 } },
      { id: "existing-id", payload: { n: 4 } },
      { payload: { n: 5 } },
    ]))

    expect(batch.errors).toEqual([])
    expect(batch.created).toHaveLength(5)
    expect(batch.created[0]!.id).toBe("dup-id")
    expect(batch.created[2]!.id).toBe("dup-id")
    expect(batch.created[0]!.createdAt?.getTime()).toBe(batch.created[2]!.createdAt?.getTime())
    expect(batch.created[3]!.id).toBe(existing.id)
    expect(batch.created[3]!.createdAt?.getTime()).toBe(existing.createdAt?.getTime())

    const runtime = await getOpenWorkflowRuntime(owConfig)
    const stored = (await runtime.backend.listWorkflowRuns({ workflowName: "batch" })).data
    expect(stored).toHaveLength(4)
    expect(stored.find(run => run.idempotencyKey === "dup-id")?.input).toEqual({ n: 1 })
    expect(stored.find(run => run.idempotencyKey === "existing-id")?.input).toEqual({ n: 0 })
  })

  it("batches Postgres startBatch in one transaction with duplicate custom IDs and reports invalid payloads", async () => {
    interface MockPgRow {
      createdAt: Date
      error: unknown
      finishedAt: Date | null
      id: string
      idempotencyKey: string | null
      input: unknown
      namespaceId: string
      output: unknown
      startedAt: Date | null
      status: string
      version: string | null
      workerId: string | null
      workflowName: string
    }
    const stored: MockPgRow[] = [{
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      error: null,
      finishedAt: null,
      id: "pre-existing-uuid",
      idempotencyKey: "existing-id",
      input: { n: 0 },
      namespaceId: "ns",
      output: null,
      startedAt: null,
      status: "pending",
      version: null,
      workerId: null,
      workflowName: "pgBatch",
    }]
    const sqlLog: string[] = []
    let beginCount = 0
    let lockScopes: string[] = []

    const makePgTag = () => {
      const tag = ((first: unknown, ...values: unknown[]) => {
        if (typeof first === "string") return first
        const sqlText = (first as readonly string[]).join(" ")
        sqlLog.push(sqlText)
        if (sqlText.includes("pg_advisory_xact_lock")) {
          lockScopes = JSON.parse(String(values[0])) as string[]
          return Promise.resolve([])
        }
        if (sqlText.includes("UNION ALL")) {
          const keys = new Set(JSON.parse(String(values[0])) as string[])
          return Promise.resolve(stored.filter(row => (row.idempotencyKey !== null && keys.has(row.idempotencyKey)) || keys.has(row.id)))
        }
        if (sqlText.includes("INSERT INTO") && sqlText.includes("jsonb_to_recordset")) {
          const rows = JSON.parse(String(values[4])) as Array<{ available_at: string | null, id: string, idempotency_key: string | null, input: unknown }>
          const inserted = rows.map<MockPgRow>(entry => ({
            createdAt: new Date("2026-01-02T00:00:00.000Z"),
            error: null,
            finishedAt: null,
            id: entry.id,
            idempotencyKey: entry.idempotency_key,
            input: entry.input,
            namespaceId: "ns",
            output: null,
            startedAt: null,
            status: "pending",
            version: null,
            workerId: null,
            workflowName: "pgBatch",
          }))
          stored.push(...inserted)
          return Promise.resolve(inserted)
        }
        throw new Error(`Unexpected SQL: ${sqlText}`)
      }) as ((first: unknown, ...values: unknown[]) => unknown) & { begin: <T>(run: (tx: unknown) => Promise<T>) => Promise<T> }
      tag.begin = async (run) => {
        beginCount++
        return await run(makePgTag())
      }
      return tag
    }

    const pg = makePgTag()
    const fakeBackend = {
      pg,
      stop: async () => {},
    }
    const queries = createOpenWorkflowQueries(fakeBackend, { backend: "postgres", namespaceId: "ns", schema: "openworkflow" }, () => {
      throw new Error("missing connection")
    })
    const autoOnly = await queries.insertPostgresBatch("pgBatch", [
      { customId: false, id: "a1", rawPayload: { n: 10 } },
      { customId: false, id: "a2", rawPayload: { n: 11 } },
    ])
    expect(beginCount).toBe(0)
    expect(sqlLog).toHaveLength(1)
    expect(autoOnly?.created).toBe(true)
    expect(autoOnly?.rows).toHaveLength(2)

    sqlLog.length = 0
    const owMod = await import("openworkflow")
    setOpenWorkflowImporter(async (specifier) => {
      if (specifier === "openworkflow") return owMod as never
      if (specifier === "openworkflow/postgres") {
        return { BackendPostgres: { connect: async () => fakeBackend } } as never
      }
      return await import(specifier)
    })
    setWorkflowRuntimeConfig({ driver: "openworkflow", postgres: { namespaceId: "ns", schema: "openworkflow", url: "postgres://local/test" } })
    setWorkflowRuntimeRegistry({
      pgBatch: async () => ({
        default: defineWorkflow({
          schema: v.object({ n: v.number() }),
          run: event => event.payload.n,
        }),
      }),
    })

    const batch = await unwrap(useWorkflow("pgBatch").startBatch([
      { id: "dup-id", payload: { n: 1 } },
      { id: "bad-payload", payload: { n: "not-a-number" as unknown as number } },
      { id: "dup-id", payload: { n: 2 } },
      { id: "existing-id", payload: { n: 3 } },
      { payload: { n: 4 } },
    ]))

    expect(beginCount).toBe(1)
    expect(sqlLog).toHaveLength(3)
    expect(lockScopes).toEqual([
      JSON.stringify({ namespaceId: "ns", workflowName: "pgBatch", idempotencyKey: "dup-id" }),
      JSON.stringify({ namespaceId: "ns", workflowName: "pgBatch", idempotencyKey: "existing-id" }),
    ])
    expect(batch.errors).toEqual([expect.objectContaining({ index: 1 })])
    expect(batch.created).toHaveLength(4)
    expect(batch.created[0]!.id).toBe("dup-id")
    expect(batch.created[1]!.id).toBe("dup-id")
    expect(batch.created[0]!.createdAt?.getTime()).toBe(batch.created[1]!.createdAt?.getTime())
    expect(batch.created[2]!.id).toBe("existing-id")
    expect(batch.created[2]!.createdAt?.toISOString()).toBe("2026-01-01T00:00:00.000Z")
    expect(stored.filter(row => row.idempotencyKey === "dup-id")).toHaveLength(1)
    expect(stored.find(row => row.idempotencyKey === "dup-id")?.input).toEqual({ n: 1 })
  })
})

describe("Vercel startBatch and listEvents bounded concurrency", () => {
  it("runs distinct startBatch requests with bounded concurrency and serializes duplicate custom IDs", async () => {
    const workflowId = "workflow//./batch//BatchNative"
    const hooks = new Map<string, string>()
    const runs = new Map<string, { payload: unknown, status: string }>()
    let active = 0
    let peak = 0
    const dupOrder: number[] = []
    const toRun = (id: string): VercelRun => ({
      cancel: async () => {},
      completedAt: Promise.resolve(undefined),
      createdAt: Promise.resolve(new Date("2026-01-01T00:00:00Z")),
      exists: Promise.resolve(runs.has(id)),
      returnValue: Promise.resolve(undefined),
      runId: id,
      startedAt: Promise.resolve(undefined),
      status: Promise.resolve(runs.get(id)?.status ?? "pending"),
      workflowName: Promise.resolve(workflowId),
    })

    const runtime: VercelWorkflowRuntime = {
      getHookByToken: async () => { throw Object.assign(new Error("not found"), { name: "HookNotFoundError" }) },
      getRun: toRun,
      listEvents: async () => [],
      listRuns: async () => ({ data: [], hasMore: false }),
      listSteps: async () => [],
      resumeHook: async () => ({}),
      start: async (_workflow, args, options) => {
        active++
        peak = Math.max(peak, active)
        const input = args[0] as { id?: string, payload: { n: number } }
        if (input.id === "dup") dupOrder.push(input.payload.n)
        await new Promise(resolve => setTimeout(resolve, 10))
        active--
        const token = options?.experimental_hook?.token
        if (token && hooks.has(token)) {
          throw Object.assign(new Error("conflict"), { conflictingRunId: hooks.get(token), name: "HookConflictError" })
        }
        const runId = `wrun_${randomUUID().slice(0, 8)}`
        runs.set(runId, { payload: input.payload, status: "running" })
        if (token) hooks.set(token, runId)
        return toRun(runId)
      },
    }

    setVercelWorkflowRuntimeLoader(async () => runtime)
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry(Object.assign(
      { batch: async () => ({ default: defineWorkflow({ run: async () => "ok" }) }) },
      { [Symbol.for(vercelNativeRegistryKey)]: Object.freeze({ batch: workflowId }) },
    ))

    const items = [
      { id: "dup", payload: { n: 1 } },
      ...Array.from({ length: 20 }, (_, i) => ({ payload: { n: i + 10 } })),
      { id: "dup", payload: { n: 2 } },
    ]
    const result = await unwrap(useWorkflow("batch").startBatch(items))
    expect(result.errors).toEqual([])
    expect(result.created).toHaveLength(22)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(10)
    expect(dupOrder).toEqual([1, 2])
    expect(result.created[0]!.status).toBe("queued")
    expect(result.created[21]!.status).toBe("running")
    expect(runs.size).toBe(21)
  })

  it("bounds listEvents concurrency when listing running Vercel runs", async () => {
    const workflowId = "workflow//./listed//ListedNative"
    let active = 0
    let peak = 0
    const runtime: VercelWorkflowRuntime = {
      getHookByToken: async () => { throw Object.assign(new Error("not found"), { name: "HookNotFoundError" }) },
      getRun: id => ({
        cancel: async () => {},
        completedAt: Promise.resolve(undefined),
        createdAt: Promise.resolve(new Date("2026-01-01T00:00:00Z")),
        exists: Promise.resolve(false),
        returnValue: Promise.resolve(undefined),
        runId: id,
        startedAt: Promise.resolve(undefined),
        status: Promise.resolve("running"),
        workflowName: Promise.resolve(workflowId),
      }),
      listEvents: async () => {
        active++
        peak = Math.max(peak, active)
        await new Promise(resolve => setTimeout(resolve, 10))
        active--
        return []
      },
      listRuns: async () => ({
        data: Array.from({ length: 25 }, (_, index) => ({
          createdAt: new Date("2026-01-01T00:00:00Z"),
          runId: `wrun_${index}`,
          status: "running",
        })),
        hasMore: false,
      }),
      listSteps: async () => [],
      resumeHook: async () => ({}),
      start: async () => { throw new Error("unused") },
    }
    setVercelWorkflowRuntimeLoader(async () => runtime)
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry(Object.assign(
      { listed: async () => ({ default: defineWorkflow({ run: async () => "ok" }) }) },
      { [Symbol.for(vercelNativeRegistryKey)]: Object.freeze({ listed: workflowId }) },
    ))

    const page = await unwrap(useWorkflow("listed").list({ limit: 25 }))
    expect(page.items).toHaveLength(25)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(10)
  })
})

describe("Cloudflare startBatch parallel and reused binding.get", () => {
  it("fetches existing instances in parallel once and reuses them for status reads", async () => {
    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    setWorkflowRuntimeRegistry({ checkout: async () => ({ default: defineWorkflow({ run: async () => "ok" }) }) })
    const existingIds = new Set(["existing-1", "existing-2", "existing-3", "existing-4"])
    let activeGets = 0
    let peakGets = 0
    const getCounts = new Map<string, number>()
    const statusCounts = new Map<string, number>()
    const binding = {
      createBatch: vi.fn(async (batch: Array<{ id: string }>) =>
        batch.filter(({ id }) => !existingIds.has(id)).map(({ id }) => ({ id }))),
      get: vi.fn(async (id: string) => {
        activeGets++
        peakGets = Math.max(peakGets, activeGets)
        getCounts.set(id, (getCounts.get(id) ?? 0) + 1)
        await new Promise(resolve => setTimeout(resolve, 10))
        activeGets--
        return {
          id,
          status: async () => {
            statusCounts.set(id, (statusCounts.get(id) ?? 0) + 1)
            return { status: "running" }
          },
        }
      }),
    }
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: { [getCloudflareWorkflowBindingName("checkout")]: binding } } } },
    })

    const batch = await unwrap(useWorkflow("checkout").startBatch([
      { id: "existing-1", payload: {} },
      { id: "new-1", payload: {} },
      { id: "existing-2", payload: {} },
      { id: "existing-1", payload: {} },
      { id: "existing-3", payload: {} },
      { id: "existing-4", payload: {} },
    ]))

    expect(batch.created.map(run => [run.id, run.status])).toEqual([
      ["existing-1", "running"],
      ["new-1", "queued"],
      ["existing-2", "running"],
      ["existing-1", "running"],
      ["existing-3", "running"],
      ["existing-4", "running"],
    ])
    expect(peakGets).toBeGreaterThan(1)
    for (const id of existingIds) {
      expect(getCounts.get(id)).toBe(1)
      expect(statusCounts.get(id)).toBe(1)
    }
  })
})
