import { randomUUID } from "node:crypto"

import fc from "fast-check"
import postgres from "postgres"
import { afterAll, describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { queueErrorDiagnostics } from "../src/error-diagnostics.ts"
import { createPostgresQueueEngine } from "../src/providers/postgres.ts"

import type { PostgresQueueEngine } from "../src/providers/postgres.ts"
import type { QueueJob } from "../src/types.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const sql = url ? postgres(url, { max: 2, onnotice: () => {} }) : undefined
const queue = "jobs"
const keys = ["a", "b"] as const

type Key = typeof keys[number] | undefined
type Result = "fail" | "fatal" | "ok"

type Command =
  | { kind: "send", key: Key }
  | { kind: "finish", pick: number, result: Result }
  | { kind: "expire", pick: number }
  | { kind: "crash", slot: number }
  | { kind: "retry", lag: boolean, pick: number }
  | { kind: "retryDead", lag: boolean }

const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("send"), key: fc.constantFrom<Key>(...keys, undefined) }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("finish"), pick: fc.nat({ max: 7 }), result: fc.constantFrom<Result>("ok", "fail", "fail", "fatal") }), weight: 5 },
  { arbitrary: fc.record({ kind: fc.constant("expire"), pick: fc.nat({ max: 7 }) }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("crash"), slot: fc.nat({ max: 1 }) }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("retry"), lag: fc.boolean(), pick: fc.nat({ max: 7 }) }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("retryDead"), lag: fc.boolean() }), weight: 1 },
)

interface Handler {
  attempts: number
  finish: (result: Result) => void
  gen: number
  id: string
  worker: string
}

interface Store {
  attempts: number
  id: string
  worker: string
}

interface Row {
  attempts: number
  expired: boolean
  id: string
  key: string | null
  last_error: unknown
  locked_by: string | null
  status: "dead" | "pending" | "running"
}

interface World {
  engines: PostgresQueueEngine[]
  gens: Map<string, number>
  handlers: Handler[]
  limit: number
  restarts: number
  sent: string[]
  starts: Map<string, number>
  stores: Store[]
  succeeded: Set<string>
  table: string
}

const tables: string[] = []
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function startEngine(world: World, slot: number): PostgresQueueEngine {
  const worker = `w${slot}r${world.restarts}`
  return createPostgresQueueEngine({
    connection: { url: url! },
    drainTimeoutMs: 0,
    load: async () => ({
      concurrency: 100,
      handler: (job: QueueJob) => new Promise<void>((resolve, reject) => {
        const generation = gen(world.gens, job.id)
        const run = `${job.id}:${generation}`
        world.starts.set(run, (world.starts.get(run) ?? 0) + 1)
        world.handlers.push({
          attempts: job.attempts,
          finish(result) {
            if (result === "ok") resolve()
            else reject(result === "fatal" ? queueErrorDiagnostics.QUEUE_JOB_DUPLICATE() : new Error("Handler failed"))
          },
          gen: generation,
          id: job.id,
          worker,
        })
      }),
      retries: { delay: "1s", limit: world.limit },
    }),
    lockSeconds: 30,
    missing: name => new Error(`No Queue Definition ${name}`),
    pollIntervalMs: 50,
    queues: () => [queue],
    retryDelayMs: () => 0,
    table: world.table,
    workerId: worker,
  })
}

async function rows(world: World): Promise<Row[]> {
  return await sql!<Row[]>`select message_id as id, status, attempts, locked_by, idempotency_key as key, last_error,
    coalesce(locked_until < now(), false) as expired from ${sql!(world.table)} order by created_at`
}

const gen = (gens: Map<string, number>, id: string) => gens.get(id) ?? 0
const workers = (world: World) => world.engines.map(engine => engine.workerId)
const holds = (world: World, worker: string, id: string) => world.handlers.some(handler => handler.worker === worker && handler.id === id)
  || world.stores.some(store => store.worker === worker && store.id === id)
const current = (handler: Handler | Store, row: Row | undefined) => row?.status === "running" && row.locked_by === handler.worker && row.attempts === handler.attempts

function quiet(world: World, stored: Row[]): boolean {
  const byId = new Map(stored.map(row => [row.id, row]))
  world.stores = world.stores.filter(store => current(store, byId.get(store.id)))
  if (world.stores.length) return false
  return stored.every((row) => {
    if (row.status === "pending") return false
    if (row.status === "dead") return true
    if (row.expired) return workers(world).every(worker => holds(world, worker, row.id))
    return world.handlers.some(handler => current(handler, row) && gen(world.gens, row.id) === handler.gen)
  })
}

