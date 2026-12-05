import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { runInNewContext } from "node:vm"

import { getActiveCloudflareEnv, runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { ViteHubError } from "@vite-hub/runtime"
import { isSerializedResponse, serializeResponse } from "@vite-hub/runtime/internal/response"

import type { Result } from "@vite-hub/runtime"
import { checkDurability } from "@vite-hub/runtime/durability"
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest"

import type { WorkflowDefinition } from "../src/types.ts"
import { normalizeWorkflowOptions } from "../src/config.ts"
import { workflowDurability } from "../src/durability.ts"
import { getCloudflareWorkflowBindingName } from "../src/integrations/cloudflare.ts"
import { describeOpenWorkflowStorage, getOpenWorkflowRuntime, resetOpenWorkflowRuntime, setOpenWorkflowDatabaseUrl, setOpenWorkflowImporter } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker, startOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { runCloudflareWorkflow } from "../src/runtime/cloudflare-runner.ts"
import type { CloudflareStepConfig, CloudflareWorkflowStep } from "../src/runtime/cloudflare-runner.ts"
import { createWorkflowCloudflareWorker } from "../src/runtime/cloudflare-vite.ts"
import { createWorkflow, getWorkflowRun, useWorkflow } from "../src/runtime/client.ts"

import { enterWorkflowRuntimeEvent, getInlineWorkflowDefinitions, getWorkflowRuntimeEvent, getWorkflowRuntimeRegistry, resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { setVercelWorkflowRuntimeLoader } from "../src/runtime/vercel.ts"
import { vercelNativeRegistryKey } from "../src/runtime/delay.ts"

import type { VercelRun, VercelStep, VercelWorkflowRuntime } from "../src/runtime/vercel.ts"
import { unwrap } from "./unwrap.ts"

const openWorkflowMock = vi.hoisted(() => {
  const runs = new Map<string, any>()
  const definitions = new Map<string, any>()
  const findByKey = (name: unknown, key: unknown) => [...runs.values()].find(run => run.workflowName === name && run.idempotencyKey === key)
  const connect = vi.fn(async (_url: string, _options?: unknown): Promise<{
    getWorkflowRun: ReturnType<typeof vi.fn>
    pg?: (first: unknown, ...values: unknown[]) => unknown
    listStepAttempts?: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
  }> => ({
    getWorkflowRun: vi.fn(async ({ workflowRunId }: { workflowRunId: string }) => runs.get(workflowRunId) || null),
    pg: (first: unknown, ...values: unknown[]) => typeof first === "string" ? first : Promise.resolve([findByKey(values[3], values[4])].filter(Boolean)),
    listStepAttempts: vi.fn(async () => ({ data: [], pagination: { next: null, prev: null } })),
    stop: vi.fn(),
  }))
  const sqliteConnect = vi.fn((_path: string, _options?: unknown) => ({
    db: { prepare: () => ({ get: (_namespaceId: unknown, name: unknown, key: unknown) => findByKey(name, key) }) },
    getWorkflowRun: vi.fn(async ({ workflowRunId }: { workflowRunId: string }) => runs.get(workflowRunId) || null),
    listStepAttempts: vi.fn(async () => ({ data: [], pagination: { next: null, prev: null } })),
    stop: vi.fn(),
  }))
  const newWorker = vi.fn((options?: unknown) => ({
    options,
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  }))
  const runOptions: unknown[] = []
  const sleepCalls: unknown[][] = []
  const cancelWorkflowRun = vi.fn(async (workflowRunId: string) => {
    const run = runs.get(workflowRunId)
    if (!run) throw new Error(`Workflow run ${workflowRunId} does not exist`)
    if (["completed", "failed"].includes(run.status)) throw new Error(`Cannot cancel workflow run ${workflowRunId} with status ${run.status}`)
    run.status = "canceled"
  })

  class OpenWorkflow {
    constructor(public readonly options: unknown) {}

    cancelWorkflowRun = cancelWorkflowRun

    defineWorkflow(spec: { name: string }, fn: (context: any) => unknown) {
      definitions.set(spec.name, fn)
      return {
        run: vi.fn(async (input: unknown, options?: { idempotencyKey?: string }) => {
          runOptions.push(options)
          const id = `ow-${runs.size + 1}`
          const run: any = {
            attempts: 0,
            availableAt: null,
            config: null,
            context: null,
            createdAt: new Date(),
            deadlineAt: null,
            error: null as unknown,
            finishedAt: null,
            id,
            idempotencyKey: options?.idempotencyKey || null,
            input,
            namespaceId: "production",
            output: null as unknown,
            parentStepAttemptId: null,
            parentStepAttemptNamespaceId: null,
            startedAt: null,
            status: "pending",
            updatedAt: new Date(),
            version: null,
            workerId: null,
            workflowName: spec.name,
          }
          runs.set(id, run)
          setTimeout(async () => {
            try {
              run.status = "completed"
              run.output = await fn({
                input,
                run: { createdAt: run.createdAt, id, startedAt: run.startedAt, workflowName: spec.name },
                step: {
                  run: async (_config: unknown, stepRun: () => unknown) => await stepRun(),
                  sleep: async (...args: unknown[]) => { sleepCalls.push(args) },
                },
                version: null,
              })
            }
            catch (error) {
              run.error = error
              run.status = "failed"
            }
          }, 0)
          return {
            result: async () => run.output,
            workflowRun: run,
          }
        }),
        workflow: { fn, spec },
      }
    }

    newWorker(options?: unknown) {
      return newWorker(options)
    }
  }

  const lockQueries: string[] = []
  const lockResults: boolean[] = []
  const transaction = Object.assign(
    async (strings: TemplateStringsArray) => {
      lockQueries.push(strings.join("?"))
      return [{ locked: lockResults.shift() ?? true }]
    },
    {
      unsafe: async (query: string) => {
        lockQueries.push(query)
        return []
      },
    },
  )
  const probe = { hangs: false }
  const postgres = vi.fn((_url: string, _options?: unknown) => Object.assign(
    (strings: TemplateStringsArray) => {
      lockQueries.push(strings.join("?"))
      return probe.hangs ? new Promise(() => {}) : Promise.resolve([{ "?column?": 1 }])
    },
    {
      begin: vi.fn(async (run: (sql: typeof transaction) => Promise<unknown>) => {
        lockQueries.push("begin")
        try {
          const result = await run(transaction)
          lockQueries.push("commit")
          return result
        }
        catch (error) {
          lockQueries.push("rollback")
          throw error
        }
      }),
      end: vi.fn(async () => {}),
    },
  ))

  return {
    cancelWorkflowRun,
    connect,
    definitions,
    lockQueries,
    lockResults,
    postgres,
    probe,
    newWorker,
    OpenWorkflow,
    runOptions,
    runs,
    sleepCalls,
    sqliteConnect,
  }
})

it("types handler-owned results, and unknown results of handles without a handler", () => {
  const inline = createWorkflow<{ message: string }, { reply: string }>("typed-inline", async ({ payload }) => ({ reply: payload.message }))
  const discovered = createWorkflow<{ message: string }>("typed-discovered")

  expectTypeOf<NonNullable<Awaited<ReturnType<typeof inline.start>>[1]>["result"]>().toEqualTypeOf<{ reply: string } | undefined>()
  expectTypeOf<NonNullable<Awaited<ReturnType<typeof inline.getRun>>[1]>["result"]>().toEqualTypeOf<{ reply: string } | undefined>()
  expectTypeOf<NonNullable<Awaited<ReturnType<typeof discovered.start>>[1]>["result"]>().toEqualTypeOf<unknown>()
  expectTypeOf<NonNullable<Awaited<ReturnType<typeof discovered.getRun>>[1]>["result"]>().toEqualTypeOf<unknown>()
  expectTypeOf<NonNullable<Awaited<ReturnType<ReturnType<typeof useWorkflow>["start"]>>[1]>["result"]>().toEqualTypeOf<unknown>()
  expectTypeOf<NonNullable<Awaited<ReturnType<typeof getWorkflowRun>>[1]>["result"]>().toEqualTypeOf<unknown>()
  expectTypeOf<NonNullable<Awaited<ReturnType<ReturnType<typeof useWorkflow>["cancel"]>>[1]>["result"]>().toEqualTypeOf<unknown>()
})

function cloudflareStep(stepDo: (name: string, options: unknown, run: () => Promise<unknown>) => Promise<unknown>): CloudflareWorkflowStep {
  return {
    do: async <TResult>(name: string, options: CloudflareStepConfig, run: () => Promise<TResult>) => await stepDo(name, options, run) as TResult,
    sleep: async () => {},
  }
}

type OpenWorkflowMockBackend = Awaited<ReturnType<typeof openWorkflowMock.connect>>

function durableOpenWorkflow(name: string, run: WorkflowDefinition["run"]) {
  setWorkflowRuntimeRegistry({ ...getWorkflowRuntimeRegistry(), [name]: async () => ({ default: { run } }) })
  return createWorkflow(name)
}

vi.mock("openworkflow", () => ({
  OpenWorkflow: openWorkflowMock.OpenWorkflow,
}))

vi.mock("openworkflow/postgres", () => ({
  BackendPostgres: {
    connect: openWorkflowMock.connect,
  },
}))

vi.mock("postgres", () => ({ default: openWorkflowMock.postgres }))

vi.mock("openworkflow/sqlite", () => ({
  BackendSqlite: {
    connect: openWorkflowMock.sqliteConnect,
  },
}))

function setOpenWorkflowMockImporter(): void {
  setOpenWorkflowImporter(async (specifier) => {
    if (specifier === "openworkflow") {
      return { OpenWorkflow: openWorkflowMock.OpenWorkflow } as never
    }
    if (specifier === "openworkflow/postgres") {
      return { BackendPostgres: { connect: openWorkflowMock.connect } } as never
    }
    if (specifier === "openworkflow/sqlite") {
      return { BackendSqlite: { connect: openWorkflowMock.sqliteConnect } } as never
    }
    if (specifier === "postgres") {
      return { default: openWorkflowMock.postgres } as never
    }
    return await import(specifier) as never
  })
}

function interceptProcessSignals(): {
  listeners: Map<string, () => void>
  off: ReturnType<typeof vi.spyOn>
  on: ReturnType<typeof vi.spyOn>
} {
  const listeners = new Map<string, () => void>()
  const on = vi.spyOn(process, "on").mockImplementation(((event: string, listener: () => void) => {
    listeners.set(event, listener)
    return process
  }) as typeof process.on)
  const off = vi.spyOn(process, "off").mockImplementation(((event: string, listener: () => void) => {
    if (listeners.get(event) === listener) listeners.delete(event)
    return process
  }) as typeof process.off)
  return { listeners, off, on }
}

beforeEach(async () => {
  resetWorkflowRuntime()
  await resetOpenWorkflowRuntime()
  setOpenWorkflowMockImporter()
  openWorkflowMock.cancelWorkflowRun.mockClear()
  openWorkflowMock.connect.mockClear()
  openWorkflowMock.sqliteConnect.mockClear()
  openWorkflowMock.definitions.clear()
  openWorkflowMock.lockQueries.length = 0
  openWorkflowMock.lockResults.length = 0
  openWorkflowMock.probe.hangs = false
  openWorkflowMock.postgres.mockClear()
  openWorkflowMock.newWorker.mockClear()
  openWorkflowMock.runOptions.length = 0
  openWorkflowMock.runs.clear()
  openWorkflowMock.sleepCalls.length = 0
  delete process.env.KV_REST_API_URL
  delete process.env.KV_REST_API_TOKEN
  delete process.env.OPENWORKFLOW_NAMESPACE_ID
  delete process.env.OPENWORKFLOW_POSTGRES_URL
  delete process.env.OPENWORKFLOW_SCHEMA
  delete process.env.OPENWORKFLOW_SQLITE_PATH
  delete process.env.VITEHUB_WORKFLOW_DATABASE_URL
})

afterEach(() => {
  setVercelWorkflowRuntimeLoader()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function vercelRegistry<TRegistry extends object>(registry: TRegistry, workflowIds: Record<string, string>): TRegistry {
  return Object.assign(registry, { [Symbol.for(vercelNativeRegistryKey)]: workflowIds })
}

describe("workflow runtime", () => {
  it.each([
    ["start", (name: string) => unwrap(useWorkflow(name).start({}))],
    ["getWorkflowRun", (name: string) => unwrap(getWorkflowRun(name, "run-1"))],
    ["cancel", (name: string) => unwrap(useWorkflow(name).cancel("run-1"))],
  ])("rejects disabled %s() before loading known or missing definitions", async (_operation, call) => {
    const load = vi.fn(async () => ({ default: { run: async () => "done" } }))
    setWorkflowRuntimeRegistry({ known: load })
    setWorkflowRuntimeConfig(false)

    for (const name of ["known", "missing"]) {
      const error = await call(name).catch(error => error)
      expect(error).toBeInstanceOf(ViteHubError)
      expect(error.toJSON()).toEqual({
        code: "WORKFLOW_DISABLED",
        message: "Workflow is disabled.",
        name: "ViteHubError",
      })
    }
    expect(load).not.toHaveBeenCalled()
  })

  it.each([
    ["start", () => unwrap(useWorkflow("missing").start({}))],
    ["cancel", () => unwrap(useWorkflow("missing").cancel("run-1"))],
  ])("rejects missing definitions before %s() provider dispatch", async (_operation, call) => {
    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    setWorkflowRuntimeRegistry({})

    await expect(call()).rejects.toMatchObject({
      code: "WORKFLOW_DEFINITION_NOT_FOUND",
      details: { name: "missing" },
      message: "Workflow definition was not found.",
    })
  })

  it("defaults unset configuration to Vercel and permits inspection of missing definitions", async () => {
    setWorkflowRuntimeConfig(undefined)
    const workflow = createWorkflow("default-provider", async () => "done")

    await expect(unwrap(workflow.start())).resolves.toMatchObject({ provider: "vercel", status: "running" })
    await expect(unwrap(getWorkflowRun("missing", "run-1"))).resolves.toEqual({
      id: "run-1",
      name: "missing",
      provider: "vercel",
      status: "unknown",
    })
  })

  async function expectProviderFailure(
    request: Promise<Result<unknown>>,
    cause: unknown,
    expected: { acknowledgement?: "rejected" | "unknown", operation: string, provider: string, reason?: string, status?: number },
  ) {
    const details = { reason: expect.any(String), ...expected }
    const [error, data] = await request
    expect(data).toBeUndefined()
    expect(error).toMatchObject({
      cause,
      code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
      data: details,
      why: expect.stringContaining(`The ${expected.provider} Workflow provider failed during ${expected.operation}.`),
    })
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
      docs: expect.any(String),
      fix: expect.any(String),
      name: "WORKFLOW_PROVIDER_OPERATION_FAILED",
      why: expect.stringContaining(`The ${expected.provider} Workflow provider failed during ${expected.operation}.`),
    })
    expect(JSON.stringify(error)).not.toMatch(/provider-secret:(?!\[redacted\])/)
  }

  async function expectInvalidProviderResult(
    request: Promise<Result<unknown>>,
    operation: string,
    field: string,
  ) {
    const [error] = await request
    expect(error).toMatchObject({
      cause: expect.objectContaining({
        code: "WORKFLOW_R0026",
        message: `Vercel Workflow provider returned an invalid ${field}.`,
      }),
      code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
      data: { operation, provider: "vercel" },
    })
  }

  it("defines inline workflows and returns a typed runtime handle", async () => {
    setWorkflowRuntimeConfig({ driver: "vercel" })

    const workflow = createWorkflow<{ message: string }, { reply: string }>("inline-reply", async ({ payload }) => ({
      reply: payload.message.toUpperCase(),
    }))

    expect(workflow.name).toBe("inline-reply")
    const run = await unwrap(workflow.start({ message: "hello" }, { id: "inline-1" }))
    expect(run).toMatchObject({ provider: "vercel", status: "running" })

    await vi.waitFor(async () => {
      const completed = await unwrap(workflow.getRun("inline-1"))
      expect(completed).toMatchObject({
        status: "completed",
      })
      expect(completed?.result).toEqual({ reply: "HELLO" })
    })
  })

  it("deduplicates inline runs with the same explicit id", async () => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    let calls = 0
    let release!: () => void
    const pending = new Promise<void>(resolve => {
      release = resolve
    })
    const workflow = createWorkflow("inline-idempotent", async () => {
      calls++
      await pending
      return { calls }
    })

    const [first, second] = await Promise.all([
      unwrap(workflow.start({}, { id: "fixed-id" })),
      unwrap(workflow.start({}, { id: "fixed-id" })),
    ])

    expect(first).toMatchObject({ id: "fixed-id", provider: "vercel", status: "running" })
    expect(second).toMatchObject({ id: "fixed-id", provider: "vercel", status: "running" })
    release()
    await vi.waitFor(() => expect(calls).toBe(1))
    await vi.waitFor(async () => expect(await unwrap(workflow.getRun("fixed-id"))).toMatchObject({ status: "completed" }))

    const third = await unwrap(workflow.start({}, { id: "fixed-id" }))
    expect(third).toMatchObject({ id: "fixed-id", provider: "vercel", status: "completed" })
    expect(calls).toBe(1)
  })

  it("preserves the failure of repeated inline runs", async () => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    const failure = new Error("inline failure")
    const workflow = createWorkflow("inline-failure-idempotent", async () => {
      throw failure
    })

    const first = await unwrap(workflow.start({ input: true }, { id: "failed-id" }))
    await vi.waitFor(async () => expect(await unwrap(workflow.getRun("failed-id"))).toMatchObject({ error: { message: "inline failure" }, status: "failed" }))
    const repeated = await unwrap(workflow.start({ input: true }, { id: "failed-id" }))

    expect(first).toMatchObject({ payload: { input: true }, status: "running" })
    expect(repeated).toMatchObject({
      error: { message: "inline failure" },
      id: "failed-id",
      payload: { input: true },
      provider: "vercel",
      status: "failed",
    })
  })

  it("returns handles for discovered workflows without redefining them", async () => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({
        default: { run: async ({ payload }: { payload: unknown }) => ({ payload }) },
      }),
    })

    const workflow = createWorkflow<{ message: string }>("welcome")
    workflow.defer({ message: "hello" }, { id: "welcome-handle" })

    await vi.waitFor(async () => {
      const completed = await unwrap(workflow.getRun("welcome-handle"))
      expect(completed).toMatchObject({
        status: "completed",
      })
      expect(completed?.result).toEqual({ payload: { message: "hello" } })
    })
  })

  it("rejects duplicate inline workflow definitions", () => {
    createWorkflow("duplicate", async () => "one")
    expect(() => createWorkflow("duplicate", async () => "two")).toThrow(/Duplicate workflow name "duplicate"/)
  })

  it("rejects inline and discovered workflow duplicates", async () => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      duplicate: async () => ({ default: { run: async () => "discovered" } }),
    })
    createWorkflow("duplicate", async () => "inline")

    await expect(useWorkflow("duplicate").start({})).rejects.toThrow(/Duplicate workflow name "duplicate"/)
  })

  it("prefers resolved registry definitions over inline definitions registered during loading", async () => {
    const discovered = vi.fn(async () => "discovered")
    const inline = vi.fn(async () => "inline")

    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      mixed: async () => {
        createWorkflow("mixed", inline)
        return { default: { run: discovered } }
      },
    })

    const firstRun = await unwrap(useWorkflow("mixed").start(undefined, { id: "first" }))
    const secondRun = await unwrap(useWorkflow("mixed").start(undefined, { id: "second" }))

    await vi.waitFor(async () => {
      const firstResult = (await unwrap(getWorkflowRun("mixed", firstRun.id)))?.result
      expect(firstResult).toBe("discovered")
      const secondResult = (await unwrap(getWorkflowRun("mixed", secondRun.id)))?.result
      expect(secondResult).toBe("discovered")
    })
    expect(discovered).toHaveBeenCalledTimes(2)
    expect(inline).not.toHaveBeenCalled()
  })

  it("uses a single inline definition registered by a discovered location entry", async () => {
    const inline = vi.fn(async () => "inline")

    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      "server/workflows/chat": async () => {
        const chat = createWorkflow("legacy-chat-name", inline)
        return { chat }
      },
    })

    const run = await unwrap(useWorkflow("server/workflows/chat").start(undefined, { id: "chat" }))

    await vi.waitFor(async () => {
      const result = (await unwrap(getWorkflowRun("server/workflows/chat", run.id)))?.result
      expect(result).toBe("inline")
    })
    expect(inline).toHaveBeenCalledTimes(1)
  })

  it("prefers default exported inline handles when modules export helpers too", async () => {
    const inline = vi.fn(async () => "inline")
    const helper = vi.fn(async () => "helper")

    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      "server/workflows/chat": async () => {
        const chat = createWorkflow("legacy-chat-name", inline)
        const helperWorkflow = createWorkflow("helper", helper)
        return { default: chat, helperWorkflow } as never
      },
    })

    const run = await unwrap(useWorkflow("server/workflows/chat").start(undefined, { id: "chat" }))

    await vi.waitFor(async () => {
      const result = (await unwrap(getWorkflowRun("server/workflows/chat", run.id)))?.result
      expect(result).toBe("inline")
    })
    expect(inline).toHaveBeenCalledTimes(1)
    expect(helper).not.toHaveBeenCalled()
  })

  it("consumes inline fallback definitions after binding them to discovered entries", async () => {
    const first = vi.fn(async () => "first")
    const second = vi.fn(async () => "second")

    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      first: async () => {
        const workflow = createWorkflow("legacy-name", first)
        return { workflow }
      },
      second: async () => {
        const workflow = createWorkflow("legacy-name", second)
        return { workflow }
      },
    })

    const firstRun = await unwrap(useWorkflow("first").start(undefined, { id: "first" }))
    const secondRun = await unwrap(useWorkflow("second").start(undefined, { id: "second" }))

    await vi.waitFor(async () => {
      const firstResult = (await unwrap(getWorkflowRun("first", firstRun.id)))?.result
      expect(firstResult).toBe("first")
      const secondResult = (await unwrap(getWorkflowRun("second", secondRun.id)))?.result
      expect(secondResult).toBe("second")
    })
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(getInlineWorkflowDefinitions().has("legacy-name")).toBe(false)
  })

  it("does not resolve discovered workflows to unexported helper handles", async () => {
    const helper = vi.fn(async () => "helper")

    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      "server/workflows/chat": async () => {
        createWorkflow("helper", helper)
        return {}
      },
    })

    await expect(useWorkflow("server/workflows/chat").start(undefined, { id: "chat" })).rejects.toThrow("Workflow definition was not found.")
    expect(helper).not.toHaveBeenCalled()
  })

  it("does not resolve non-object module loads to unexported inline handles", async () => {
    const helper = vi.fn(async () => "helper")

    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      "server/workflows/chat": async () => {
        createWorkflow("helper", helper)
        return undefined as never
      },
    })

    await expect(useWorkflow("server/workflows/chat").start(undefined, { id: "chat" })).rejects.toThrow("Workflow definition was not found.")
    expect(helper).not.toHaveBeenCalled()
  })

  it("prefers discovered default exports over helper inline handles", async () => {
    const discovered = vi.fn(async () => "discovered")
    const helper = vi.fn(async () => "helper")

    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      mixed: async () => {
        createWorkflow("helper", helper)
        return { default: { run: discovered } }
      },
    })

    const run = await unwrap(useWorkflow("mixed").start(undefined, { id: "mixed" }))

    await vi.waitFor(async () => {
      const result = (await unwrap(getWorkflowRun("mixed", run.id)))?.result
      expect(result).toBe("discovered")
    })
    expect(discovered).toHaveBeenCalledTimes(1)
    expect(helper).not.toHaveBeenCalled()
  })

  it("keeps inline fallbacks scoped to their own discovered entry load", async () => {
    const alpha = vi.fn(async () => "alpha")
    let releaseAlpha!: () => void
    const alphaReady = new Promise<void>(resolve => {
      releaseAlpha = resolve
    })

    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      alpha: async () => {
        const workflow = createWorkflow("legacy-alpha", alpha)
        await alphaReady
        return { workflow }
      },
      beta: async () => ({}),
    })

    const alphaRun = unwrap(useWorkflow("alpha").start(undefined, { id: "alpha" }))
    await vi.waitFor(() => {
      expect(getInlineWorkflowDefinitions().has("legacy-alpha")).toBe(true)
    })
    await expect(useWorkflow("beta").start(undefined, { id: "beta" })).rejects.toThrow("Workflow definition was not found.")
    releaseAlpha()
    await alphaRun
  })

  it("persists serialized Cloudflare responses", async () => {
    const handler = vi.fn(async () => new Response(new Uint8Array([0, 128, 255]), {
      status: 202,
      statusText: "Accepted",
      headers: { "x-workflow": "durable" },
    }))
    const options = {
      config: { driver: "cloudflare" as const },
      env: {},
      event: { id: "durable-1" },
      name: "durable",
      registry: { durable: async () => ({ default: { run: handler } }) },
    }
    const output = JSON.parse(JSON.stringify(await runCloudflareWorkflow(options)))
    expect(isSerializedResponse(output)).toBe(true)
    setWorkflowRuntimeConfig(options.config)
    enterWorkflowRuntimeEvent({ env: {
      [getCloudflareWorkflowBindingName("durable")]: {
        get: async () => ({ id: "durable-1", status: async () => ({ status: "complete", output }) }),
      },
    } })
    const run = await unwrap(getWorkflowRun("durable", "durable-1"))
    expect(run.status).toBe("completed")
    expect(run.result).toBeInstanceOf(Response)
    if (!(run.result instanceof Response)) throw new Error("Missing workflow response")
    expect(run.result.status).toBe(202)
    expect(run.result.headers.get("x-workflow")).toBe("durable")
    expect(new Uint8Array(await run.result.arrayBuffer())).toEqual(new Uint8Array([0, 128, 255]))
  })

  it("persists serialized OpenWorkflow responses and decodes completed runs", async () => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    const workflow = durableOpenWorkflow("durable-open", async () => new Response("saved", {
      status: 201, headers: { "x-workflow": "durable" },
    }))
    const started = await unwrap(workflow.start())
    await vi.waitFor(async () => {
      const stored = openWorkflowMock.runs.get(started.id)
      expect(isSerializedResponse(stored?.output)).toBe(true)
      stored.output = JSON.parse(JSON.stringify(stored.output))
      const run = await unwrap(workflow.getRun(started.id))
      expect(run.result).toBeInstanceOf(Response)
      if (!(run.result instanceof Response)) throw new Error("Missing workflow response")
      expect(run.result.status).toBe(201)
      expect(run.result.headers.get("x-workflow")).toBe("durable")
      expect(await run.result.text()).toBe("saved")
    })
  })

  it("runs a Workflow that is not in the registry inline instead of on OpenWorkflow", async () => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const workflow = createWorkflow("late-inline", async () => "inline result")

    const started = await unwrap(workflow.start())
    await unwrap(workflow.start())

    expect(started).toMatchObject({ metadata: { mode: "inline" }, provider: "openworkflow", status: "running" })
    expect(openWorkflowMock.runOptions).toHaveLength(0)
    expect(warn).toHaveBeenCalledOnce()
    expect(String(warn.mock.calls[0]![0])).toContain("not durable")
    await vi.waitFor(async () => expect(await unwrap(workflow.getRun(started.id))).toMatchObject({ status: "completed" }))
    const { result } = await unwrap(workflow.getRun(started.id))
    expect(result).toBe("inline result")
    warn.mockRestore()
  })

  it("rejects a turn of an Agent Workflow that is not in the registry", async () => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    const handler = vi.fn(async () => "turn")
    const turn = createWorkflow("undiscovered-agent", handler, { internalAgentWorkflow: true, rootStep: false })

    await expect(turn.start()).rejects.toMatchObject({ code: "WORKFLOW_AGENT_NOT_DISCOVERED" })
    expect(openWorkflowMock.runOptions).toHaveLength(0)
    expect(handler).not.toHaveBeenCalled()
  })

  it("cancels pending OpenWorkflow runs of the same Workflow through the OpenWorkflow client", async () => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    const workflow = durableOpenWorkflow("cancel-open", async () => "done")
    const other = durableOpenWorkflow("cancel-other", async () => "done")
    const started = await unwrap(workflow.start())
    const foreign = await unwrap(other.start())
    const stored = openWorkflowMock.runs.get(started.id)
    await vi.waitFor(() => expect(stored.status).toBe("completed"))
    stored.status = "running"
    openWorkflowMock.runs.get(foreign.id).status = "pending"

    await expect(unwrap(workflow.cancel(foreign.id))).resolves.toEqual({ id: foreign.id, provider: "openworkflow", status: "unknown" })
    await expect(unwrap(useWorkflow("cancel-open").cancel("missing"))).resolves.toEqual({ id: "missing", provider: "openworkflow", status: "unknown" })
    expect(openWorkflowMock.cancelWorkflowRun).not.toHaveBeenCalled()

    await expect(unwrap(workflow.cancel(started.id))).resolves.toMatchObject({ id: started.id, provider: "openworkflow", status: "cancelled" })
    expect(openWorkflowMock.cancelWorkflowRun).toHaveBeenCalledExactlyOnceWith(started.id)
    await expect(unwrap(workflow.getRun(started.id))).resolves.toMatchObject({ status: "cancelled" })
  })

  it("reports finished OpenWorkflow runs as they are instead of cancelling them", async () => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    const workflow = durableOpenWorkflow("cancel-finished", async () => "done")
    const started = await unwrap(workflow.start())
    await vi.waitFor(() => expect(openWorkflowMock.runs.get(started.id)).toMatchObject({ output: expect.anything(), status: "completed" }))

    await expect(unwrap(workflow.cancel(started.id))).resolves.toMatchObject({ id: started.id, status: "completed" })
    expect(openWorkflowMock.cancelWorkflowRun).not.toHaveBeenCalled()
  })

  it.each(["completed", "failed", "canceled"])("returns the terminal OpenWorkflow run when it becomes %s during cancellation", async (status) => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    const workflow = durableOpenWorkflow("cancel-race", async () => "done")
    const started = await unwrap(workflow.start())
    const stored = openWorkflowMock.runs.get(started.id)
    await vi.waitFor(() => expect(stored).toMatchObject({ output: expect.anything(), status: "completed" }))
    stored.status = "running"
    openWorkflowMock.cancelWorkflowRun.mockImplementationOnce(async () => {
      stored.status = status
      throw new Error(`Cannot cancel workflow run ${started.id} with status ${status}`)
    })

    await expect(unwrap(workflow.cancel(started.id))).resolves.toMatchObject({
      id: started.id,
      provider: "openworkflow",
      status: status === "canceled" ? "cancelled" : status,
    })
    expect(openWorkflowMock.cancelWorkflowRun).toHaveBeenCalledExactlyOnceWith(started.id)
  })

  it.each(["pending", "running", "unknown", "missing", "foreign", "unreadable"])("preserves the OpenWorkflow cancellation error when the fresh read is %s", async (state) => {
    const config = { driver: "openworkflow", sqlite: { path: ":memory:" } } satisfies Parameters<typeof getOpenWorkflowRuntime>[0]
    setWorkflowRuntimeConfig(config)
    const workflow = durableOpenWorkflow("cancel-error", async () => "done")
    const started = await unwrap(workflow.start())
    const stored = openWorkflowMock.runs.get(started.id)
    const runtime = await getOpenWorkflowRuntime(config)
    await vi.waitFor(() => expect(stored).toMatchObject({ output: expect.anything(), status: "completed" }))
    stored.status = "running"
    const cause = new Error("provider-secret:cancel")
    openWorkflowMock.cancelWorkflowRun.mockImplementationOnce(async () => {
      if (state === "missing") openWorkflowMock.runs.delete(started.id)
      else if (state === "foreign") {
        stored.workflowName = "another-workflow"
        stored.status = "completed"
      }
      else if (state === "unreadable") {
        vi.spyOn(runtime.backend, "getWorkflowRun").mockRejectedValueOnce(new Error("provider-secret:get"))
      }
      else stored.status = state
      throw cause
    })

    await expectProviderFailure(workflow.cancel(started.id), cause, { operation: "cancel", provider: "openworkflow" })
    expect(openWorkflowMock.cancelWorkflowRun).toHaveBeenCalledExactlyOnceWith(started.id)
  })

  it("runs step.do() on the provider step", async () => {
    const stepDo = vi.fn(async (_name: string, _options: unknown, run: () => unknown) => await run())
    const step = cloudflareStep(stepDo)

    await expect(runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      env: {},
      event: { id: "run-1", payload: { message: "hello" } },
      name: "welcome",
      registry: {
        welcome: async () => ({
          default: {
            run: async (event, step) => await step.do("greet", () => ({ payload: event.payload })),
          },
        }),
      },
      step,
    })).resolves.toEqual({ payload: { message: "hello" } })

    expect(stepDo).toHaveBeenCalledWith(
      "greet",
      { retries: { backoff: "exponential", delay: 10_000, limit: 3 } },
      expect.any(Function),
    )
  })

  it("restores Cloudflare runtime context inside provider step callbacks", async () => {
    const step = cloudflareStep(async (_name, _options, run) => await runWithActiveCloudflareEnv(undefined, run))

    await expect(runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      env: { REQUEST_ID: "step" },
      event: { id: "run-1" },
      name: "welcome",
      registry: {
        welcome: async () => ({
          default: {
            run: async (_event, step) => await step.do("read context", () => ({
              active: getActiveCloudflareEnv()?.REQUEST_ID,
              event: (getWorkflowRuntimeEvent() as { env?: { REQUEST_ID?: string } } | undefined)?.env?.REQUEST_ID,
            })),
          },
        }),
      },
      step,
    })).resolves.toEqual({ active: "step", event: "step" })
  })

  it("converts explicitly non-retryable Cloudflare workflow errors", async () => {
    const original = Object.assign(new Error("invalid input"), { isRetryable: false as const })
    const converted = new Error("non-retryable: invalid input")
    const createNonRetryableError = vi.fn(() => converted)
    const stepDo = vi.fn(async (_name: string, _options: unknown, run: () => unknown) => {
      try {
        return await run()
      }
      catch (error) {
        expect(error).toBe(converted)
        throw error
      }
    })

    await expect(runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      createNonRetryableError,
      env: {},
      event: { id: "run-1" },
      name: "welcome",
      registry: {
        welcome: async () => ({ default: { run: async (_event, step) => await step.do("validate", () => {
          throw original
        }) } }),
      },
      step: cloudflareStep(stepDo),
    })).rejects.toBe(converted)

    expect(createNonRetryableError).toHaveBeenCalledWith(original)
    expect(stepDo).toHaveBeenCalledOnce()
  })

  it("isolates overlapping Cloudflare fetch environments", async () => {
    let arrivals = 0
    let release!: () => void
    const bothStarted = new Promise<void>(resolve => {
      release = resolve
    })
    const worker = createWorkflowCloudflareWorker({
      app: async () => {
        const before = getActiveCloudflareEnv()?.REQUEST_ID
        arrivals += 1
        if (arrivals === 2) release()
        await bothStarted
        return Response.json({ after: getActiveCloudflareEnv()?.REQUEST_ID, before })
      },
    })

    const [first, second] = await Promise.all([
      worker.fetch(new Request("https://example.com/first"), { REQUEST_ID: "first" }, { waitUntil: vi.fn() }),
      worker.fetch(new Request("https://example.com/second"), { REQUEST_ID: "second" }, { waitUntil: vi.fn() }),
    ])

    await expect(first.json()).resolves.toEqual({ after: "first", before: "first" })
    await expect(second.json()).resolves.toEqual({ after: "second", before: "second" })
  })

  it("isolates overlapping Cloudflare runner environments", async () => {
    let arrivals = 0
    let release!: () => void
    const bothStarted = new Promise<void>(resolve => {
      release = resolve
    })
    const registry = {
      welcome: async () => ({
        default: {
          run: async ({ payload }: { payload: unknown }) => {
            const before = getActiveCloudflareEnv()?.REQUEST_ID
            arrivals += 1
            if (arrivals === 2) release()
            await bothStarted
            return { after: getActiveCloudflareEnv()?.REQUEST_ID, before, payload }
          },
        },
      }),
    }

    const [first, second] = await Promise.all([
      runCloudflareWorkflow({ config: { driver: "cloudflare" }, env: { REQUEST_ID: "first" }, event: { id: "first", payload: "first" }, name: "welcome", registry }),
      runCloudflareWorkflow({ config: { driver: "cloudflare" }, env: { REQUEST_ID: "second" }, event: { id: "second", payload: "second" }, name: "welcome", registry }),
    ])

    expect(first).toEqual({ after: "first", before: "first", payload: "first" })
    expect(second).toEqual({ after: "second", before: "second", payload: "second" })
  })

  it("gives each step.do() call its own provider step", async () => {
    const stepDo = vi.fn(async (_name: string, _options: unknown, run: () => unknown) => await run())
    const step = cloudflareStep(stepDo)

    await expect(runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      env: {},
      event: { id: "run-1", payload: "start" },
      name: "pipeline",
      registry: {
        pipeline: async () => ({
          default: {
            run: async (_event, step) => {
              await step.do("first", async () => "first")
              await step.do("second", async () => "second")
              return "done"
            },
          },
        }),
      },
      step,
    })).resolves.toEqual("done")

    expect(stepDo).toHaveBeenCalledTimes(2)
    expect(stepDo.mock.calls.map(call => call[0])).toEqual(["first", "second"])
  })

  it("does not replay a run that fails outside a step", async () => {
    const transient = Object.assign(new Error("provider unavailable"), {
      name: "AI_APICallError",
      statusCode: 503,
    })
    let writes = 0
    const stepDo = vi.fn(async (_name: string, _options: unknown, run: () => Promise<unknown>) => await run())

    await expect(runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      env: {},
      event: { id: "run-after-write" },
      name: "agent",
      registry: {
        agent: async () => ({
          default: {
            run: async () => {
              writes += 1
              throw transient
            },
          },
        }),
      },
      step: cloudflareStep(stepDo),
    })).rejects.toBe(transient)

    expect(writes).toBe(1)
    expect(stepDo).not.toHaveBeenCalled()
  })

  it("runs registered definitions through the Vercel provider", async () => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({
        default: { run: async ({ payload }: { payload: unknown }) => ({ payload }) },
      }),
    })

    const run = await unwrap(useWorkflow("welcome").start({ message: "hello" }))
    expect(run).toMatchObject({ provider: "vercel", status: "running" })

    await vi.waitFor(async () => {
      const completed = await unwrap(getWorkflowRun("welcome", run.id))
      expect(completed).toMatchObject({
        provider: "vercel",
        status: "completed",
      })
      expect(completed?.result).toEqual({ payload: { message: "hello" } })
    })
  })

  it("runs registered definitions through the OpenWorkflow provider", async () => {
    setWorkflowRuntimeConfig({
      postgres: {
        namespaceId: "production",
        runMigrations: false,
        schema: "openworkflow",
        url: "postgres://localhost/vitehub",
      },
      driver: "openworkflow",
    })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({
        default: {
          run: async (event, step) => {
            await step.sleep("pause", "1 second")
            return { payload: event.payload }
          },
        },
      }),
    })

    const run = await unwrap(useWorkflow("welcome").start({ message: "hello" }, { id: "welcome-idempotency-key" }))
    expect(run).toMatchObject({
      metadata: { idempotencyKey: "welcome-idempotency-key", workflow: "welcome" },
      provider: "openworkflow",
      status: "queued",
    })
    expect(openWorkflowMock.connect).toHaveBeenCalledWith("postgres://localhost/vitehub", {
      namespaceId: "production",
      runMigrations: false,
      schema: "openworkflow",
    })
    expect(openWorkflowMock.runOptions).toEqual([{ idempotencyKey: "welcome-idempotency-key" }])

    await vi.waitFor(async () => {
      const completed = await unwrap(getWorkflowRun("welcome", run.id))
      expect(completed).toMatchObject({
        provider: "openworkflow",
        status: "completed",
      })
      expect(completed?.result).toEqual({ payload: { message: "hello" } })
    })
    expect(openWorkflowMock.sleepCalls).toEqual([["pause", "1000ms"]])
  })

  it("shares one OpenWorkflow acquisition and closes its backend once", async () => {
    let resolveBackend: ((backend: OpenWorkflowMockBackend) => void) | undefined
    const stop = vi.fn()
    const backend = { getWorkflowRun: vi.fn(), stop }
    openWorkflowMock.connect.mockImplementationOnce(() => new Promise((resolve) => {
      resolveBackend = resolve
    }))
    const config = {
      postgres: { url: "postgres://localhost/shared" },
      driver: "openworkflow" as const,
    }

    const first = getOpenWorkflowRuntime(config)
    const second = getOpenWorkflowRuntime(config)
    await vi.waitFor(() => expect(openWorkflowMock.connect).toHaveBeenCalledOnce())
    resolveBackend?.(backend)

    await expect(first).resolves.toBe(await second)
    await resetOpenWorkflowRuntime()
    await resetOpenWorkflowRuntime()
    expect(stop).toHaveBeenCalledOnce()
  })

  it("shares one OpenWorkflow backend for padded and unpadded Postgres URLs", async () => {
    const url = "postgres://localhost/shared%20workflow"
    const [padded, unpadded] = await Promise.all([
      getOpenWorkflowRuntime({ driver: "openworkflow", postgres: { url: ` \t${url}\n ` } }),
      getOpenWorkflowRuntime({ driver: "openworkflow", postgres: { url } }),
    ])

    expect(padded).toBe(unpadded)
    expect(openWorkflowMock.connect).toHaveBeenCalledExactlyOnceWith(url, {
      namespaceId: "production",
      schema: "openworkflow",
    })
  })

  it("uses one resolved storage snapshot for the OpenWorkflow cache and backend", async () => {
    const firstStorage = { namespaceId: "first", runMigrations: false, schema: "first_schema", url: "postgres://localhost/first" }
    const nextStorage = { namespaceId: "next", runMigrations: true, schema: "next_schema", url: "postgres://localhost/next" }
    let storage = firstStorage
    const config = {
      get postgres() {
        const current = storage
        storage = nextStorage
        return current
      },
      driver: "openworkflow",
    } satisfies Parameters<typeof getOpenWorkflowRuntime>[0]

    const first = await getOpenWorkflowRuntime(config)
    expect(openWorkflowMock.connect).toHaveBeenCalledExactlyOnceWith(firstStorage.url, {
      namespaceId: "first",
      runMigrations: false,
      schema: "first_schema",
    })
    await expect(getOpenWorkflowRuntime({ driver: "openworkflow", postgres: firstStorage })).resolves.toBe(first)

    const next = await getOpenWorkflowRuntime(config)
    expect(next).not.toBe(first)
    expect(openWorkflowMock.connect).toHaveBeenCalledTimes(2)
    expect(openWorkflowMock.connect).toHaveBeenLastCalledWith(nextStorage.url, {
      namespaceId: "next",
      runMigrations: true,
      schema: "next_schema",
    })
    await expect(getOpenWorkflowRuntime({ driver: "openworkflow", postgres: nextStorage })).resolves.toBe(next)
  })

  it("resolves the current OpenWorkflow environment on each acquisition", async () => {
    process.env.OPENWORKFLOW_POSTGRES_URL = "postgres://localhost/first"
    const first = await getOpenWorkflowRuntime({ driver: "openworkflow" })
    process.env.OPENWORKFLOW_POSTGRES_URL = "postgres://localhost/next"
    const next = await getOpenWorkflowRuntime({ driver: "openworkflow" })
    expect(next).not.toBe(first)
    expect(openWorkflowMock.connect).toHaveBeenNthCalledWith(1, "postgres://localhost/first", {
      namespaceId: "production", schema: "openworkflow",
    })
    expect(openWorkflowMock.connect).toHaveBeenNthCalledWith(2, "postgres://localhost/next", {
      namespaceId: "production", schema: "openworkflow",
    })
    process.env.OPENWORKFLOW_POSTGRES_URL = "postgres://localhost/first"
    await expect(getOpenWorkflowRuntime({ driver: "openworkflow" })).resolves.toBe(first)
    expect(openWorkflowMock.connect).toHaveBeenCalledTimes(2)
  })

  it("validates OpenWorkflow configuration even when its runtime is cached", async () => {
    const sqlite: { path?: string } = {}
    const config = {
      postgres: { url: "postgres://localhost/cached" },
      driver: "openworkflow",
      sqlite,
    } satisfies Parameters<typeof getOpenWorkflowRuntime>[0]
    const runtime = await getOpenWorkflowRuntime(config)
    config.sqlite.path = ":memory:"
    await expect(getOpenWorkflowRuntime(config)).rejects.toMatchObject({ code: "WORKFLOW_R0030" })
    config.sqlite.path = undefined
    await expect(getOpenWorkflowRuntime(config)).resolves.toBe(runtime)
    expect(openWorkflowMock.connect).toHaveBeenCalledOnce()
    expect(openWorkflowMock.sqliteConnect).not.toHaveBeenCalled()
  })

  it("keeps a new OpenWorkflow acquisition when an acquisition from before reset rejects", async () => {
    let rejectBackend: ((reason: Error) => void) | undefined
    openWorkflowMock.connect.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      rejectBackend = reject
    }))
    const config = { driver: "openworkflow", postgres: { url: "postgres://localhost/reset-rejection" } } satisfies Parameters<typeof getOpenWorkflowRuntime>[0]
    const failure = new Error("database unavailable")
    const rejected = expect(getOpenWorkflowRuntime(config)).rejects.toMatchObject({ cause: failure })
    await vi.waitFor(() => expect(openWorkflowMock.connect).toHaveBeenCalledOnce())
    const resetting = resetOpenWorkflowRuntime()
    setOpenWorkflowMockImporter()
    const next = await getOpenWorkflowRuntime(config)
    rejectBackend?.(failure)
    await rejected
    await expect(resetting).resolves.toBeUndefined()
    await expect(getOpenWorkflowRuntime(config)).resolves.toBe(next)
    expect(openWorkflowMock.connect).toHaveBeenCalledTimes(2)
    expect(next.backend.stop).not.toHaveBeenCalled()
    await resetOpenWorkflowRuntime()
    expect(next.backend.stop).toHaveBeenCalledOnce()
  })

  it("evicts a rejected OpenWorkflow acquisition", async () => {
    const failure = new Error("database unavailable")
    const config = {
      postgres: { url: "postgres://localhost/retry" },
      driver: "openworkflow" as const,
    }
    openWorkflowMock.connect.mockRejectedValueOnce(failure)

    await expect(getOpenWorkflowRuntime(config)).rejects.toMatchObject({
      cause: failure,
      code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
      details: { operation: "connect", provider: "openworkflow" },
    })
    await expect(getOpenWorkflowRuntime(config)).resolves.toBeDefined()
    expect(openWorkflowMock.connect).toHaveBeenCalledTimes(2)
  })

  it("preserves every OpenWorkflow cleanup failure in cache order", async () => {
    const firstCause = new Error("first close failed")
    const secondCause = new Error("second close failed")
    const firstStop = vi.fn().mockRejectedValue(firstCause)
    const secondStop = vi.fn().mockRejectedValue(secondCause)
    const thirdStop = vi.fn()
    openWorkflowMock.connect
      .mockResolvedValueOnce({ getWorkflowRun: vi.fn(), stop: firstStop })
      .mockResolvedValueOnce({ getWorkflowRun: vi.fn(), stop: secondStop })
      .mockResolvedValueOnce({ getWorkflowRun: vi.fn(), stop: thirdStop })

    await Promise.all(["first", "second", "third"].map(url => getOpenWorkflowRuntime({
      postgres: { url: `postgres://localhost/${url}` },
      driver: "openworkflow",
    })))

    const failure = await resetOpenWorkflowRuntime().catch(error => error) as AggregateError
    expect(failure).toBeInstanceOf(AggregateError)
    expect(failure.message).toBe("OpenWorkflow backend cleanup failed for multiple runtimes.")
    expect(failure.errors).toEqual([
      expect.objectContaining({ cause: firstCause, code: "OPENWORKFLOW_BACKEND_CLOSE_FAILED" }),
      expect.objectContaining({ cause: secondCause, code: "OPENWORKFLOW_BACKEND_CLOSE_FAILED" }),
    ])
    expect(failure.errors.every(error => error instanceof ViteHubError)).toBe(true)
    expect(firstStop).toHaveBeenCalledOnce()
    expect(secondStop).toHaveBeenCalledOnce()
    expect(thirdStop).toHaveBeenCalledOnce()

    await expect(resetOpenWorkflowRuntime()).resolves.toBeUndefined()
    expect(firstStop).toHaveBeenCalledOnce()
    expect(secondStop).toHaveBeenCalledOnce()
    expect(thirdStop).toHaveBeenCalledOnce()

    const singleCause = new Error("single close failed")
    const singleStop = vi.fn().mockRejectedValue(singleCause)
    setOpenWorkflowMockImporter()
    openWorkflowMock.connect.mockResolvedValueOnce({ getWorkflowRun: vi.fn(), stop: singleStop })
    await getOpenWorkflowRuntime({
      postgres: { url: "postgres://localhost/single" },
      driver: "openworkflow",
    })

    const singleFailure = await resetOpenWorkflowRuntime().catch(error => error)
    expect(singleFailure).toBeInstanceOf(ViteHubError)
    expect(singleFailure).toMatchObject({
      cause: singleCause,
      code: "OPENWORKFLOW_BACKEND_CLOSE_FAILED",
      details: { provider: "openworkflow" },
    })
    expect(singleStop).toHaveBeenCalledOnce()
  })

  it("separates OpenWorkflow acquisitions started across a reset", async () => {
    let resolveOldBackend: ((backend: OpenWorkflowMockBackend) => void) | undefined
    const oldStop = vi.fn()
    const newStop = vi.fn()
    openWorkflowMock.connect
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveOldBackend = resolve
      }))
      .mockResolvedValueOnce({ getWorkflowRun: vi.fn(), stop: newStop })
    const config = {
      postgres: { url: "postgres://localhost/reset-race" },
      driver: "openworkflow" as const,
    }

    const oldRuntime = getOpenWorkflowRuntime(config)
    await vi.waitFor(() => expect(openWorkflowMock.connect).toHaveBeenCalledOnce())
    const resetting = resetOpenWorkflowRuntime()
    setOpenWorkflowMockImporter()
    const newRuntime = getOpenWorkflowRuntime(config)
    await vi.waitFor(() => expect(openWorkflowMock.connect).toHaveBeenCalledTimes(2))
    resolveOldBackend?.({ getWorkflowRun: vi.fn(), stop: oldStop })

    await expect(oldRuntime).rejects.toMatchObject({
      code: "OPENWORKFLOW_RUNTIME_RESET",
      details: { provider: "openworkflow" },
    })
    await expect(resetting).resolves.toBeUndefined()
    await expect(newRuntime).resolves.toBeDefined()
    expect(oldStop).toHaveBeenCalledOnce()
    expect(newStop).not.toHaveBeenCalled()

    await resetOpenWorkflowRuntime()
    expect(newStop).toHaveBeenCalledOnce()
  })

  it("reads OpenWorkflow Postgres connection options from runtime environment", async () => {
    process.env.OPENWORKFLOW_NAMESPACE_ID = "staging"
    process.env.OPENWORKFLOW_POSTGRES_URL = "postgres://localhost/env"
    process.env.OPENWORKFLOW_SCHEMA = "workflow_schema"
    setWorkflowRuntimeConfig({ driver: "openworkflow" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await unwrap(useWorkflow("welcome").start({}))

    expect(openWorkflowMock.connect).toHaveBeenCalledWith("postgres://localhost/env", {
      namespaceId: "staging",
      schema: "workflow_schema",
    })
  })

  it.each(["postgres://localhost/app", "postgresql://localhost/app", "POSTGRES://localhost/app"])("rejects an implicit SQLite fallback for DATABASE_URL %s", async (url) => {
    process.env.DATABASE_URL = url
    try {
      const config = normalizeWorkflowOptions({ driver: "openworkflow" })!
      expect(() => describeOpenWorkflowStorage(config)).toThrow(/DATABASE_URL/)
      await expect(getOpenWorkflowRuntime(config)).rejects.toMatchObject({ code: "WORKFLOW_OPENWORKFLOW_DATABASE_URL_IGNORED" })
      expect(openWorkflowMock.connect).not.toHaveBeenCalled()
      expect(openWorkflowMock.sqliteConnect).not.toHaveBeenCalled()
    }
    finally {
      delete process.env.DATABASE_URL
    }
  })

  it.each(["libsql://db.turso.io", "file:.data/app.db"])("does not use DATABASE_URL %s without a Postgres Default Database", async (url) => {
    process.env.DATABASE_URL = url
    try {
      await getOpenWorkflowRuntime(normalizeWorkflowOptions({ driver: "openworkflow" })!)
    }
    finally {
      delete process.env.DATABASE_URL
    }
    expect(openWorkflowMock.connect).not.toHaveBeenCalled()
    expect(openWorkflowMock.sqliteConnect).toHaveBeenCalledWith(".vitehub/data/openworkflow.sqlite.db", expect.anything())
  })

  it("lets explicit storage override a legacy Postgres DATABASE_URL", () => {
    process.env.DATABASE_URL = "postgres://localhost/legacy"
    try {
      expect(describeOpenWorkflowStorage({ driver: "openworkflow", sqlite: { path: ":memory:" } })).toMatchObject({ backend: "sqlite", source: "configured" })
      expect(describeOpenWorkflowStorage({ driver: "openworkflow", postgres: { url: "postgres://localhost/configured" } })).toMatchObject({ backend: "postgres", source: "configured" })
      process.env.OPENWORKFLOW_SQLITE_PATH = ":memory:"
      expect(describeOpenWorkflowStorage({ driver: "openworkflow" })).toMatchObject({ backend: "sqlite", source: "configured" })
    }
    finally {
      delete process.env.DATABASE_URL
      delete process.env.OPENWORKFLOW_SQLITE_PATH
    }
  })

  it("holds an advisory lock while OpenWorkflow sets up its Postgres schema", async () => {
    const order: string[] = []
    openWorkflowMock.connect.mockImplementationOnce(async () => {
      order.push(`connect after ${openWorkflowMock.lockQueries.length} lock queries`)
      return { getWorkflowRun: vi.fn(async () => null), stop: vi.fn() }
    })
    await getOpenWorkflowRuntime(normalizeWorkflowOptions({ postgres: { schema: "jobs", url: "postgres://localhost/lock" }, driver: "openworkflow" })!)

    expect(openWorkflowMock.postgres).toHaveBeenCalledWith("postgres://localhost/lock", expect.objectContaining({ max: 1 }))
    expect(openWorkflowMock.lockQueries).toEqual([
      "begin",
      "select pg_try_advisory_xact_lock(hashtextextended(?, 0)) as locked",
      "select 1",
      "commit",
    ])
    expect(order).toEqual(["connect after 3 lock queries"])
    expect(openWorkflowMock.postgres.mock.results[0]!.value.end).toHaveBeenCalledOnce()
  })

  it("waits for the setup lock without holding a connection, then sets up the schema", async () => {
    vi.useFakeTimers()
    openWorkflowMock.lockResults.push(false, false)
    const acquired = getOpenWorkflowRuntime(normalizeWorkflowOptions({ postgres: { url: "postgres://localhost/wait" }, driver: "openworkflow" })!)
    await vi.advanceTimersByTimeAsync(1_000)
    await acquired
    vi.useRealTimers()

    expect(openWorkflowMock.lockQueries.filter(query => query === "begin")).toHaveLength(3)
    expect(openWorkflowMock.lockQueries.filter(query => query === "commit")).toHaveLength(3)
    expect(openWorkflowMock.connect).toHaveBeenCalledOnce()
    expect(openWorkflowMock.postgres).toHaveBeenCalledWith("postgres://localhost/wait", expect.objectContaining({ idle_timeout: 1, max: 1 }))
  })

  it("reports WORKFLOW_OPENWORKFLOW_SETUP_LOCK_TIMEOUT and releases the connection when another server keeps the setup lock", async () => {
    vi.useFakeTimers()
    try {
      openWorkflowMock.lockResults.push(...Array<boolean>(100).fill(false))
      const acquired = getOpenWorkflowRuntime(normalizeWorkflowOptions({ postgres: { url: "postgres://localhost/locked" }, driver: "openworkflow" })!)
      const failure = acquired.catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(122_000)

      await expect(failure).resolves.toMatchObject({
        code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
        cause: { code: "WORKFLOW_OPENWORKFLOW_SETUP_LOCK_TIMEOUT" },
      })
      expect(openWorkflowMock.connect).not.toHaveBeenCalled()
      expect(openWorkflowMock.lockQueries.at(-1)).toBe("commit")
      expect(openWorkflowMock.postgres.mock.results[0]!.value.end).toHaveBeenCalledOnce()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("holds the setup lock until the setup ends, however long it takes", async () => {
    vi.useFakeTimers()
    let finishSetup!: () => void
    openWorkflowMock.connect.mockImplementationOnce(() => new Promise((resolve) => {
      finishSetup = () => resolve({ getWorkflowRun: vi.fn(async () => null), stop: vi.fn() })
    }))
    const acquired = getOpenWorkflowRuntime(normalizeWorkflowOptions({ postgres: { url: "postgres://localhost/slow" }, driver: "openworkflow" })!)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    vi.useRealTimers()

    expect(openWorkflowMock.lockQueries.at(-1)).toBe("select 1")
    finishSetup()
    await expect(acquired).resolves.toMatchObject({ backend: expect.anything() })
    expect(openWorkflowMock.lockQueries.at(-1)).toBe("commit")
  })

  it("stops with WORKFLOW_OPENWORKFLOW_SETUP_CONNECTION_UNAVAILABLE before the setup when the pool has no second connection", async () => {
    vi.useFakeTimers()
    openWorkflowMock.probe.hangs = true
    const acquired = getOpenWorkflowRuntime(normalizeWorkflowOptions({ postgres: { url: "postgres://localhost/one" }, driver: "openworkflow" })!)
    const failure = acquired.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(10_000)
    vi.useRealTimers()

    const codes: unknown[] = []
    for (let error: unknown = await failure; error instanceof Error; error = error.cause) codes.push(Reflect.get(error, "code"))
    expect(codes).toContain("WORKFLOW_OPENWORKFLOW_SETUP_CONNECTION_UNAVAILABLE")
    expect(openWorkflowMock.lockQueries.at(-1)).toBe("rollback")
    expect(openWorkflowMock.connect).not.toHaveBeenCalled()
  })

  it("uses the Postgres Default Database before DATABASE_URL, and the OpenWorkflow URL before both", async () => {
    process.env.DATABASE_URL = "postgres://localhost/ambient"
    try {
      setOpenWorkflowDatabaseUrl(() => "postgres://localhost/definition")
      await getOpenWorkflowRuntime(normalizeWorkflowOptions({ driver: "openworkflow" })!)
      expect(openWorkflowMock.connect).toHaveBeenLastCalledWith("postgres://localhost/definition", expect.anything())
      expect(describeOpenWorkflowStorage(normalizeWorkflowOptions({ driver: "openworkflow" })!)).toEqual({ backend: "postgres", location: "schema openworkflow", source: "database" })

      process.env.OPENWORKFLOW_POSTGRES_URL = "postgres://localhost/openworkflow"
      await getOpenWorkflowRuntime(normalizeWorkflowOptions({ driver: "openworkflow" })!)
      expect(openWorkflowMock.connect).toHaveBeenLastCalledWith("postgres://localhost/openworkflow", expect.anything())

      delete process.env.OPENWORKFLOW_POSTGRES_URL
      setOpenWorkflowDatabaseUrl(() => undefined)
      await expect(getOpenWorkflowRuntime(normalizeWorkflowOptions({ driver: "openworkflow" })!)).rejects.toMatchObject({ code: "WORKFLOW_OPENWORKFLOW_DATABASE_URL_MISSING" })
    }
    finally {
      delete process.env.DATABASE_URL
    }
  })

  it("does not lock when OpenWorkflow Postgres migrations are off", async () => {
    await getOpenWorkflowRuntime(normalizeWorkflowOptions({ postgres: { runMigrations: false, url: "postgres://localhost/nolock" }, driver: "openworkflow" })!)

    expect(openWorkflowMock.connect).toHaveBeenCalledOnce()
    expect(openWorkflowMock.postgres).not.toHaveBeenCalled()
  })

  it("reports the OPENWORKFLOW_POSTGRES_URL backend used by the runtime and permits three instances", async () => {
    vi.stubEnv("OPENWORKFLOW_POSTGRES_URL", " postgres://localhost/shared-workflows ")
    const config = { driver: "openworkflow" as const }
    await getOpenWorkflowRuntime(config)

    expect(openWorkflowMock.connect).toHaveBeenCalledWith("postgres://localhost/shared-workflows", {
      namespaceId: "production",
      schema: "openworkflow",
    })
    expect(openWorkflowMock.sqliteConnect).not.toHaveBeenCalled()
    const report = workflowDurability(config, { env: process.env, find: () => undefined })
    expect(checkDurability(report, { env: { VITEHUB_INSTANCES: "3" }, log: false }).problems).toEqual([])
  })

  it("runs registered definitions through the OpenWorkflow SQLite provider", async () => {
    setWorkflowRuntimeConfig({
      driver: "openworkflow",
      sqlite: {
        namespaceId: "local",
        path: ".data/workflow.sqlite",
        runMigrations: false,
      },
    })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await unwrap(useWorkflow("welcome").start({}))

    expect(openWorkflowMock.sqliteConnect).toHaveBeenCalledWith(".data/workflow.sqlite", {
      namespaceId: "local",
      runMigrations: false,
    })
    expect(openWorkflowMock.connect).not.toHaveBeenCalled()
  })

  it("creates parent directories for OpenWorkflow SQLite files", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-workflow-sqlite-parent-"))
    const path = join(root, ".data/workflow/openworkflow.sqlite")
    expect(existsSync(dirname(path))).toBe(false)
    setWorkflowRuntimeConfig({
      driver: "openworkflow",
      sqlite: {
        path,
        runMigrations: false,
      },
    })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await unwrap(useWorkflow("welcome").start({}))

    expect(existsSync(dirname(path))).toBe(true)
    expect(openWorkflowMock.sqliteConnect).toHaveBeenCalledWith(path, {
      namespaceId: "production",
      runMigrations: false,
    })
  })

  it("reads OpenWorkflow SQLite connection options from runtime environment", async () => {
    process.env.OPENWORKFLOW_NAMESPACE_ID = "local"
    process.env.OPENWORKFLOW_SQLITE_PATH = ".data/env-workflow.sqlite"
    setWorkflowRuntimeConfig({ driver: "openworkflow" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await unwrap(useWorkflow("welcome").start({}))

    expect(openWorkflowMock.sqliteConnect).toHaveBeenCalledWith(".data/env-workflow.sqlite", {
      namespaceId: "local",
    })
  })

  it("preserves a configured SQLite filename that ends with a space", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-workflow-spaced-path-"))
    const path = join(root, " workflow.sqlite ")
    try {
      const config = normalizeWorkflowOptions({ driver: "openworkflow", sqlite: { path } })!
      const spaced = await getOpenWorkflowRuntime(config)
      const unspaced = await getOpenWorkflowRuntime({ driver: "openworkflow", sqlite: { path: path.trim() } })

      expect(spaced).not.toBe(unspaced)
      expect(openWorkflowMock.sqliteConnect).toHaveBeenCalledTimes(2)
      expect(openWorkflowMock.sqliteConnect).toHaveBeenCalledWith(path, { namespaceId: "production" })
      expect(openWorkflowMock.sqliteConnect).toHaveBeenCalledWith(path.trim(), { namespaceId: "production" })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("resolves OpenWorkflow SQLite connection options from runtime config env declarations", async () => {
    process.env.VITEHUB_WORKFLOW_DATABASE_URL = "file:.data/runtime-workflow.sqlite"
    setWorkflowRuntimeConfig({
      driver: "openworkflow",
      sqlite: {
        path: {
          default: "file:.data/default-workflow.sqlite",
          kind: "env-variable",
          source: { kind: "env", name: "VITEHUB_WORKFLOW_DATABASE_URL" },
        },
      },
    })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await unwrap(useWorkflow("welcome").start({}))

    expect(openWorkflowMock.sqliteConnect).toHaveBeenCalledWith(".data/runtime-workflow.sqlite", {
      namespaceId: "production",
    })
  })

  it("uses local SQLite storage for the OpenWorkflow provider by default", async () => {
    setWorkflowRuntimeConfig({ driver: "openworkflow" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await unwrap(useWorkflow("welcome").start({}))

    expect(openWorkflowMock.sqliteConnect).toHaveBeenCalledWith(".vitehub/data/openworkflow.sqlite.db", {
      namespaceId: "production",
    })
  })

  it("rejects an unresolved database reference before opening fallback storage", async () => {
    await expect(getOpenWorkflowRuntime({
      database: "workflow",
      driver: "openworkflow",
    } as never)).rejects.toThrow(/workflow\.database.*not supported/)

    expect(openWorkflowMock.sqliteConnect).not.toHaveBeenCalled()
    expect(openWorkflowMock.connect).not.toHaveBeenCalled()
  })

  it.each(["runtime", "worker"] as const)("rejects conflicting explicit storage in the %s API before opening either backend", async (api) => {
    const config = {
      postgres: { url: "postgres://localhost/workflow" },
      driver: "openworkflow" as const,
      sqlite: { path: ":memory:" },
    }
    const operation = api === "runtime"
      ? getOpenWorkflowRuntime(config)
      : createOpenWorkflowWorker({ config })

    await expect(operation).rejects.toThrow(/workflow\.postgres\.url.*workflow\.sqlite\.path.*cannot both/)
    expect(openWorkflowMock.sqliteConnect).not.toHaveBeenCalled()
    expect(openWorkflowMock.connect).not.toHaveBeenCalled()
    expect(openWorkflowMock.newWorker).not.toHaveBeenCalled()
  })

  it.each(["sqlite", "postgres"] as const)("rejects an unresolved explicit %s storage env declaration", async (backend) => {
    const value = {
      kind: "env-variable" as const,
      source: { kind: "env" as const, name: "VITEHUB_MISSING_WORKFLOW_STORAGE" },
    }
    await expect(getOpenWorkflowRuntime({
      driver: "openworkflow",
      ...(backend === "sqlite" ? { sqlite: { path: value } } : { postgres: { url: value } }),
    })).rejects.toThrow(/must resolve to a non-empty/)

    expect(openWorkflowMock.sqliteConnect).not.toHaveBeenCalled()
    expect(openWorkflowMock.connect).not.toHaveBeenCalled()
  })

  it("uses an explicit Postgres URL before ambient SQLite configuration", async () => {
    process.env.OPENWORKFLOW_SQLITE_PATH = ".data/other-workflow.sqlite"
    await getOpenWorkflowRuntime({
      postgres: { url: "postgres://localhost/selected" },
      driver: "openworkflow",
    })

    expect(openWorkflowMock.sqliteConnect).not.toHaveBeenCalled()
    expect(openWorkflowMock.connect).toHaveBeenCalledWith("postgres://localhost/selected", {
      namespaceId: "production",
      schema: "openworkflow",
    })
  })

  it("narrows OpenWorkflow import failures at the public boundary", async () => {
    const cause = new Error("provider-secret:import")
    setOpenWorkflowImporter(async (specifier) => {
      if (specifier === "openworkflow") throw cause
      if (specifier === "openworkflow/sqlite") {
        return { BackendSqlite: { connect: openWorkflowMock.sqliteConnect } } as never
      }
      return await import(specifier) as never
    })
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await expectProviderFailure(useWorkflow("welcome").start({}), cause, {
      operation: "import",
      provider: "openworkflow",
    })
  })

  it("narrows OpenWorkflow connection failures at the public boundary", async () => {
    const cause = new Error("provider-secret:connect")
    openWorkflowMock.sqliteConnect.mockImplementationOnce(() => { throw cause })
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await expectProviderFailure(useWorkflow("welcome").start({}), cause, {
      operation: "connect",
      provider: "openworkflow",
    })
  })

  it("narrows OpenWorkflow client construction failures as connection failures", async () => {
    const cause = new Error("provider-secret:client")
    class RejectingOpenWorkflow {
      constructor() {
        throw cause
      }
    }
    setOpenWorkflowImporter(async (specifier) => {
      if (specifier === "openworkflow") return { OpenWorkflow: RejectingOpenWorkflow } as never
      if (specifier === "openworkflow/sqlite") {
        return { BackendSqlite: { connect: openWorkflowMock.sqliteConnect } } as never
      }
      return await import(specifier) as never
    })
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await expectProviderFailure(useWorkflow("welcome").start({}), cause, {
      operation: "connect",
      provider: "openworkflow",
    })
  })

  it("narrows OpenWorkflow run failures at the public boundary", async () => {
    const cause = new Error("provider-secret:run")
    class RejectingOpenWorkflow {
      defineWorkflow() {
        return { run: async () => { throw cause } }
      }
    }
    setOpenWorkflowImporter(async (specifier) => {
      if (specifier === "openworkflow") return { OpenWorkflow: RejectingOpenWorkflow } as never
      if (specifier === "openworkflow/sqlite") {
        return { BackendSqlite: { connect: openWorkflowMock.sqliteConnect } } as never
      }
      return await import(specifier) as never
    })
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await expectProviderFailure(useWorkflow("welcome").start({}), cause, {
      acknowledgement: "unknown",
      operation: "run",
      provider: "openworkflow",
    })
  })

  it("preserves definite OpenWorkflow run rejections", async () => {
    const cause = Object.assign(new Error("provider-secret:forbidden"), { status: 403 })
    class RejectingOpenWorkflow {
      defineWorkflow() {
        return { run: async () => { throw cause } }
      }
    }
    setOpenWorkflowImporter(async (specifier) => {
      if (specifier === "openworkflow") return { OpenWorkflow: RejectingOpenWorkflow } as never
      if (specifier === "openworkflow/sqlite") {
        return { BackendSqlite: { connect: openWorkflowMock.sqliteConnect } } as never
      }
      return await import(specifier) as never
    })
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await expectProviderFailure(useWorkflow("welcome").start({}, { id: "source-run" }), cause, {
      acknowledgement: "rejected",
      operation: "run",
      provider: "openworkflow",
      status: 403,
    })
  })

  it("preserves a lost OpenWorkflow acknowledgement across a definite retry rejection", async () => {
    const first = new Error("creation acknowledgement lost")
    const retry = Object.assign(new Error("provider-secret:conflict"), { status: 409 })
    const run = vi.fn().mockRejectedValueOnce(first).mockRejectedValueOnce(retry)
    class RejectingOpenWorkflow {
      defineWorkflow() {
        return { run }
      }
    }
    setOpenWorkflowImporter(async (specifier) => {
      if (specifier === "openworkflow") return { OpenWorkflow: RejectingOpenWorkflow } as never
      if (specifier === "openworkflow/sqlite") {
        return { BackendSqlite: { connect: openWorkflowMock.sqliteConnect } } as never
      }
      return await import(specifier) as never
    })
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await expectProviderFailure(useWorkflow("welcome").start({}, { id: "source-run" }), retry, {
      acknowledgement: "unknown",
      operation: "run",
      provider: "openworkflow",
      status: 409,
    })
    expect(run).toHaveBeenCalledTimes(2)
  })

  it("recovers OpenWorkflow runs after a lost creation acknowledgement", async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(new Error("creation acknowledgement lost"))
      .mockResolvedValueOnce({ workflowRun: {
        error: null,
        id: "accepted-run",
        namespaceId: "default",
        output: null,
        status: "pending",
        version: null,
        workflowName: "welcome",
      } })
    class RecoveringOpenWorkflow {
      defineWorkflow() {
        return { run }
      }
    }
    setOpenWorkflowImporter(async (specifier) => {
      if (specifier === "openworkflow") return { OpenWorkflow: RecoveringOpenWorkflow } as never
      if (specifier === "openworkflow/sqlite") {
        return { BackendSqlite: { connect: openWorkflowMock.sqliteConnect } } as never
      }
      return await import(specifier) as never
    })
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await expect(unwrap(useWorkflow("welcome").start({}, { id: "source-run" }))).resolves.toMatchObject({
      id: "accepted-run",
      metadata: { idempotencyKey: "source-run" },
      provider: "openworkflow",
      status: "queued",
    })
    expect(run).toHaveBeenCalledTimes(2)
    expect(run).toHaveBeenNthCalledWith(2, {}, { idempotencyKey: "source-run" })
  })

  it.each([
    { error: null, output: { text: "Already finished." }, status: "completed" as const },
    { error: new Error("Already failed."), output: null, status: "failed" as const },
    { error: null, output: null, providerStatus: "canceled", status: "cancelled" as const },
  ])("preserves details from an already-$status OpenWorkflow run", async ({ error, output, providerStatus, status }) => {
    class SettledOpenWorkflow {
      defineWorkflow() {
        return {
          run: async () => ({
            workflowRun: {
              error,
              id: "existing-run",
              namespaceId: "production",
              output,
              status: providerStatus || status,
              version: null,
              workflowName: "welcome",
            },
          }),
        }
      }
    }
    setOpenWorkflowImporter(async (specifier) => {
      if (specifier === "openworkflow") return { OpenWorkflow: SettledOpenWorkflow } as never
      if (specifier === "openworkflow/sqlite") {
        return { BackendSqlite: { connect: openWorkflowMock.sqliteConnect } } as never
      }
      return await import(specifier) as never
    })
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    const run = await unwrap(useWorkflow("welcome").start({}, { id: "existing-run" }))

    expect(run).toMatchObject({
      ...(error ? { error: { message: error.message } } : status === "completed" ? { result: output } : {}),
      id: "existing-run",
      provider: "openworkflow",
      status,
    })
    if (status !== "completed") expect(run.result).toBeUndefined()
  })

  it("narrows malformed OpenWorkflow run results at the public boundary", async () => {
    const cause = new Error("provider-secret:run-result")
    class MalformedOpenWorkflow {
      defineWorkflow() {
        return {
          run: async () => ({
            get workflowRun() {
              throw cause
            },
          }),
        }
      }
    }
    setOpenWorkflowImporter(async (specifier) => {
      if (specifier === "openworkflow") return { OpenWorkflow: MalformedOpenWorkflow } as never
      if (specifier === "openworkflow/sqlite") {
        return { BackendSqlite: { connect: openWorkflowMock.sqliteConnect } } as never
      }
      return await import(specifier) as never
    })
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await expectProviderFailure(useWorkflow("welcome").start({}), cause, {
      operation: "run",
      provider: "openworkflow",
    })
  })

  it("narrows OpenWorkflow get failures at the public boundary", async () => {
    const cause = new Error("provider-secret:get")
    setOpenWorkflowImporter(async (specifier) => {
      if (specifier === "openworkflow") return { OpenWorkflow: openWorkflowMock.OpenWorkflow } as never
      if (specifier === "openworkflow/sqlite") {
        return {
          BackendSqlite: {
            connect: () => ({
              db: { prepare: () => ({ get: () => undefined }) },
              getWorkflowRun: async () => { throw cause },
              stop: vi.fn(),
            }),
          },
        } as never
      }
      return await import(specifier) as never
    })
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await expectProviderFailure(getWorkflowRun("welcome", "private-run"), cause, {
      operation: "get",
      provider: "openworkflow",
    })
  })

  it("narrows malformed OpenWorkflow get results at the public boundary", async () => {
    const cause = new Error("provider-secret:get-result")
    setOpenWorkflowImporter(async (specifier) => {
      if (specifier === "openworkflow") return { OpenWorkflow: openWorkflowMock.OpenWorkflow } as never
      if (specifier === "openworkflow/sqlite") {
        return {
          BackendSqlite: {
            connect: () => ({
              db: { prepare: () => ({ get: () => undefined }) },
              getWorkflowRun: async () => ({
                get workflowName() {
                  throw cause
                },
              }),
              stop: vi.fn(),
            }),
          },
        } as never
      }
      return await import(specifier) as never
    })
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    await expectProviderFailure(getWorkflowRun("welcome", "private-run"), cause, {
      operation: "get",
      provider: "openworkflow",
    })
  })

  it("preserves OpenWorkflow configuration errors", async () => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: "https://provider.example/workflow.db" } })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    const error = await unwrap(useWorkflow("welcome").start({})).catch(error => error)

    expect(error).not.toBeInstanceOf(ViteHubError)
    expect(error).toMatchObject({
      code: "WORKFLOW_R0018",
      message: "OpenWorkflow SQLite storage requires a local SQLite file path, received \"https://provider.example/workflow.db\".",
    })
  })

  it("creates an OpenWorkflow worker from the runtime registry", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
      worker: { concurrency: 3 },
    })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })

    const worker = await createOpenWorkflowWorker()

    expect(openWorkflowMock.definitions.has("welcome")).toBe(true)
    expect(openWorkflowMock.newWorker).toHaveBeenCalledWith({ concurrency: 3 })
    await worker.start()
    expect(worker.start).toHaveBeenCalled()
  })

  it("runs 10 runs at once by default", async () => {
    setWorkflowRuntimeConfig({ postgres: { url: "postgres://localhost/vitehub" }, driver: "openworkflow" })
    setWorkflowRuntimeRegistry({ welcome: async () => ({ default: { run: async () => ({ ok: true }) } }) })

    await createOpenWorkflowWorker()

    expect(openWorkflowMock.newWorker).toHaveBeenCalledWith({ concurrency: 10 })
  })

  it("registers OpenWorkflow handlers created in another JavaScript realm", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    const handler = runInNewContext("(async () => ({ ok: true }))") as () => Promise<{ ok: boolean }>
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: handler } }),
    })

    await createOpenWorkflowWorker()

    expect(openWorkflowMock.definitions.has("welcome")).toBe(true)
  })

  it("closes a partially started OpenWorkflow worker and normalizes startup failures", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    const cause = new Error("worker startup failed")
    const stop = vi.fn(async () => {})
    openWorkflowMock.newWorker.mockReturnValueOnce({
      options: undefined,
      start: vi.fn(async () => { throw cause }),
      stop,
    })

    await expect(startOpenWorkflowWorker()).rejects.toMatchObject({
      cause,
      code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
      details: { operation: "start", provider: "openworkflow" },
    })
    expect(stop).toHaveBeenCalledOnce()
  })

  it("keeps startup and cleanup failures when an OpenWorkflow worker cannot start", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    const startError = new Error("worker startup failed")
    const stopError = new Error("worker cleanup failed")
    openWorkflowMock.newWorker.mockReturnValueOnce({
      options: undefined,
      start: vi.fn(async () => { throw startError }),
      stop: vi.fn(async () => { throw stopError }),
    })

    const error = await startOpenWorkflowWorker().catch(error => error)

    expect(error).toMatchObject({
      code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
      details: { operation: "start", provider: "openworkflow" },
    })
    expect(error.cause).toBeInstanceOf(AggregateError)
    expect(error.cause.errors).toEqual([startError, stopError])
  })

  it("does not start and cleans up an OpenWorkflow worker for a pre-aborted signal", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    const controller = new AbortController()
    const reason = new DOMException("cancelled", "AbortError")
    controller.abort(reason)
    const start = vi.fn(async () => {})
    const stop = vi.fn(async () => {})
    openWorkflowMock.newWorker.mockReturnValueOnce({ options: undefined, start, stop })

    await expect(startOpenWorkflowWorker({ signal: controller.signal })).rejects.toBe(reason)
    expect(start).not.toHaveBeenCalled()
    expect(stop).toHaveBeenCalledOnce()
  })

  it("preserves an arbitrary abort reason while an OpenWorkflow worker starts", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    const controller = new AbortController()
    const reason = new Error("cancelled")
    const start = vi.fn(() => new Promise<void>(() => {}))
    const stop = vi.fn(async () => {})
    openWorkflowMock.newWorker.mockReturnValueOnce({ options: undefined, start, stop })

    const workerTask = startOpenWorkflowWorker({ signal: controller.signal })
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
    controller.abort(reason)

    await expect(workerTask).rejects.toBe(reason)
    expect(stop).toHaveBeenCalledOnce()
  })

  it("stops a partially started OpenWorkflow worker when startup is aborted", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    const controller = new AbortController()
    const reason = new DOMException("cancelled", "AbortError")
    const start = vi.fn(() => new Promise<void>(() => {}))
    const stop = vi.fn(async () => {})
    openWorkflowMock.newWorker.mockReturnValueOnce({ options: undefined, start, stop })

    const workerTask = startOpenWorkflowWorker({ signal: controller.signal })
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
    controller.abort(reason)

    await expect(workerTask).rejects.toBe(reason)
    expect(stop).toHaveBeenCalledOnce()
  })

  it("stops an OpenWorkflow worker again when startup succeeds after abort cleanup", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    const controller = new AbortController()
    const reason = new DOMException("cancelled", "AbortError")
    let finishStart: (() => void) | undefined
    const start = vi.fn(() => new Promise<void>((resolve) => { finishStart = resolve }))
    const stop = vi.fn(async () => {})
    openWorkflowMock.newWorker.mockReturnValueOnce({ options: undefined, start, stop })

    const workerTask = startOpenWorkflowWorker({ signal: controller.signal })
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
    controller.abort(reason)

    await expect(workerTask).rejects.toBe(reason)
    expect(stop).toHaveBeenCalledOnce()
    finishStart?.()
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(2))
  })

  it("owns OpenWorkflow worker listeners until a cached public stop fails", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    const controller = new AbortController()
    const addEventListener = vi.spyOn(controller.signal, "addEventListener")
    const removeEventListener = vi.spyOn(controller.signal, "removeEventListener")
    const processSignals = interceptProcessSignals()
    const cause = new Error("stop failed")
    const stop = vi.fn(async () => { throw cause })
    openWorkflowMock.newWorker.mockReturnValueOnce({
      options: undefined,
      start: vi.fn(async () => {}),
      stop,
    })

    const worker = await startOpenWorkflowWorker({
      signal: controller.signal,
    })

    expect(worker.start).toHaveBeenCalledOnce()
    expect(addEventListener).toHaveBeenCalledWith("abort", expect.any(Function), { once: true })

    const firstStop = worker.stop()
    const secondStop = worker.stop()

    expect(secondStop).toBe(firstStop)
    await expect(firstStop).rejects.toMatchObject({
      cause,
      code: "OPENWORKFLOW_WORKER_STOP_FAILED",
      details: { provider: "openworkflow" },
    })
    await expect(secondStop).rejects.toMatchObject({ cause })
    expect(stop).toHaveBeenCalledOnce()
    expect(removeEventListener).toHaveBeenCalledWith("abort", expect.any(Function))
    expect(processSignals.off).toHaveBeenCalledTimes(2)

    controller.abort()
    expect(stop).toHaveBeenCalledOnce()
  })

  it("reports abort-triggered OpenWorkflow worker stop failures after removing listeners", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    const cause = new Error("stop failed")
    const stop = vi.fn(async () => { throw cause })
    openWorkflowMock.newWorker.mockReturnValueOnce({
      options: undefined,
      start: vi.fn(async () => {}),
      stop,
    })
    const controller = new AbortController()
    const removeEventListener = vi.spyOn(controller.signal, "removeEventListener")
    const processSignals = interceptProcessSignals()
    const onError = vi.fn()

    await startOpenWorkflowWorker({ onError, signal: controller.signal })
    const sigint = processSignals.listeners.get("SIGINT")
    const sigterm = processSignals.listeners.get("SIGTERM")

    controller.abort()

    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({
        cause,
        code: "OPENWORKFLOW_WORKER_STOP_FAILED",
        details: { provider: "openworkflow" },
      }))
    })
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(ViteHubError)
    expect(stop).toHaveBeenCalledOnce()
    expect(removeEventListener).toHaveBeenCalledWith("abort", expect.any(Function))
    expect(processSignals.off).toHaveBeenCalledWith("SIGINT", sigint)
    expect(processSignals.off).toHaveBeenCalledWith("SIGTERM", sigterm)
    expect(processSignals.on).toHaveBeenCalledTimes(2)
  })

  it("reports process-triggered OpenWorkflow worker stop failures without returning a promise to the host", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    const cause = new Error("stop failed")
    const stop = vi.fn(async () => { throw cause })
    openWorkflowMock.newWorker.mockReturnValueOnce({
      options: undefined,
      start: vi.fn(async () => {}),
      stop,
    })
    const processSignals = interceptProcessSignals()
    const onError = vi.fn()

    const worker = await startOpenWorkflowWorker({ onError })
    const sigint = processSignals.listeners.get("SIGINT")
    expect(sigint).toBeDefined()

    const returned = sigint?.()

    expect(returned).toBeUndefined()
    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({
        cause,
        code: "OPENWORKFLOW_WORKER_STOP_FAILED",
      }))
    })
    await expect(worker.stop()).rejects.toMatchObject({
      cause,
      code: "OPENWORKFLOW_WORKER_STOP_FAILED",
    })
    expect(stop).toHaveBeenCalledOnce()
    expect(processSignals.off).toHaveBeenCalledTimes(2)
  })

  it("registers only the registry definitions in OpenWorkflow workers", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    setWorkflowRuntimeRegistry({ discovered: async () => ({ default: { run: async () => "discovered" } }) })
    createWorkflow("inline-worker", async () => ({ ok: true }))

    await createOpenWorkflowWorker()

    expect([...openWorkflowMock.definitions.keys()]).toEqual(["discovered"])
  })

  it("ignores OpenWorkflow definitions whose handler is inherited", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    const inherited = Object.create({ handler: async () => "inherited" })
    setWorkflowRuntimeRegistry({
      inherited: async () => inherited,
    })

    await createOpenWorkflowWorker()

    expect(openWorkflowMock.definitions.has("inherited")).toBe(false)
  })

  it("registers exported inline handles under discovered names in OpenWorkflow workers", async () => {
    setWorkflowRuntimeConfig({
      postgres: { url: "postgres://localhost/vitehub" },
      driver: "openworkflow",
    })
    setWorkflowRuntimeRegistry({
      "server/workflows/chat": async () => {
        const workflow = createWorkflow("legacy-chat-name", async () => ({ ok: true }))
        return { workflow }
      },
    })

    await createOpenWorkflowWorker()

    expect(openWorkflowMock.definitions.has("server/workflows/chat")).toBe(true)
    expect(openWorkflowMock.definitions.has("legacy-chat-name")).toBe(false)
  })

  it("shares in-flight discovered workflow definition loads", async () => {
    let resolveDefinition: (() => void) | undefined
    const entry = vi.fn(async () => {
      await new Promise<void>(resolve => {
        resolveDefinition = resolve
      })
      return {
        default: { run: async ({ payload }: { payload: unknown }) => ({ payload }) },
      }
    })

    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({ welcome: entry })

    const firstRun = unwrap(useWorkflow("welcome").start({ message: "first" }, { id: "first" }))
    const secondRun = unwrap(useWorkflow("welcome").start({ message: "second" }, { id: "second" }))

    await vi.waitFor(() => {
      expect(resolveDefinition).toBeDefined()
    })
    resolveDefinition?.()

    await expect(firstRun).resolves.toMatchObject({ id: "first", status: "running" })
    await expect(secondRun).resolves.toMatchObject({ id: "second", status: "running" })
    expect(entry).toHaveBeenCalledTimes(1)
  })

  it("throws for missing definitions", async () => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({})

    await expect(useWorkflow("missing").start({})).rejects.toMatchObject({
      code: "WORKFLOW_DEFINITION_NOT_FOUND",
    })
  })

  it("does not recurse when an inline registry entry registers no definition", async () => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      missing: async () => await unwrap(useWorkflow("missing").start({})),
    } as never)

    await expect(useWorkflow("missing").start({})).rejects.toMatchObject({
      code: "WORKFLOW_DEFINITION_NOT_FOUND",
    })
  })

  it("returns nonblocking status while local workflow runs are pending", async () => {
    let resolveRun: ((value: { ok: boolean }) => void) | undefined
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({
        default: {
          run: () => new Promise(resolve => {
            resolveRun = resolve
          }),
        },
      }),
    })

    const run = await unwrap(useWorkflow("welcome").start({}))
    await expect(unwrap(getWorkflowRun("welcome", run.id))).resolves.toMatchObject({ status: "running" })

    resolveRun?.({ ok: true })

    await vi.waitFor(async () => {
      await expect(unwrap(getWorkflowRun("welcome", run.id))).resolves.toMatchObject({
        result: { ok: true },
        status: "completed",
      })
    })
    await expect(unwrap(getWorkflowRun("welcome", run.id))).resolves.toMatchObject({
      result: { ok: true },
      status: "completed",
    })
  })

  it("scopes local workflow runs by name", async () => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      one: async () => ({ default: { run: async () => "one" } }),
      two: async () => ({ default: { run: async () => "two" } }),
    })

    await unwrap(useWorkflow("one").start({}, { id: "shared" }))
    await unwrap(useWorkflow("two").start({}, { id: "shared" }))
    await vi.waitFor(async () => {
      expect(await unwrap(getWorkflowRun("one", "shared"))).toMatchObject({ result: "one", status: "completed" })
      expect(await unwrap(getWorkflowRun("two", "shared"))).toMatchObject({ result: "two", status: "completed" })
    })
  })

  it("runs Workflow DevKit entries durably and exposes run and step state", async () => {
    const createdAt = new Date("2026-07-15T10:00:00.000Z")
    const startedAt = new Date("2026-07-15T10:00:01.000Z")
    const completedAt = new Date("2026-07-15T10:00:02.000Z")
    let status = "pending"
    const run: VercelRun = {
      cancel: vi.fn(async () => {
        status = "cancelled"
      }),
      completedAt: Promise.resolve(completedAt),
      createdAt: Promise.resolve(createdAt),
      exists: Promise.resolve(true),
      returnValue: Promise.resolve({ ok: true }),
      runId: "wdk-1",
      startedAt: Promise.resolve(startedAt),
      get status() {
        return Promise.resolve(status)
      },
      workflowName: Promise.resolve("durable-welcome"),
    }
    const steps: VercelStep[] = [
      {
        attempt: 1,
        completedAt,
        error: JSON.stringify({ code: "TRANSCRIBE_FAILED", message: "Transcription failed." }),
        startedAt,
        status: "failed",
        stepId: "step-1",
        stepName: "transcribe",
      },
    ]
    const runtime: VercelWorkflowRuntime = {
      getRun: vi.fn(() => run),
      listEvents: vi.fn(async () => []),
      listSteps: vi.fn(async () => steps),
      resumeHook: vi.fn(async () => ({})),
      start: vi.fn(async () => run),
    }
    setVercelWorkflowRuntimeLoader(async () => runtime)
    const waitUntil = vi.fn()
    enterWorkflowRuntimeEvent({ waitUntil })
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry(vercelRegistry({
      welcome: async () => ({
        default: {
          run: async () => ({ inline: true }),
        },
      }),
      other: async () => ({
        default: { run: async () => ({ inline: true }) },
      }),
    }, { other: "durable-other", welcome: "durable-welcome" }))

    const pending = await unwrap(useWorkflow("welcome").start({ message: "hello" }))
    expect(pending).toMatchObject({ id: "wdk-1", provider: "vercel", status: "queued" })
    expect(waitUntil).not.toHaveBeenCalled()
    expect(runtime.start).toHaveBeenCalledWith({ workflowId: "durable-welcome" }, [{ payload: { message: "hello" } }])

    status = "completed"
    await expect(unwrap(getWorkflowRun("welcome", run.runId))).resolves.toMatchObject({
      completedAt,
      createdAt,
      id: "wdk-1",
      result: { ok: true },
      startedAt,
      status: "completed",
      steps: [{
        attempt: 1,
        error: { code: "TRANSCRIBE_FAILED", message: "Transcription failed." },
        id: "step-1",
        name: "transcribe",
        status: "failed",
      }],
    })

    await expect(unwrap(getWorkflowRun("other", run.runId))).resolves.toEqual({
      id: "wdk-1",
      provider: "vercel",
      status: "unknown",
    })
    await expect(unwrap(useWorkflow("other").cancel(run.runId))).resolves.toEqual({
      id: "wdk-1",
      provider: "vercel",
      status: "unknown",
    })
    expect(run.cancel).not.toHaveBeenCalled()

    status = "running"
    await expect(unwrap(useWorkflow("welcome").cancel(run.runId))).resolves.toMatchObject({
      status: "cancelled",
    })
    expect(run.cancel).toHaveBeenCalledTimes(1)
  })

  it("rejects caller-assigned ids for Workflow DevKit entries", async () => {
    setVercelWorkflowRuntimeLoader(async () => ({
      getRun: vi.fn(),
      listEvents: async () => [],
      listSteps: vi.fn(async () => []),
      resumeHook: vi.fn(),
      start: vi.fn(),
    }) as never)
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry(vercelRegistry({
      welcome: async () => ({
        default: { run: async () => "inline" },
      }),
    }, { welcome: "durable-welcome" }))

    expect(await useWorkflow("welcome").start({}, { id: "caller-id" })).toMatchObject([{
      code: "WORKFLOW_RUN_ID_UNSUPPORTED",
    }, undefined])
  })

  it.each([
    { runStatus: "suspended", stepStatus: "waiting" },
    { runStatus: "constructor", stepStatus: "constructor" },
    { runStatus: "__proto__", stepStatus: "__proto__" },
  ])("normalizes unrecognized Workflow DevKit states $runStatus and $stepStatus conservatively", async ({ runStatus, stepStatus }) => {
    const run: VercelRun = {
      cancel: vi.fn(),
      completedAt: Promise.resolve(undefined),
      createdAt: Promise.resolve(new Date()),
      exists: Promise.resolve(true),
      returnValue: Promise.resolve(undefined),
      runId: "wdk-unknown",
      startedAt: Promise.resolve(undefined),
      status: Promise.resolve(runStatus),
      workflowName: Promise.resolve("durable-welcome"),
    }
    setVercelWorkflowRuntimeLoader(async () => ({
      getRun: () => run,
      listEvents: async () => [],
      listSteps: async () => [{ attempt: 1, status: stepStatus, stepId: "step-unknown", stepName: "wait" }],
      resumeHook: vi.fn(),
      start: vi.fn(async () => run),
    }))
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry(vercelRegistry({
      welcome: async () => ({
        default: { run: async () => "inline" },
      }),
    }, { welcome: "durable-welcome" }))

    await expect(unwrap(getWorkflowRun("welcome", run.runId))).resolves.toMatchObject({
      status: "unknown",
      steps: [{ id: "step-unknown", status: "unknown" }],
    })
  })

  it("does not inspect unavailable properties on missing Workflow DevKit runs", async () => {
    const run = {
      exists: Promise.resolve(false),
      get workflowName(): Promise<string> {
        throw new Error("missing run has no workflow name")
      },
    } as VercelRun
    setVercelWorkflowRuntimeLoader(async () => ({
      getRun: () => run,
      listEvents: async () => [],
      listSteps: vi.fn(),
      resumeHook: vi.fn(),
      start: vi.fn(),
    }) as never)
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry(vercelRegistry({
      welcome: async () => ({ default: { run: async () => "inline" } }),
    }, { welcome: "durable-welcome" }))

    await expect(unwrap(getWorkflowRun("welcome", "missing"))).resolves.toEqual({ id: "missing", provider: "vercel", status: "unknown" })
    await expect(unwrap(useWorkflow("welcome").cancel("missing"))).resolves.toEqual({ id: "missing", provider: "vercel", status: "unknown" })
  })

  it("narrows malformed and hostile Vercel results at the provider boundary", async () => {
    const createRun = (overrides: Record<string, unknown> = {}) => ({
      cancel: vi.fn(),
      completedAt: Promise.resolve(undefined),
      createdAt: Promise.resolve(new Date()),
      exists: Promise.resolve(true),
      returnValue: Promise.resolve(undefined),
      runId: "wdk-malformed",
      startedAt: Promise.resolve(undefined),
      status: Promise.resolve("pending"),
      workflowName: Promise.resolve("durable-welcome"),
      ...overrides,
    }) as VercelRun
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry(vercelRegistry({
      welcome: async () => ({
        default: { run: async () => "inline" },
      }),
    }, { welcome: "durable-welcome" }))

    const invalidRuns: [Record<string, unknown>, string][] = [
      [{ exists: Promise.resolve("yes") }, "existence state"],
      [{ workflowName: Promise.resolve(42) }, "workflow name"],
      [{ status: Promise.resolve(42) }, "status"],
      [{ createdAt: Promise.resolve("today") }, "creation date"],
      [{ startedAt: Promise.resolve("today") }, "start date"],
      [{ completedAt: Promise.resolve("today") }, "completion date"],
    ]
    for (const [overrides, field] of invalidRuns) {
      setVercelWorkflowRuntimeLoader(async () => ({
        getRun: () => createRun(overrides),
        listEvents: async () => [],
        listSteps: async () => [],
        resumeHook: vi.fn(),
        start: vi.fn(),
      }))
      await expectInvalidProviderResult(getWorkflowRun("welcome", "wdk-malformed"), "get-run", field)
    }

    const step = {
      attempt: 1,
      status: "pending",
      stepId: "step-1",
      stepName: "transcribe",
    }
    const invalidSteps: [unknown, string][] = [
      [{ not: "an array" }, "step list"],
      [[null], "step"],
      [[{ ...step, attempt: "one" }], "step attempt"],
      [[{ ...step, stepId: 42 }], "step ID"],
      [[{ ...step, stepName: 42 }], "step name"],
      [[{ ...step, completedAt: "today" }], "step completion date"],
      [[{ ...step, startedAt: "today" }], "step start date"],
      [[{ ...step, status: 42 }], "status"],
    ]
    for (const [steps, field] of invalidSteps) {
      setVercelWorkflowRuntimeLoader(async () => ({
        getRun: () => createRun(),
        listEvents: async () => [],
        listSteps: async () => steps as never,
        resumeHook: vi.fn(),
        start: vi.fn(),
      }))
      await expectInvalidProviderResult(getWorkflowRun("welcome", "wdk-malformed"), "list-steps", field)
    }

    const stepCause = new Error("provider-secret:step-result")
    setVercelWorkflowRuntimeLoader(async () => ({
      getRun: () => createRun(),
      listEvents: async () => [],
      listSteps: async () => [new Proxy({}, { get: () => { throw stepCause } })] as never,
      resumeHook: vi.fn(),
      start: vi.fn(),
    }))
    await expectProviderFailure(getWorkflowRun("welcome", "wdk-malformed"), stepCause, {
      operation: "list-steps",
      provider: "vercel",
    })

    setVercelWorkflowRuntimeLoader(async () => ({
      getRun: vi.fn(),
      listEvents: async () => [],
      listSteps: vi.fn(),
      resumeHook: vi.fn(),
      start: async () => ({ runId: 42 }) as never,
    }))
    await expectInvalidProviderResult(useWorkflow("welcome").start({}), "start", "run ID")
  })

  it("reports a missing optional Vercel Workflow DevKit explicitly", async () => {
    setVercelWorkflowRuntimeLoader(async () => {
      throw new Error("Cannot find package 'workflow'")
    })
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry(vercelRegistry({
      welcome: async () => ({
        default: { run: async () => "inline" },
      }),
    }, { welcome: "durable-welcome" }))

    await expect(getWorkflowRun("welcome", "missing-sdk")).rejects.toMatchObject({
      code: "VERCEL_WORKFLOW_SDK_LOAD_FAILED",
      details: { provider: "vercel" },
    })
  })

  it("preserves custom and abort errors from the Vercel runtime loader", async () => {
    const custom = new ViteHubError("CUSTOM_RUNTIME_LOAD_FAILED", "Custom load failure.")
    const abort = new DOMException("cancelled", "AbortError")
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry(vercelRegistry({
      welcome: async () => ({
        default: { run: async () => "inline" },
      }),
    }, { welcome: "durable-welcome" }))

    setVercelWorkflowRuntimeLoader(async () => {
      throw custom
    })
    await expect(getWorkflowRun("welcome", "custom")).rejects.toBe(custom)

    setVercelWorkflowRuntimeLoader(async () => {
      throw abort
    })
    await expect(getWorkflowRun("welcome", "abort")).rejects.toBe(abort)
  })

  it("narrows every Vercel provider operation at the public boundary", async () => {
    const createRun = (cancel: () => Promise<void> = async () => {}) => ({
      cancel,
      completedAt: Promise.resolve(undefined),
      createdAt: Promise.resolve(new Date("2026-07-18T00:00:00.000Z")),
      exists: Promise.resolve(true),
      returnValue: Promise.resolve(undefined),
      runId: "wdk-provider-failure",
      startedAt: Promise.resolve(undefined),
      status: Promise.resolve("pending"),
      workflowName: Promise.resolve("durable-welcome"),
    } satisfies VercelRun)
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry(vercelRegistry({
      welcome: async () => ({
        default: { run: async () => "inline" },
      }),
    }, { welcome: "durable-welcome" }))

    const getRunCause = Object.assign(new Error("provider-secret:get-run"), { status: 502 })
    setVercelWorkflowRuntimeLoader(async () => ({
      getRun: () => { throw getRunCause },
      listEvents: async () => [],
      listSteps: vi.fn(),
      resumeHook: vi.fn(),
      start: vi.fn(),
    }) as never)
    await expectProviderFailure(getWorkflowRun("welcome", "private-run"), getRunCause, {
      operation: "get-run",
      provider: "vercel",
      status: 502,
    })

    const listCause = new Error("provider-secret:list-steps")
    setVercelWorkflowRuntimeLoader(async () => ({
      getRun: () => createRun(),
      listEvents: async () => [],
      listSteps: async () => { throw listCause },
      resumeHook: vi.fn(),
      start: vi.fn(),
    }))
    await expectProviderFailure(getWorkflowRun("welcome", "private-run"), listCause, {
      operation: "list-steps",
      provider: "vercel",
    })

    const startCause = new Error("provider-secret:start")
    setVercelWorkflowRuntimeLoader(async () => ({
      getRun: vi.fn(),
      listEvents: async () => [],
      listSteps: vi.fn(),
      resumeHook: vi.fn(),
      start: async () => { throw startCause },
    }) as never)
    await expectProviderFailure(useWorkflow("welcome").start({}), startCause, {
      operation: "start",
      provider: "vercel",
    })

    const cancelCause = new Error("provider-secret:cancel")
    setVercelWorkflowRuntimeLoader(async () => ({
      getRun: () => createRun(async () => { throw cancelCause }),
      listEvents: async () => [],
      listSteps: async () => [],
      resumeHook: vi.fn(),
      start: vi.fn(),
    }))
    await expectProviderFailure(useWorkflow("welcome").cancel("private-run"), cancelCause, {
      operation: "cancel",
      provider: "vercel",
    })
  })

  it("narrows every Cloudflare provider operation at the public boundary", async () => {
    setWorkflowRuntimeConfig({ binding: "WORKFLOW_CUSTOM", driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })
    const enterBinding = (binding: unknown) => enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: { WORKFLOW_CUSTOM: binding } } } },
    })

    const getCause = new Error("provider-secret:get")
    enterBinding({ createBatch: vi.fn(), get: async () => { throw getCause } })
    await expectProviderFailure(getWorkflowRun("welcome", "private-run"), getCause, {
      operation: "get",
      provider: "cloudflare",
    })

    const statusCause = new Error("provider-secret:status")
    enterBinding({
      createBatch: vi.fn(),
      get: async () => ({ id: "private-run", status: async () => { throw statusCause } }),
    })
    await expectProviderFailure(getWorkflowRun("welcome", "private-run"), statusCause, {
      operation: "status",
      provider: "cloudflare",
    })

    const createCause = new Error("provider-secret:create")
    enterBinding({ createBatch: async () => { throw createCause }, get: vi.fn() })
    await expectProviderFailure(useWorkflow("welcome").start({}), createCause, {
      acknowledgement: "unknown",
      operation: "create",
      provider: "cloudflare",
    })
  })

  it("rejects malformed Cloudflare workflow acknowledgements", async () => {
    const createBatch = vi.fn(async () => [{}])
    setWorkflowRuntimeConfig({ binding: "WORKFLOW_CUSTOM", driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: { WORKFLOW_CUSTOM: {
        createBatch,
        get: vi.fn(),
      } } } } },
    })

    const [error] = await useWorkflow("welcome").start({}, { id: "welcome-1" })

    expect(error).toMatchObject({
      code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
      data: { acknowledgement: "unknown", operation: "create", provider: "cloudflare", reason: "Cloudflare Workflow provider returned an invalid workflow instance." },
    })
    expect(createBatch).toHaveBeenCalledTimes(2)
  })

  it("rejects Cloudflare workflow acknowledgements for a different run", async () => {
    const createBatch = vi.fn(async () => [{ id: "other-run" }])
    setWorkflowRuntimeConfig({ binding: "WORKFLOW_CUSTOM", driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: { WORKFLOW_CUSTOM: {
        createBatch,
        get: vi.fn(),
      } } } } },
    })

    const [error] = await useWorkflow("welcome").start({}, { id: "welcome-1" })

    expect(error).toMatchObject({
      code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
      data: { acknowledgement: "unknown", operation: "create", provider: "cloudflare", reason: "Cloudflare Workflow provider returned an invalid workflow instance." },
    })
    expect(createBatch).toHaveBeenCalledTimes(2)
    expect(createBatch).toHaveBeenCalledWith([{ id: "welcome-1", params: {} }])
  })

  it("ignores inherited Cloudflare status and output fields", async () => {
    const serialized = await serializeResponse(new Response("forged"))
    const metadata = Object.create({
      output: serialized,
      status: "complete",
    })
    setWorkflowRuntimeConfig({ binding: "WORKFLOW_CUSTOM", driver: "cloudflare" })
    setWorkflowRuntimeRegistry({ welcome: async () => ({ default: { run: async () => ({ ok: true }) } }) })
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: { WORKFLOW_CUSTOM: {
        createBatch: vi.fn(),
        get: async () => ({ id: "run", status: async () => metadata }),
      } } } } },
    })

    const run = await unwrap(getWorkflowRun("welcome", "run"))

    expect(run).toMatchObject({ id: "run", provider: "cloudflare", status: "unknown" })
    expect(run.result).toBeUndefined()
  })

  it("ignores inherited Cloudflare environment members as bindings", async () => {
    setWorkflowRuntimeConfig({ binding: "toString", driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      inherited: async () => ({ default: { run: async () => "inline" } }),
    })
    enterWorkflowRuntimeEvent({ req: { runtime: { cloudflare: { env: {} } } } })

    await expect(unwrap(getWorkflowRun("inherited", "run"))).resolves.toEqual({
      id: "run",
      name: "inherited",
      provider: "cloudflare",
      status: "unknown",
    })
  })

  it("honors custom bindings for user Workflows with recovery-like names", async () => {
    const name = "vitehub-agent-invocation-recovery-user-defined"
    const createBatch = vi.fn(async () => [{ id: "custom-run", status: async () => "queued" }])
    const get = vi.fn(async () => ({ id: "custom-run", status: async () => "complete" }))
    const generatedGet = vi.fn(async () => ({ id: "generated-run", status: async () => "failed" }))
    setWorkflowRuntimeConfig({ binding: "WORKFLOW_CUSTOM", driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      [name]: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: {
        [getCloudflareWorkflowBindingName(name)]: { createBatch: vi.fn(), get: generatedGet },
        WORKFLOW_CUSTOM: { createBatch, get },
      } } } },
    })

    await expect(unwrap(useWorkflow(name).start({}, { id: "custom-run" }))).resolves.toMatchObject({ id: "custom-run" })
    await expect(unwrap(getWorkflowRun(name, "custom-run"))).resolves.toMatchObject({ id: "custom-run", status: "completed" })
    expect(createBatch).toHaveBeenCalledOnce()
    expect(get).toHaveBeenCalledOnce()
    expect(generatedGet).not.toHaveBeenCalled()
  })

  it("inspects Cloudflare runs without evaluating their handler modules", async () => {
    const name = "vitehub-agent-invocation-recovery-welcome"
    const load = vi.fn(async () => { throw new Error("module startup failed") })
    Object.assign(load, { internalAgentInvocationRecovery: true as const })
    const status = vi.fn(async () => "complete")
    const generatedGet = vi.fn(async () => ({ id: "recovery-run", status }))
    setWorkflowRuntimeConfig({ binding: "WORKFLOW_CUSTOM", driver: "cloudflare" })
    setWorkflowRuntimeRegistry({ [name]: load })
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: {
        [getCloudflareWorkflowBindingName(name)]: {
          createBatch: vi.fn(),
          get: generatedGet,
        },
        WORKFLOW_CUSTOM: { createBatch: vi.fn(), get: vi.fn(async () => ({ id: "custom-run", status })) },
      } } } },
    })

    await expect(unwrap(getWorkflowRun(name, "recovery-run"))).resolves.toMatchObject({
      id: "recovery-run",
      provider: "cloudflare",
      status: "completed",
    })
    expect(load).not.toHaveBeenCalled()
    expect(generatedGet).toHaveBeenCalledOnce()
  })

  it("starts generated Cloudflare Agent Invocation recovery through its generated binding", async () => {
    const name = "vitehub-agent-invocation-recovery-welcome"
    const generatedCreateBatch = vi.fn(async () => [{ id: "recovery-run", status: async () => "queued" }])
    const customCreateBatch = vi.fn(async () => [{ id: "custom-run", status: async () => "queued" }])
    setWorkflowRuntimeConfig({ binding: "WORKFLOW_CUSTOM", driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      [name]: Object.assign(async () => ({
        internalAgentInvocationRecovery: true as const,
        run: async () => ({ ok: true }),
      }), { internalAgentInvocationRecovery: true as const }),
    })
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: {
        [getCloudflareWorkflowBindingName(name)]: { createBatch: generatedCreateBatch, get: vi.fn() },
        WORKFLOW_CUSTOM: { createBatch: customCreateBatch, get: vi.fn() },
      } } } },
    })

    await expect(unwrap(useWorkflow(name).start({}, { id: "recovery-run" }))).resolves.toMatchObject({ id: "recovery-run" })
    expect(generatedCreateBatch).toHaveBeenCalledOnce()
    expect(customCreateBatch).not.toHaveBeenCalled()
  })

  it("keeps an acknowledged Cloudflare start queued when status inspection is unavailable", async () => {
    const status = vi.fn(async () => { throw new Error("status unavailable") })
    setWorkflowRuntimeConfig({ binding: "WORKFLOW_CUSTOM", driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: { WORKFLOW_CUSTOM: {
        createBatch: async () => [{ id: "accepted-run", status }],
        get: vi.fn(),
      } } } } },
    })

    await expect(unwrap(useWorkflow("welcome").start({}, { id: "accepted-run" }))).resolves.toMatchObject({
      id: "accepted-run",
      provider: "cloudflare",
      status: "queued",
    })
    expect(status).not.toHaveBeenCalled()
  })

  it("omits unsafe workflow names from public errors", async () => {
    const unsafeName = "https://provider.example/private?token=provider-secret"
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({})

    const missing = await unwrap(useWorkflow(unsafeName).start({})).catch(error => error)
    expect(JSON.parse(JSON.stringify(missing))).toEqual({
      code: "WORKFLOW_DEFINITION_NOT_FOUND",
      message: "Workflow definition was not found.",
      name: "ViteHubError",
    })
  })

  it("rejects invalid workflow module shapes as missing definitions", async () => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ named: { handler: async () => ({ ok: true }) } }) as never,
    })

    await expect(useWorkflow("welcome").start({})).rejects.toMatchObject({
      code: "WORKFLOW_DEFINITION_NOT_FOUND",
    })
  })

  it("validates Cloudflare workflow names before binding dispatch", async () => {
    const createBatch = vi.fn()
    setWorkflowRuntimeConfig({ binding: "WORKFLOW_CUSTOM", driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })
    enterWorkflowRuntimeEvent({
      req: {
        runtime: {
          cloudflare: {
            env: {
              WORKFLOW_CUSTOM: { createBatch, get: vi.fn() },
            },
          },
        },
      },
    })

    await expect(useWorkflow("welcom").start({}, { id: "typo" })).rejects.toMatchObject({
      code: "WORKFLOW_DEFINITION_NOT_FOUND",
    })
    expect(createBatch).not.toHaveBeenCalled()
  })

  it("returns unknown when inline Vercel run state is unavailable", async () => {
    setWorkflowRuntimeConfig({ driver: "vercel" })

    await expect(unwrap(getWorkflowRun("welcome", "missing"))).resolves.toMatchObject({
      provider: "vercel",
      status: "unknown",
    })
  })

  it("records synchronous workflow handler failures", async () => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({
        default: {
          run: () => {
            throw new Error("invalid payload")
          },
        },
      }),
    })

    const run = await unwrap(useWorkflow("welcome").start({}, { id: "sync-failure" }))
    expect(run.id).toBe("sync-failure")

    await vi.waitFor(async () => {
      await expect(unwrap(getWorkflowRun("welcome", "sync-failure"))).resolves.toMatchObject({
        status: "failed",
      })
    })
  })

  it("uses waitUntil for deferred workflow dispatch", async () => {
    const waitUntil = vi.fn()
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })
    enterWorkflowRuntimeEvent({ waitUntil })

    expect(useWorkflow("welcome").defer({}, { id: "deferred-1" })).toBeUndefined()

    expect(waitUntil).toHaveBeenCalledTimes(1)
    await waitUntil.mock.calls[0]?.[0]
    expect(waitUntil).toHaveBeenCalledTimes(2)
    await waitUntil.mock.calls[1]?.[0]
    await expect(unwrap(getWorkflowRun("welcome", "deferred-1"))).resolves.toMatchObject({ status: "completed" })
  })

  it("logs a deferred start that fails and does not reject", async () => {
    const waitUntil = vi.fn()
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({})
    enterWorkflowRuntimeEvent({ waitUntil })

    try {
      useWorkflow("missing").defer({})
      createWorkflow("missing").defer()
      await Promise.all(waitUntil.mock.calls.map(([promise]) => promise))

      expect(waitUntil).toHaveBeenCalledTimes(2)
      expect(log).toHaveBeenCalledTimes(2)
      expect(log).toHaveBeenCalledWith("[vitehub] Deferred Workflow start failed for \"missing\"", expect.objectContaining({ code: "WORKFLOW_DEFINITION_NOT_FOUND" }))
    }
    finally {
      log.mockRestore()
    }
  })

  it("uses request waitUntil for deferred Cloudflare workflow dispatch", async () => {
    const createBatch = vi.fn(async ([{ id }]: Array<{ id: string }>) => [{
      id: id!,
      status: vi.fn(async () => ({ status: "queued" })),
    }])
    const waitUntil = vi.fn()

    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })
    enterWorkflowRuntimeEvent({
      req: {
        runtime: {
          cloudflare: {
            env: {
              [getCloudflareWorkflowBindingName("welcome")]: { createBatch, get: vi.fn() },
            },
          },
        },
        waitUntil,
      },
    })

    useWorkflow("welcome").defer({ email: "ava@example.com" }, { id: "welcome-1" })

    expect(waitUntil).toHaveBeenCalledTimes(1)
    await waitUntil.mock.calls[0]?.[0]
    expect(createBatch).toHaveBeenCalledWith([{
      id: "welcome-1",
      params: { email: "ava@example.com" },
    }])
  })

  it("recovers Cloudflare runs after a lost creation acknowledgement", async () => {
    const instance = { id: "welcome-1", status: vi.fn(async () => ({ status: "queued" })) }
    const createBatch = vi.fn()
      .mockRejectedValueOnce(new Error("connection closed"))
      .mockResolvedValueOnce([])
    const get = vi.fn(async () => instance)
    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })
    enterWorkflowRuntimeEvent({
      req: {
        runtime: {
          cloudflare: {
            env: { [getCloudflareWorkflowBindingName("welcome")]: { createBatch, get } },
          },
        },
      },
    })

    await expect(unwrap(useWorkflow("welcome").start({}, { id: "welcome-1" }))).resolves.toMatchObject({
      id: "welcome-1",
      status: "queued",
    })
    expect(createBatch).toHaveBeenCalledTimes(2)
    expect(get).toHaveBeenCalledWith("welcome-1")
  })

  it("preserves a lost Cloudflare acknowledgement when the retry is rejected", async () => {
    const lostAcknowledgement = new Error("connection closed")
    const retryFailure = Object.assign(new Error("already exists"), { status: 409 })
    const createBatch = vi.fn()
      .mockRejectedValueOnce(lostAcknowledgement)
      .mockRejectedValueOnce(retryFailure)
    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: {
        [getCloudflareWorkflowBindingName("welcome")]: { createBatch, get: vi.fn() },
      } } } },
    })

    await expectProviderFailure(useWorkflow("welcome").start({}, { id: "welcome-1" }), lostAcknowledgement, {
      acknowledgement: "unknown",
      operation: "create",
      provider: "cloudflare",
    })
    expect(createBatch).toHaveBeenCalledTimes(2)
  })

  it.each([
    { acknowledgement: "rejected", message: "(instance.already_exists) Workflow instance already exists" },
    { acknowledgement: "rejected", message: "Workflow instance has invalid id" },
    { acknowledgement: "unknown", message: "Network connection lost." },
  ] as const)("reports a Cloudflare create that fails with \"$message\" as $acknowledgement", async ({ acknowledgement, message }) => {
    const cause = new Error(message)
    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    setWorkflowRuntimeRegistry({
      welcome: async () => ({ default: { run: async () => ({ ok: true }) } }),
    })
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: {
        [getCloudflareWorkflowBindingName("welcome")]: { createBatch: async () => { throw cause }, get: vi.fn() },
      } } } },
    })

    await expectProviderFailure(useWorkflow("welcome").start({}, { id: "welcome-1" }), cause, {
      acknowledgement,
      operation: "create",
      provider: "cloudflare",
      reason: `Error: ${message}`,
    })
  })

  async function readCloudflareState(providerStatus: string) {
    setWorkflowRuntimeConfig({ binding: "WORKFLOW_CUSTOM", driver: "cloudflare" })
    enterWorkflowRuntimeEvent({
      env: {
        WORKFLOW_CUSTOM: { get: async () => ({ status: async () => ({ status: providerStatus }) }) },
      },
    })
    return await unwrap(getWorkflowRun("welcome", "state-run"))
  }

  it.each([
    { providerStatus: "suspended", status: "unknown" },
    { providerStatus: "COMPLETE", status: "completed" },
  ])("normalizes Cloudflare state $providerStatus to $status", async ({ providerStatus, status }) => {
    await expect(readCloudflareState(providerStatus)).resolves.toMatchObject({ status })
  })

  it.each(["constructor", "__proto__"])("normalizes Cloudflare state %s to unknown", async (providerStatus) => {
    await expect(readCloudflareState(providerStatus)).resolves.toMatchObject({ status: "unknown" })
  })

  it.each([
    { providerStatus: "waiting", status: "waiting" },
    { providerStatus: "waitingForPause", status: "running" },
    { providerStatus: "paused", status: "paused" },
    { providerStatus: "terminated", status: "cancelled" },
    { providerStatus: "errored", status: "failed" },
  ])("reports a Cloudflare $providerStatus instance as $status", async ({ providerStatus, status }) => {
    const get = vi.fn(async (id: string) => ({
      id,
      status: vi.fn(async () => ({ status: providerStatus })),
    }))

    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    enterWorkflowRuntimeEvent({
      req: {
        runtime: {
          cloudflare: {
            env: {
              [getCloudflareWorkflowBindingName("welcome")]: { createBatch: vi.fn(), get },
            },
          },
        },
      },
    })

    await expect(unwrap(getWorkflowRun("welcome", "state-1"))).resolves.toMatchObject({
      metadata: { status: providerStatus },
      provider: "cloudflare",
      status,
    })
  })

  it.each([
    { label: "deployed", message: "instance.not_found" },
    { label: "local", message: "(instance.not_found) Instance does not exist" },
  ])("reports an unknown Cloudflare instance id as unknown ($label)", async ({ message }) => {
    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    enterWorkflowRuntimeEvent({
      req: { runtime: { cloudflare: { env: {
        [getCloudflareWorkflowBindingName("welcome")]: { createBatch: vi.fn(), get: async () => { throw new Error(message) } },
      } } } },
    })

    await expect(unwrap(getWorkflowRun("welcome", "missing-1"))).resolves.toEqual({
      id: "missing-1",
      provider: "cloudflare",
      status: "unknown",
    })
  })
})

