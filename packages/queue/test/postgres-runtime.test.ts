import postgres from "postgres"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { closePostgresQueues, createPostgresQueueRuntimeClient, startPostgresQueue } from "../src/internal/runtime/postgres-client.ts"
import { setQueueRuntimeConfig, setQueueRuntimeRegistry } from "../src/internal/runtime/state.ts"
import { createPostgresQueueEngine } from "../src/drivers/postgres.ts"
import { loadQueueClient, namedQueueHandle } from "../src/runtime/client.ts"
import { deferred } from "./support/deferred.ts"

import type { PostgresQueueEngine } from "../src/drivers/postgres.ts"

vi.mock("../src/drivers/postgres.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/drivers/postgres.ts")>()
  return { ...actual, createPostgresQueueEngine: vi.fn(actual.createPostgresQueueEngine) }
})

const actual = await vi.importActual<typeof import("../src/drivers/postgres.ts")>("../src/drivers/postgres.ts")
const created: PostgresQueueEngine[] = []

beforeEach(() => {
  vi.stubEnv("QUEUE_POSTGRES_URL", "postgres://localhost/queue?application_name=before")
  vi.mocked(createPostgresQueueEngine).mockImplementation((options) => {
    const engine = actual.createPostgresQueueEngine(options)
    vi.spyOn(engine, "start").mockResolvedValue()
    vi.spyOn(engine, "enqueue").mockResolvedValue(["message"])
    created.push(engine)
    return engine
  })
})

