import { setImmediate as flush } from "node:timers/promises"

import { createMemoryLeaseStore, createSqlLeaseStore } from "@vite-hub/runtime"
import fc from "fast-check"
import { afterEach, describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createOccurrenceClaims, occurrenceDoneKey } from "../src/runtime/claims.ts"

import type { Lease, LeaseStore } from "@vite-hub/runtime"
import type { OccurrenceClaims } from "../src/runtime/claims.ts"

const second = 1000
const minute = 60 * second
const ttlMs = minute
const catchUpMs = minute
const doneTtlMs = catchUpMs + ttlMs + 2 * minute
const lastStartMinute = catchUpMs + ttlMs + minute
const maxPauseMs = 15 * second
const scheduledAt = new Date("2026-11-09T08:00:00.000Z")
const runId = "srun_static_daily_2026-11-09T08:00:00.000Z"
const doneKey = occurrenceDoneKey(runId)
const procs = [0, 1]

type Reply = "error" | "lost" | "ok"
type Finish = "ok" | "recordFails" | "throws"

type Command =
  | { kind: "tick", ms: number }
  | { kind: "start", pick: number }
  | { kind: "step", pick: number, reply: Reply }
  | { kind: "finish", pick: number, result: Finish }
  | { kind: "crash", pick: number }
  | { kind: "restart", pick: number }

const pick = fc.nat({ max: procs.length - 1 })
const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("tick"), ms: fc.constantFrom(5 * second, 20 * second, minute) }), weight: 4 },
  { arbitrary: fc.record({ kind: fc.constant("start"), pick }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("step"), pick, reply: fc.constantFrom<Reply>("ok", "ok", "ok", "ok", "ok", "error", "lost") }), weight: 8 },
  { arbitrary: fc.record({ kind: fc.constant("finish"), pick, result: fc.constantFrom<Finish>("ok", "ok", "throws", "recordFails") }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("crash"), pick }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("restart"), pick }), weight: 1 },
)

const ok = { kind: "step", pick: 0, reply: "ok" } as const
const tick = (ms: number) => ({ kind: "tick", ms }) as const
const lateRetryAfterDoneMarker: Command[] = [
  { kind: "start", pick: 0 },
  ok,
  ok,
  { kind: "finish", pick: 0, result: "recordFails" },
  ok,
  ok,
  tick(minute),
  tick(minute),
  tick(minute),
  tick(55 * second),
  { kind: "start", pick: 1 },
  ok,
  tick(5 * second),
  ok,
  { kind: "finish", pick: 0, result: "ok" },
]

const [unavailable] = await createSqlLeaseStore({ dialect: "postgresql", query: async () => { throw new Error("Database unavailable") } }).get("down")
if (!unavailable) throw new Error("The unavailable store returned no error.")
const storeError = unavailable

interface Call {
  since: number
  reply(reply: Reply): Promise<void>
}

interface ProcState {
  active: boolean
  calls: Call[]
  finish?: (result: Finish) => void
  handlerStarted: boolean
  inHandler: boolean
  up: boolean
}

interface Proc extends ProcState {
  claims: OccurrenceClaims
}

interface World {
  doneAt?: number
  late: boolean
  lostRun: boolean
  procs: Proc[]
  recordFinal: boolean
  runs: number
}

function gate<T>(owner: ProcState, operation: () => Promise<T>, failed: T): Promise<T> {
  if (!owner.up) return new Promise<T>(() => {})
  return new Promise<T>((resolve) => {
    owner.calls.push({
      since: Date.now(),
      async reply(reply) {
        if (reply === "error") return resolve(failed)
        const value = await operation()
        resolve(reply === "lost" ? failed : value)
      },
    })
  })
}

function gatedLease(owner: ProcState, lease: Lease): Lease {
  return {
    ...lease,
    renew: options => gate(owner, () => lease.renew(options), [storeError, undefined]),
    release: () => gate(owner, () => lease.release(), [storeError, undefined]),
  }
}

function gatedStore(owner: ProcState, leases: LeaseStore): LeaseStore {
  return {
    acquire: (key, options) => gate(owner, async () => {
      const [error, lease] = await leases.acquire(key, options)
      return error ? [error, undefined] : [undefined, lease && gatedLease(owner, lease)]
    }, [storeError, undefined]),
    get: key => gate(owner, () => leases.get(key), [storeError, undefined]),
  }
}

