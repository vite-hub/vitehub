import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setImmediate as flush } from "node:timers/promises"

import fc from "fast-check"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { queueErrorDiagnostics } from "../src/error-diagnostics.ts"
import { createLocalQueueEngine } from "../src/providers/local.ts"

import type { LocalQueueEngine } from "../src/providers/local.ts"
import type { QueueDefinition, QueueJob } from "../src/types.ts"

const queue = "jobs"
const keys = ["a", "b"] as const

type Key = typeof keys[number] | undefined
type Result = "fail" | "fatal" | "ok"

type Command =
  | { kind: "send", keys: Key[] }
  | { kind: "finish", pick: number, result: Result }
  | { kind: "crash" }
  | { kind: "retry", pick: number }
  | { kind: "retryDead" }

const stopped = "[vitehub] The process stopped during the last attempt of this job."
const handlerErrors = new Set(["Handler failed", queueErrorDiagnostics.QUEUE_JOB_DUPLICATE().why])

const key: fc.Arbitrary<Key> = fc.constantFrom<Key>(...keys, undefined)
const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("send"), keys: fc.array(key, { minLength: 1, maxLength: 2 }) }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("finish"), pick: fc.nat({ max: 7 }), result: fc.constantFrom<Result>("ok", "fail", "fail", "fatal") }), weight: 6 },
  { arbitrary: fc.record({ kind: fc.constant("crash") }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("retry"), pick: fc.nat({ max: 15 }) }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("retryDead") }), weight: 1 },
)

interface ModelJob {
  attempts: number
  death?: "crash" | "handler"
  id: string
  key: Key
  runs: number
  state: "dead" | "done" | "live"
  succeeded: boolean
}

interface Handler {
  attempts: number
  engine: number
  finish: (result: Result) => void
  id: string
}

interface Process {
  base: string
  generation: number
  handlers: Handler[]
  limit: number
}

interface World extends Process {
  engine: LocalQueueEngine
  jobs: ModelJob[]
  sent: number
}

function definition(world: Process): QueueDefinition {
  return {
    concurrency: 100,
    handler: (job: QueueJob) => new Promise<void>((resolve, reject) => {
      world.handlers.push({
        attempts: job.attempts,
        engine: world.generation,
        finish(result) {
          if (result === "ok") resolve()
          else reject(result === "fatal" ? queueErrorDiagnostics.QUEUE_JOB_DUPLICATE() : new Error("Handler failed"))
        },
        id: job.id,
      })
    }),
    retries: { delay: "1s", limit: world.limit },
  }
}

function startEngine(world: Process): LocalQueueEngine {
  const loaded = definition(world)
  return createLocalQueueEngine({
    base: world.base,
    development: true,
    load: async name => name === queue ? loaded : undefined,
    missing: name => new Error(`No Queue Definition ${name}`),
    retryDelayMs: () => 0,
  })
}

async function counts(world: World) {
  return (await world.engine.status()).queues[queue] ?? { dead: 0, pending: 0, running: 0 }
}

async function quiet(world: World, waiting: number): Promise<boolean> {
  const { dead, pending, running } = await counts(world)
  const files = await readdir(world.base)
  return pending === 0 && running === waiting && files.every(name => name.endsWith(".json")) && files.length === dead + running
}

async function settle(world: World): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const waiting = world.handlers.filter(handler => handler.engine === world.generation).length
    if (await quiet(world, waiting)) {
      await flush()
      if (await quiet(world, waiting)) return
    }
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  throw new Error(`The local engine did not settle: ${JSON.stringify(await counts(world))}, ${world.handlers.length} handlers.`)
}

const live = (world: World, key: Key) => world.jobs.find(job => key !== undefined && job.key === key && job.state === "live")

function startAttempt(world: World, job: ModelJob): void {
  if (job.attempts > world.limit) {
    job.state = "dead"
    job.death = "crash"
    return
  }
  job.attempts += 1
  job.runs += 1
}

function revive(job: ModelJob): void {
  job.state = "live"
  job.attempts = 1
  job.runs = 1
}