describe("Workflow input dispatch", () => {
  it("does not dispatch when the definition is missing", async () => {
    const onDispatch = vi.fn()
    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    enterWorkflowRuntimeEvent({ onDispatch })
    await expect(useWorkflow("missing-input-owner").start()).rejects.toMatchObject({ code: "WORKFLOW_DEFINITION_NOT_FOUND" })
    expect(onDispatch).not.toHaveBeenCalled()
  })

  it("ignores inherited runtime observer callbacks", async () => {
    const onDispatch = vi.fn()
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    enterWorkflowRuntimeEvent(Object.create({ onDispatch }))
    const workflow = durableOpenWorkflow("inherited-observer", async () => "done")

    await expect(unwrap(workflow.start())).resolves.toMatchObject({ status: "queued" })
    expect(onDispatch).not.toHaveBeenCalled()
  })

  it("dispatches once before Cloudflare submission, including retries", async () => {
    const calls: string[] = []
    const onDispatch = vi.fn(() => { calls.push("dispatch") })
    const createBatch = vi.fn(async () => {
      calls.push("createBatch")
      throw new Error("acknowledgement lost")
    })
    setWorkflowRuntimeConfig({ driver: "cloudflare", binding: "INPUT_OWNER" })
    enterWorkflowRuntimeEvent({ onDispatch, env: { INPUT_OWNER: { createBatch } } })
    const workflow = createWorkflow("input-owner", async () => "done")
    expect(await workflow.start()).toMatchObject([{ code: "WORKFLOW_PROVIDER_OPERATION_FAILED" }, undefined])
    expect(calls).toEqual(["dispatch", "createBatch", "createBatch"])
  })

  it.each([false, true])("dispatches only after OpenWorkflow connects: failure=%s", async (fails) => {
    const onDispatch = vi.fn(() => {
      expect(openWorkflowMock.sqliteConnect).toHaveBeenCalledOnce()
      expect(openWorkflowMock.runOptions).toHaveLength(0)
    })
    if (fails) openWorkflowMock.sqliteConnect.mockImplementationOnce(() => { throw new Error("database unavailable") })
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    enterWorkflowRuntimeEvent({ onDispatch })
    const workflow = durableOpenWorkflow("input-owner", async () => "done")
    if (fails) expect(await workflow.start()).toMatchObject([{ code: "WORKFLOW_PROVIDER_OPERATION_FAILED" }, undefined])
    else await expect(unwrap(workflow.start())).resolves.toMatchObject({ status: "queued" })
    expect(onDispatch).toHaveBeenCalledTimes(fails ? 0 : 1)
  })

  it.each([false, true])("dispatches only after Vercel runtime loading: failure=%s", async (fails) => {
    const onDispatch = vi.fn()
    const start = vi.fn(async () => {
      expect(onDispatch).toHaveBeenCalledOnce()
      throw new Error("acknowledgement lost")
    })
    setVercelWorkflowRuntimeLoader(async () => {
      expect(onDispatch).not.toHaveBeenCalled()
      if (fails) throw new Error("runtime unavailable")
      return { start, getRun: vi.fn(), listEvents: vi.fn(), listSteps: vi.fn(), resumeHook: vi.fn() }
    })
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry(vercelRegistry({
      "input-owner": async () => ({ default: { run: async () => "done" } }),
    }, { "input-owner": "durable-input-owner" }))
    enterWorkflowRuntimeEvent({ onDispatch })
    if (fails) await expect(useWorkflow("input-owner").start()).rejects.toMatchObject({ code: "VERCEL_WORKFLOW_SDK_LOAD_FAILED" })
    else expect(await useWorkflow("input-owner").start()).toMatchObject([{ code: "WORKFLOW_PROVIDER_OPERATION_FAILED" }, undefined])
    expect(start).toHaveBeenCalledTimes(fails ? 0 : 1)
    expect(onDispatch).toHaveBeenCalledTimes(fails ? 0 : 1)
  })

  it("dispatches before the inline fallback can execute", async () => {
    const onDispatch = vi.fn()
    setWorkflowRuntimeConfig({ driver: "vercel" })
    enterWorkflowRuntimeEvent({ onDispatch })
    const handler = vi.fn(async () => {
      expect(onDispatch).toHaveBeenCalledOnce()
      return "done"
    })
    await expect(unwrap(createWorkflow("inline-input-owner", handler).start())).resolves.toMatchObject({ status: "running" })
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce())
    expect(onDispatch).toHaveBeenCalledOnce()
  })
})
