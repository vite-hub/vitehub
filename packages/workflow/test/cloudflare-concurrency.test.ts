import { afterEach, describe, expect, it } from "vitest"

import { defineWorkflow } from "../src/definition.ts"
import { createCloudflareConcurrencyCounter, cloudflareConcurrencyBinding } from "../src/runtime/cloudflare-concurrency-counter.ts"
import { runCloudflareWorkflow } from "../src/runtime/cloudflare-runner.ts"
import { setWorkflowConcurrencyRetryDelay } from "../src/runtime/concurrency.ts"

import type { CounterState } from "../src/runtime/cloudflare-concurrency-counter.ts"
import type { CloudflareWorkflowStep } from "../src/runtime/cloudflare-runner.ts"

const instanceBinding = "REVIEW_WORKFLOW"

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((accept) => {
    resolve = accept
  })
  return { promise, resolve }
}

function createDurableObjectState(): CounterState {
  const storage = new Map<string, unknown>()
  let queue: Promise<unknown> = Promise.resolve()
  return {
    blockConcurrencyWhile: async <T>(callback: () => Promise<T>): Promise<T> => {
      const next = queue.then(callback)
      queue = next.catch(() => undefined)
      return await next
    },
    storage: {
      get: async key => storage.get(key),
      put: async (key, value) => {
        storage.set(key, value)
      },
    },
  }
}

function createWorkflowInstanceBinding(statuses: Map<string, string>) {
  return {
    get: async (id: string) => {
      if (!statuses.has(id)) throw new Error(`instance.not_found: ${id}`)
      return { status: async () => ({ status: statuses.get(id) }) }
    },
  }
}

function createReplayingStep(): CloudflareWorkflowStep {
  const results = new Set<string>()
  return {
    do: async <TResult>(name: string, _options: unknown, run: () => Promise<TResult>): Promise<TResult> => {
      if (results.has(name)) throw new Error(`step.do(${name}) ran twice`)
      results.add(name)
      return await run()
    },
    sleep: async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    },
  }
}

afterEach(() => {
  setWorkflowConcurrencyRetryDelay(1_000, 60_000)
})