async function settle(world: World): Promise<Row[]> {
  const deadline = Date.now() + 15_000
  let stored = await rows(world)
  for (;;) {
    if (quiet(world, stored)) {
      await new Promise(resolve => setTimeout(resolve, 150))
      const again = await rows(world)
      if (quiet(world, again) && JSON.stringify(again) === JSON.stringify(stored)) return again
      stored = again
      continue
    }
    if (Date.now() > deadline) throw new Error(`The postgres engines did not settle: ${JSON.stringify(stored)}, ${world.handlers.length} handlers, ${world.stores.length} stores.`)
    await new Promise(resolve => setTimeout(resolve, 25))
    stored = await rows(world)
  }
}

async function apply(world: World, step: Command, before: Row[]): Promise<void> {
  const byId = new Map(before.map(row => [row.id, row]))
  const liveHolder = (key: string | null, self?: string) => key !== null && before.some(row => row.id !== self && row.key === key && row.status !== "dead")
  if (step.kind === "send") {
    const [id] = await world.engines[0]!.enqueue(queue, [{ id: randomUUID(), idempotencyKey: step.key, payload: world.sent.length }])
    const holder = step.key === undefined ? undefined : before.find(row => row.key === step.key && row.status !== "dead")
    if (holder) expect(id, "a send with the key of a live job returns its id").toBe(holder.id)
    else world.sent.push(id!)
    return
  }
  if (step.kind === "finish") {
    const handler = world.handlers[step.pick % Math.max(1, world.handlers.length)]
    if (!handler) return
    world.handlers = world.handlers.filter(other => other !== handler)
    const row = byId.get(handler.id)
    const claimed = current(handler, row) && gen(world.gens, handler.id) === handler.gen
    handler.finish(step.result)
    if (claimed) {
      if (step.result === "ok") world.succeeded.add(handler.id)
      world.stores.push({ attempts: handler.attempts, id: handler.id, worker: handler.worker })
      return
    }
    await pause(150)
    const after = (await rows(world)).find(other => other.id === handler.id)
    const reclaimed = row?.status === "running" && row.expired && after?.attempts === row.attempts + 1
      && (after.status === "running" ? after.locked_by === handler.worker : after.status === "dead" && after.attempts > world.limit + 1)
    if (!reclaimed) expect(after, `${handler.worker} lost the claim of ${handler.id} and cannot ack, retry, or kill it`).toEqual(row && { ...row, expired: after?.expired })
    return
  }
  if (step.kind === "expire") {
    const running = before.filter(row => row.status === "running" && !row.expired)
    const row = running[step.pick % Math.max(1, running.length)]
    if (row) await sql!`update ${sql!(world.table)} set locked_until = now() - interval '1 second' where message_id = ${row.id}`
    return
  }
  if (step.kind === "crash") {
    const engine = world.engines[step.slot]!
    await engine.close()
    world.handlers = world.handlers.filter(handler => handler.worker !== engine.workerId)
    world.stores = world.stores.filter(store => store.worker !== engine.workerId)
    await sql!`update ${sql!(world.table)} set locked_until = now() - interval '1 second' where locked_by = ${engine.workerId}`
    world.restarts += 1
    world.engines[step.slot] = startEngine(world, step.slot)
    await world.engines[step.slot]!.start()
    return
  }
  if (step.kind === "retry") {
    const id = world.sent[step.pick % Math.max(1, world.sent.length)]
    if (!id) return
    const row = byId.get(id)
    const revives = row?.status === "dead" && !liveHolder(row.key, id)
    if (revives) world.gens.set(id, gen(world.gens, id) + 1)
    const result = await world.engines[0]!.retry(id)
    if (step.lag) await pause(200)
    if (!row) expect(result).toBe("missing")
    else if (row.status !== "dead") expect(typeof result === "string" ? result : result.id).toBe(row.status === "running" && !row.expired ? "running" : id)
    else if (revives) expect(result).toMatchObject({ attempts: 0, id })
    else expect(result, `retry of dead ${id} while a live job holds key ${row.key}`).toBe("duplicate")
    return
  }
  const dead = before.filter(row => row.status === "dead")
  for (const row of dead) world.gens.set(row.id, gen(world.gens, row.id) + 1)
  const result = await world.engines[0]!.retryDead(queue)
  if (step.lag) await pause(200)
  expect(result.retried + result.skipped.length).toBe(dead.length)
  const skipped = new Set(result.skipped)
  for (const name of keys) {
    const revived = dead.filter(row => row.key === name && !skipped.has(row.id))
    expect(revived.length, `dead jobs of key ${name} that retryDead revived`).toBe(dead.some(row => row.key === name) && !liveHolder(name) ? 1 : 0)
  }
  for (const row of dead) {
    if (row.key === null) expect(skipped.has(row.id)).toBe(false)
    if (skipped.has(row.id)) world.gens.set(row.id, gen(world.gens, row.id) - 1)
  }
}