afterEach(async () => {
  await closePostgresQueues()
  setQueueRuntimeConfig(undefined)
  setQueueRuntimeRegistry(undefined)
  created.length = 0
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it("rejects a connection replacement from a send whose Definition finishes loading during shutdown", async () => {
  const definition = deferred()
  const loading = deferred()
  const drain = deferred()
  const draining = deferred()
  const config = { driver: "postgres" } as const
  let holdDefinition = false
  setQueueRuntimeRegistry({ jobs: async () => {
    if (holdDefinition) { loading.resolve(); await definition.promise }
    return { run() {} }
  } })
  setQueueRuntimeConfig(config, createPostgresQueueRuntimeClient)
  startPostgresQueue(config)
  const held = await loadQueueClient("jobs")
  holdDefinition = true
  const engine = created[0]!
  const close = engine.close.bind(engine)
  vi.spyOn(engine, "close").mockImplementation(async () => { draining.resolve(); await drain.promise; await close() })
  const send = namedQueueHandle("jobs").send("late")
  await loading.promise
  const shutdown = closePostgresQueues()
  await draining.promise
  try {
    vi.stubEnv("QUEUE_POSTGRES_URL", "postgres://localhost/queue?application_name=after")
    definition.resolve()
    expect((await send)[0]).toMatchObject({ code: "QUEUE_PROVIDER_FAILED", cause: { code: "QUEUE_POSTGRES_CLOSING" } })
    expect((await held.sendBatch([{ payload: "late" }]))[0]).toMatchObject({ cause: { code: "QUEUE_POSTGRES_CLOSING" } })
    await expect(createPostgresQueueRuntimeClient({ ...config, database: "other", queue: "jobs" }))
      .rejects.toMatchObject({ code: "QUEUE_POSTGRES_CLOSING" })
    expect(created).toHaveLength(1)
  }
  finally {
    definition.resolve()
    drain.resolve()
    await shutdown
  }
  await closePostgresQueues()
  expect(engine.close).toHaveBeenCalledTimes(1)
})

it("does not publish a connection whose resolution was pending when shutdown began", async () => {
  const resolving = deferred()
  const connection = deferred()
  const replacement = postgres("postgres://localhost/queue")
  const config = { database: "default", driver: "postgres" } as const
  startPostgresQueue(config, async () => { resolving.resolve(); await connection.promise; return { default: { db: { $client: replacement } } } })
  await createPostgresQueueRuntimeClient({ ...config, queue: "jobs" })
  vi.stubEnv("QUEUE_POSTGRES_URL", "")
  const pending = createPostgresQueueRuntimeClient({ ...config, queue: "jobs" })
  await resolving.promise
  const result = expect(pending).rejects.toMatchObject({ code: "QUEUE_POSTGRES_CLOSING" })
  const shutdown = closePostgresQueues()
  connection.resolve()
  try {
    await result
  }
  finally {
    await shutdown
    await replacement.end()
  }
  expect(created).toHaveLength(1)
})

it.each([
  { started: true, workers: undefined },
  { started: true, workers: "true" },
  { started: false, workers: "false" },
  { started: false, workers: " FALSE " },
])("starts the workers with QUEUE_WORKERS=$workers: $started", async ({ started, workers }) => {
  vi.stubEnv("QUEUE_WORKERS", workers)
  const info = vi.spyOn(console, "info").mockImplementation(() => {})
  const config = { driver: "postgres" } as const
  setQueueRuntimeRegistry({ jobs: async () => ({ run() {} }) })
  setQueueRuntimeConfig(config, createPostgresQueueRuntimeClient)
  startPostgresQueue(config)
  await createPostgresQueueRuntimeClient({ ...config, queue: "jobs" })
  expect(created).toHaveLength(1)
  expect(created[0]!.start).toHaveBeenCalledTimes(started ? 1 : 0)
  expect(info).toHaveBeenCalledWith(expect.stringContaining(started ? "Every instance of the app takes jobs from it." : "with workers: false"))
  expect((await namedQueueHandle("jobs").send("sent"))[0]).toBeUndefined()
  expect(created[0]!.enqueue).toHaveBeenCalledWith("jobs", [expect.objectContaining({ payload: "sent" })], undefined)
})

it("fails at start on a QUEUE_WORKERS that is not true or false", () => {
  vi.stubEnv("QUEUE_WORKERS", "no")
  expect(() => startPostgresQueue({ driver: "postgres" })).toThrow(expect.objectContaining({ code: "QUEUE_WORKERS_INVALID" }))
  expect(created).toHaveLength(0)
})

it("resolves concurrent steady-state sends in parallel without serializing", async () => {
  vi.stubEnv("QUEUE_POSTGRES_URL", "")
  const dbClient = postgres("postgres://localhost/queue")
  let active = 0
  let maxActive = 0
  const release = deferred()
  let waitForConcurrency = false
  const config = { database: "default", driver: "postgres" } as const
  startPostgresQueue(config, async () => {
    active++
    maxActive = Math.max(maxActive, active)
    if (waitForConcurrency) {
      if (active >= 5) release.resolve()
      await release.promise
    }
    active--
    return { default: { db: { $client: dbClient } } }
  }, false)

  try {
    const client = await createPostgresQueueRuntimeClient({ ...config, queue: "jobs" })
    expect(created).toHaveLength(1)

    waitForConcurrency = true
    const results = await Promise.all(Array.from({ length: 5 }, (_, index) => client.send({ index })))
    expect(maxActive).toBe(5)
    for (const [error] of results) expect(error).toBeUndefined()
    expect(created).toHaveLength(1)
  }
  finally {
    release.resolve()
    await closePostgresQueues()
    await dbClient.end()
  }
})

it.each(["swap", "reuse"])("ignores a stale connection after a newer %s", async (mode) => {
  vi.stubEnv("QUEUE_POSTGRES_URL", "")
  const clientA = postgres("postgres://localhost/queue?application_name=a")
  const clientB = postgres("postgres://localhost/queue?application_name=b")
  const slowStarted = deferred()
  const releaseSlow = deferred()
  let currentClient = clientA
  let holdNext = false
  const config = { database: "default", driver: "postgres" } as const

  startPostgresQueue(config, async () => {
    const captured = currentClient
    if (holdNext) {
      holdNext = false
      slowStarted.resolve()
      await releaseSlow.promise
    }
    return { default: { db: { $client: captured } } }
  }, false)

  try {
    const client = await createPostgresQueueRuntimeClient({ ...config, queue: "jobs" })
    expect(created).toHaveLength(1)

    if (mode === "reuse") currentClient = clientB
    const expectedEngines = mode === "reuse" ? 1 : 2
    holdNext = true
    const staleSend = client.send({ from: "stale" })
    await slowStarted.promise

    currentClient = mode === "reuse" ? clientA : clientB
    const [freshError] = await client.send({ from: "fresh" })
    expect(freshError).toBeUndefined()
    expect(created).toHaveLength(expectedEngines)

    releaseSlow.resolve()
    const [staleError] = await staleSend
    expect(staleError).toBeUndefined()
    expect(created).toHaveLength(expectedEngines)
  }
  finally {
    releaseSlow.resolve()
    await closePostgresQueues()
    await Promise.all([clientA.end(), clientB.end()])
  }
})