function startProc(leases: LeaseStore): Proc {
  const state: ProcState = { active: false, calls: [], handlerStarted: false, inHandler: false, up: true }
  return Object.assign(state, { claims: createOccurrenceClaims({ doneTtlMs, leases: gatedStore(state, leases), reportError: () => {}, ttlMs }) })
}

function runCallback(world: World, owner: Proc) {
  return async (markFinal: () => void) => {
    if (world.doneAt !== undefined) world.late = true
    markFinal()
    if (world.recordFinal) return
    world.runs += 1
    owner.handlerStarted = true
    owner.inHandler = true
    const result = await new Promise<Finish>((resolve) => { owner.finish = resolve })
    owner.inHandler = false
    if (result !== "recordFails") world.recordFinal = true
    if (result !== "ok") throw new Error(`Handler ${result}`)
  }
}

const tickMs = 5 * second

function canTick(world: World): boolean {
  const now = Date.now()
  return world.procs.every(owner => !owner.up || owner.calls.every(call => now + tickMs - call.since <= maxPauseMs))
}

async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) await flush()
}

async function apply(world: World, leases: LeaseStore, step: Command): Promise<void> {
  if (step.kind === "tick") {
    for (let passed = 0; passed < step.ms && canTick(world); passed += tickMs) {
      await vi.advanceTimersByTimeAsync(tickMs)
      await settle()
    }
    return
  }
  if (step.kind === "restart") {
    const down = world.procs.findIndex((owner, index) => !owner.up && index >= step.pick)
    if (down >= 0) world.procs[down] = startProc(leases)
    return
  }
  const enabled = world.procs.filter(owner => owner.up && (
    step.kind === "start" ? !owner.active : step.kind === "step" ? owner.calls.length > 0 : step.kind === "finish" ? owner.inHandler : true
  ))
  const owner = enabled[step.pick % Math.max(1, enabled.length)]
  if (!owner) return
  if (step.kind === "start") {
    if (Math.floor(Date.now() / minute) * minute > scheduledAt.getTime() + lastStartMinute) return
    owner.active = true
    owner.handlerStarted = false
    void owner.claims.run(runId, runCallback(world, owner), { scheduledAt }).catch(() => {}).finally(() => { owner.active = false })
  }
  else if (step.kind === "step") {
    await owner.calls.shift()?.reply(step.reply)
  }
  else if (step.kind === "finish") {
    owner.finish?.(step.result)
  }
  else {
    if (owner.active && owner.handlerStarted && !world.recordFinal && world.doneAt === undefined) world.lostRun = true
    owner.up = false
    owner.calls = []
  }
}

async function observe(world: World, leases: LeaseStore): Promise<void> {
  await settle()
  if (world.doneAt === undefined && (await leases.get(doneKey))[1]) world.doneAt = Date.now()
}

function checkInvariants(world: World): void {
  expect(world.procs.filter(owner => owner.up && owner.inHandler).length, "Exclusive").toBeLessThanOrEqual(1)
  expect(world.runs <= 1 || world.lostRun, "AtMostOnce").toBe(true)
  expect(world.late, "NoClaimAfterDone").toBe(false)
}

afterEach(() => vi.useRealTimers())

describe("Schedule occurrence claims conform to ScheduleClaims.tla", () => {
  it("runs an occurrence at most once and never after its done marker", async () => {
    await fc.assert(fc.asyncProperty(fc.array(command, { minLength: 20, maxLength: 160 }), async (commands) => {
      vi.useFakeTimers({ now: scheduledAt, toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] })
      try {
        const leases = createMemoryLeaseStore()
        const world: World = { late: false, lostRun: false, procs: procs.map(() => startProc(leases)), recordFinal: false, runs: 0 }
        for (const step of commands) {
          await apply(world, leases, step)
          await observe(world, leases)
          checkInvariants(world)
        }
      }
      finally {
        vi.useRealTimers()
      }
    }), { ...propertyRuns(), examples: [[lateRetryAfterDoneMarker]] })
  })
})