function check(world: World, gens: Map<string, number>, before: Row[], stored: Row[]): void {
  const ids = new Set(stored.map(row => row.id))
  const after = new Map(stored.map(row => [row.id, row]))
  for (const row of before) {
    if (gen(gens, row.id) !== gen(world.gens, row.id)) continue
    const next = after.get(row.id)
    if (next) expect(next.attempts, `attempts of ${row.id} never decrease without a revive`).toBeGreaterThanOrEqual(row.attempts)
    if (row.status === "dead") expect(next, `dead ${row.id} stays dead without a revive`).toEqual(row)
  }
  for (const id of world.sent) expect(ids.has(id) || world.succeeded.has(id), `${id} is gone only after its handler returned`).toBe(true)
  for (const [run, count] of world.starts) expect(count, `${run} runs at most retries.limit + 1 times`).toBeLessThanOrEqual(world.limit + 1)
  for (const name of keys) {
    expect(stored.filter(row => row.key === name && row.status !== "dead").length, `live jobs with key ${name}`).toBeLessThanOrEqual(1)
  }
}

const retryOfDeadWhileKeyIsHeld: Command[] = [
  { key: "a", kind: "send" },
  { kind: "finish", pick: 0, result: "fatal" },
  { key: "a", kind: "send" },
  { kind: "retry", lag: false, pick: 0 },
]

const pausedHolderLosesItsClaim: Command[] = [
  { key: "a", kind: "send" },
  { kind: "expire", pick: 0 },
  { kind: "finish", pick: 0, result: "ok" },
  { kind: "finish", pick: 0, result: "fail" },
]

const revivedJobStartsBeforeOrAfterTheReturn: Command[] = [
  { key: "a", kind: "send" },
  { kind: "finish", pick: 0, result: "fatal" },
  { kind: "retry", lag: true, pick: 0 },
  { kind: "finish", pick: 0, result: "fatal" },
  { kind: "retryDead", lag: false },
  { kind: "finish", pick: 0, result: "ok" },
]

const freedWorkerMarksTheReclaimDead: Command[] = [
  { key: "a", kind: "send" },
  { kind: "expire", pick: 0 },
  { kind: "expire", pick: 0 },
  { kind: "finish", pick: 0, result: "ok" },
]

const { numRuns, seed } = propertyRuns()
const runs = process.env.VITEHUB_PROPERTY_RUNS ? numRuns : 15

afterAll(async () => {
  if (!sql) return
  for (const table of tables) await sql`drop table if exists ${sql(table)}`
  await sql.end({ timeout: 5 })
})

describe.skipIf(!url)("the postgres Queue provider conforms to QueueJobs.tla with VITEHUB_TEST_POSTGRES_URL", () => {
  it("loses no job, ignores lost claims, keeps one live job per key, and runs a job at most retries.limit + 1 times", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
    await fc.assert(fc.asyncProperty(fc.constantFrom(0, 1), fc.array(command, { minLength: 1, maxLength: 12 }), async (limit, commands) => {
      const table = `q_${randomUUID().replaceAll("-", "").slice(0, 12)}`
      tables.push(table)
      const world: World = { engines: [], gens: new Map(), handlers: [], limit, restarts: 0, sent: [], starts: new Map(), stores: [], succeeded: new Set(), table }
      try {
        for (const slot of [0, 1]) {
          world.engines.push(startEngine(world, slot))
          await world.engines[slot]!.status()
          await world.engines[slot]!.start()
        }
        let stored = await settle(world)
        for (const step of commands) {
          const gens = new Map(world.gens)
          const before = stored
          await apply(world, step, before)
          stored = await settle(world)
          check(world, gens, before, stored)
        }
      }
      finally {
        await Promise.all(world.engines.map(engine => engine.close()))
      }
    }), { examples: [[0, retryOfDeadWhileKeyIsHeld], [1, pausedHolderLosesItsClaim], [1, freedWorkerMarksTheReclaimDead], [0, revivedJobStartsBeforeOrAfterTheReturn]], numRuns: runs, seed })
    vi.restoreAllMocks()
  }, Math.max(600_000, runs * 5_000))
})