describe("the Durable Object counter", () => {
  it("isolates pending and completed status probes across restarts", async () => {
    const started = deferred<void>()
    const previous = deferred<{ status: string }>()
    let first = true
    const counter = createCloudflareConcurrencyCounter(createDurableObjectState(), {
      [instanceBinding]: {
        get: async () => ({
          status: async () => {
            if (!first) return { status: "running" }
            first = false
            started.resolve()
            return await previous.promise
          },
        }),
      },
    })
    expect(await counter.acquire("a", 1, instanceBinding)).toBe(true)
    const contender = counter.acquire("b", 1, instanceBinding)
    await started.promise
    await counter.release("a")
    expect(await counter.acquire("a", 1, instanceBinding)).toBe(true)
    const pending = counter.acquire("c", 1, instanceBinding)
    previous.resolve({ status: "complete" })
    expect(await contender).toBe(false)
    expect(await pending).toBe(false)
    expect(await counter.acquire("d", 1, instanceBinding)).toBe(false)
    expect(await counter.holds("a")).toBe(true)
  })

  it("admits runs up to the limit and counts a run that asks again once", async () => {
    const statuses = new Map([["a", "running"], ["b", "running"], ["c", "queued"]])
    const counter = createCloudflareConcurrencyCounter(createDurableObjectState(), { [instanceBinding]: createWorkflowInstanceBinding(statuses) })

    expect(await Promise.all(["a", "b", "c", "a"].map(async run => await counter.acquire(run, 2, instanceBinding)))).toEqual([true, true, false, true])

    await counter.release("a")
    expect(await counter.acquire("c", 2, instanceBinding)).toBe(true)
  })

  it("keeps a released place for replay but counts a restart against the limit", async () => {
    const statuses = new Map([["a", "running"], ["b", "running"]])
    const counter = createCloudflareConcurrencyCounter(createDurableObjectState(), { [instanceBinding]: createWorkflowInstanceBinding(statuses) })

    expect(await counter.acquire("a", 1, instanceBinding)).toBe(true)
    await counter.release("a")
    expect(await counter.holds("a")).toBe(true)
    statuses.set("a", "complete")
    expect(await counter.acquire("b", 1, instanceBinding)).toBe(true)

    statuses.set("a", "running")
    expect(await counter.acquire("a", 1, instanceBinding)).toBe(false)
    expect(await counter.holds("a")).toBe(false)
    await counter.release("b")
    expect(await counter.acquire("a", 1, instanceBinding)).toBe(true)
  })

  it("gives the place of a run that ended without release to the next run", async () => {
    const statuses = new Map([["a", "running"], ["b", "queued"]])
    const counter = createCloudflareConcurrencyCounter(createDurableObjectState(), { [instanceBinding]: createWorkflowInstanceBinding(statuses) })

    expect(await counter.acquire("a", 1, instanceBinding)).toBe(true)
    expect(await counter.acquire("b", 1, instanceBinding)).toBe(false)

    statuses.set("a", "errored")
    expect(await counter.acquire("b", 1, instanceBinding)).toBe(true)
  })

  it("gives the place of a run that Cloudflare no longer knows to the next run", async () => {
    const statuses = new Map([["a", "running"], ["b", "queued"]])
    const counter = createCloudflareConcurrencyCounter(createDurableObjectState(), { [instanceBinding]: createWorkflowInstanceBinding(statuses) })

    expect(await counter.acquire("a", 1, instanceBinding)).toBe(true)
    statuses.delete("a")
    expect(await counter.acquire("b", 1, instanceBinding)).toBe(true)
  })

  it("keeps a place when Cloudflare cannot check the holder's status", async () => {
    let unavailable = true
    const instance = {
      status: async () => {
        if (unavailable) throw new Error("Network connection lost")
        return { status: "complete" }
      },
    }
    const counter = createCloudflareConcurrencyCounter(createDurableObjectState(), { [instanceBinding]: { get: async () => instance } })

    expect(await counter.acquire("holder", 1, instanceBinding)).toBe(true)
    expect(await counter.acquire("waiting", 1, instanceBinding)).toBe(false)

    unavailable = false
    expect(await counter.acquire("waiting", 1, instanceBinding)).toBe(true)
  })

  it("defers external status RPC pruning of released runs until capacity or threshold is reached", async () => {
    const statuses = new Map<string, string>()
    let statusCalls = 0
    const counter = createCloudflareConcurrencyCounter(createDurableObjectState(), {
      [instanceBinding]: {
        get: async (id: string) => ({
          status: async () => {
            statusCalls++
            return { status: statuses.get(id) ?? "complete" }
          },
        }),
      },
    })

    for (let index = 0; index < 15; index++) {
      const id = `run-${index}`
      statuses.set(id, "running")
      expect(await counter.acquire(id, 4, instanceBinding)).toBe(true)
      await counter.release(id)
      statuses.set(id, "complete")
    }
    expect(statusCalls).toBe(0)
    expect(await counter.holds("run-0")).toBe(true)

    statuses.set("run-15", "running")
    expect(await counter.acquire("run-15", 4, instanceBinding)).toBe(true)
    await counter.release("run-15")
    statuses.set("run-15", "complete")
    expect(statusCalls).toBe(0)

    statuses.set("run-16", "running")
    expect(await counter.acquire("run-16", 4, instanceBinding)).toBe(true)
    expect(statusCalls).toBe(16)
    expect(await counter.holds("run-0")).toBe(false)
  })

  it("keeps concurrent acquire linearizable under slow status RPCs and rehydrates after DO eviction", async () => {
    const storage = new Map<string, unknown>()
    const makeState = (): CounterState => ({
      blockConcurrencyWhile: async callback => await callback(),
      storage: {
        get: async key => storage.get(key),
        put: async (key, value) => { storage.set(key, value) },
      },
    })
    const statuses = new Map<string, string>([["r0", "running"]])
    let rpcCalls = 0
    const env = {
      [instanceBinding]: {
        get: async (id: string) => ({
          status: async () => {
            rpcCalls++
            await new Promise(resolve => setTimeout(resolve, 40))
            return { status: statuses.get(id) ?? "complete" }
          },
        }),
      },
    }
    const counter = createCloudflareConcurrencyCounter(makeState(), env)
    expect(await counter.acquire("r0", 1, instanceBinding)).toBe(true)

    statuses.set("r0", "complete")
    const contenders = Array.from({ length: 8 }, (_, index) => {
      const id = `c-${index}`
      statuses.set(id, "running")
      return counter.acquire(id, 1, instanceBinding)
    })
    const results = await Promise.all(contenders)
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(rpcCalls).toBeLessThan(8)
    const winner = `c-${results.indexOf(true)}`

    const rehydrated = createCloudflareConcurrencyCounter(makeState(), env)
    expect(await rehydrated.holds(winner)).toBe(true)
    expect(await rehydrated.acquire("after-eviction", 1, instanceBinding)).toBe(false)
    await rehydrated.release(winner)
    expect(await rehydrated.holds(winner)).toBe(true)
    expect(await rehydrated.acquire("after-eviction", 1, instanceBinding)).toBe(true)
  })
})

describe("Cloudflare runs", () => {
  it("never runs more handlers at once than the limit", async () => {
    setWorkflowConcurrencyRetryDelay(5)
    const statuses = new Map<string, string>()
    const state = { active: 0, done: 0, max: 0 }
    const env: Record<string, unknown> = { [instanceBinding]: createWorkflowInstanceBinding(statuses) }
    const counter = createCloudflareConcurrencyCounter(createDurableObjectState(), env)
    env[cloudflareConcurrencyBinding] = { get: () => counter, idFromName: (name: string) => name }
    const registry = {
      review: async () => ({
        default: defineWorkflow({
          concurrency: 3,
          run: async () => {
            state.active++
            state.max = Math.max(state.max, state.active)
            await new Promise(resolve => setTimeout(resolve, 20))
            state.active--
            state.done++
          },
        }),
      }),
    }

    await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      const id = `review-${index}`
      statuses.set(id, "running")
      await runCloudflareWorkflow({ config: { binding: instanceBinding, driver: "cloudflare" }, env, event: { instanceId: id }, name: "review", registry, step: createReplayingStep() })
      statuses.set(id, "complete")
    }))

    expect(state).toEqual({ active: 0, done: 8, max: 3 })
  })

  it("fails with a coded error when the counter binding is missing", async () => {
    const registry = { review: async () => ({ default: defineWorkflow({ concurrency: 1, run: async () => null }) }) }

    await expect(runCloudflareWorkflow({ config: { driver: "cloudflare" }, env: {}, event: { instanceId: "review-1" }, name: "review", registry, step: createReplayingStep() }))
      .rejects.toMatchObject({ code: "WORKFLOW_CONCURRENCY_BINDING_MISSING" })
  })
})