async function apply(world: World, step: Command): Promise<void> {
  if (step.kind === "send") {
    const entries = step.keys.map(key => ({ id: `m${world.sent++}`, idempotencyKey: key, payload: world.sent }))
    const ids = await world.engine.enqueue(queue, entries)
    entries.forEach((entry, index) => {
      const holder = live(world, entry.idempotencyKey)
      if (holder) {
        expect(ids[index], "a send with the key of a live job returns its id").toBe(holder.id)
        return
      }
      expect(ids[index]).toBe(entry.id)
      world.jobs.push({ attempts: 1, id: entry.id, key: entry.idempotencyKey, runs: 1, state: "live", succeeded: false })
    })
    return
  }
  if (step.kind === "finish") {
    const waiting = world.handlers.filter(handler => handler.engine === world.generation)
    const handler = waiting[step.pick % Math.max(1, waiting.length)]
    if (!handler) return
    world.handlers = world.handlers.filter(other => other !== handler)
    const job = world.jobs.find(other => other.id === handler.id)!
    handler.finish(step.result)
    if (step.result === "ok") {
      job.state = "done"
      job.succeeded = true
    }
    else if (step.result === "fatal" || job.attempts > world.limit) Object.assign(job, { death: "handler", state: "dead" })
    else startAttempt(world, job)
    return
  }
  if (step.kind === "crash") {
    world.engine.close()
    world.generation += 1
    world.handlers = []
    world.engine = startEngine(world)
    await world.engine.start()
    for (const job of world.jobs) if (job.state === "live") startAttempt(world, job)
    return
  }
  if (step.kind === "retry") {
    const job = world.jobs[step.pick % Math.max(1, world.jobs.length)]
    if (!job) return
    const result = await world.engine.retry(job.id)
    if (job.state === "done") expect(result).toBe("missing")
    else if (job.state === "live") expect(result).toBe("running")
    else if (live(world, job.key)) expect(result, `retry of dead ${job.id} while a live job holds key ${job.key}`).toBe("duplicate")
    else {
      expect(result).toMatchObject({ attempts: 0, id: job.id })
      revive(job)
    }
    return
  }
  const dead = world.jobs.filter(job => job.state === "dead")
  const result = await world.engine.retryDead(queue)
  expect(result.retried + result.skipped.length).toBe(dead.length)
  const skipped = new Set(result.skipped)
  for (const name of keys) {
    const keyed = dead.filter(job => job.key === name)
    const revived = keyed.filter(job => !skipped.has(job.id))
    expect(revived.length, `dead jobs of key ${name} that retryDead revived`).toBe(keyed.length && !live(world, name) ? 1 : 0)
  }
  for (const job of dead) {
    if (job.key === undefined) expect(skipped.has(job.id)).toBe(false)
    if (!skipped.has(job.id)) revive(job)
  }
}

async function check(world: World): Promise<void> {
  const stored = await world.engine.jobs()
  const states = Object.fromEntries(stored.map(job => [job.id, job.state]))
  const expected = Object.fromEntries(world.jobs.filter(job => job.state !== "done").map(job => [job.id, job.state === "live" ? "running" : "dead"]))
  expect(states, "stored jobs match the model").toEqual(expected)
  const errors = Object.fromEntries(stored.filter(job => job.state === "dead").map(job => [job.id, handlerErrors.has(job.error?.message ?? "") ? "handler" : job.error?.message]))
  expect(errors, "a failed last attempt kills the job with its own error, and recovery kills only a job whose last attempt never ended")
    .toEqual(Object.fromEntries(world.jobs.filter(job => job.state === "dead").map(job => [job.id, job.death === "crash" ? stopped : "handler"])))
  for (const job of world.jobs) {
    expect(job.state !== "done" || job.succeeded, `${job.id} is gone only after its handler returned`).toBe(true)
    expect(job.runs, `${job.id} runs at most retries.limit + 1 times`).toBeLessThanOrEqual(world.limit + 1)
  }
  const waiting = world.handlers.filter(handler => handler.engine === world.generation)
  expect(waiting.map(handler => `${handler.id}@${handler.attempts}`).sort(), "one handler for each live job, with its attempt number")
    .toEqual(world.jobs.filter(job => job.state === "live").map(job => `${job.id}@${job.attempts}`).sort())
  for (const name of keys) {
    const holders = stored.filter(job => job.state !== "dead" && world.jobs.find(other => other.id === job.id)?.key === name)
    expect(holders.length, `live jobs with key ${name}`).toBeLessThanOrEqual(1)
  }
}

const retryOfDeadWhileKeyIsHeld: Command[] = [
  { kind: "send", keys: ["a"] },
  { kind: "finish", pick: 0, result: "fatal" },
  { kind: "send", keys: ["a"] },
  { kind: "retry", pick: 0 },
]

const crashOnEveryAttempt: Command[] = [
  { kind: "send", keys: [undefined] },
  { kind: "crash" },
  { kind: "crash" },
  { kind: "crash" },
  { kind: "crash" },
]

let base: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "vitehub-queue-model-"))
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(base, { force: true, recursive: true })
})

describe("the local Queue provider conforms to QueueJobs.tla", () => {
  it("loses no job, runs no dead job, keeps one live job per key, and runs a job at most retries.limit + 1 times", async () => {
    let run = 0
    await fc.assert(fc.asyncProperty(fc.constantFrom(0, 1, 2), fc.array(command, { minLength: 1, maxLength: 30 }), async (limit, commands) => {
      const process: Process = { base: join(base, String(run++)), generation: 0, handlers: [], limit }
      const world: World = Object.assign(process, { engine: startEngine(process), jobs: [], sent: 0 })
      try {
        await world.engine.start()
        for (const step of commands) {
          await apply(world, step)
          await settle(world)
          await check(world)
        }
      }
      finally {
        world.engine.close()
      }
    }), { ...propertyRuns(), examples: [[1, retryOfDeadWhileKeyIsHeld], [1, crashOnEveryAttempt]] })
  }, 600_000)
})
