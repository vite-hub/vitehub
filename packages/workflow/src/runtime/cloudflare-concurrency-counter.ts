import { invariantError } from "@vite-hub/internal/invariant"

import type { WorkflowConcurrencySlots } from "../types.ts"
import { workflowErrorDiagnostics } from "../error-diagnostics.ts"
import { isCloudflareInstanceNotFound } from "../integrations/cloudflare.ts"

/** The Durable Object binding that counts the runs of the Workflows that set `concurrency`. */
export const cloudflareConcurrencyBinding = "VITEHUB_WORKFLOW_CONCURRENCY"
export const cloudflareConcurrencyClassName = "ViteHubWorkflowConcurrency"
export const cloudflareConcurrencyMigrationTag = "vitehub-workflow-concurrency-v1"

const endedStatuses = new Set(["complete", "errored", "terminated"])
const holdersKey = "holders"
const releasedKey = "released"
const endedCacheTtlMs = 5_000
const maxEndedCacheEntries = 256

interface CounterStorage {
  get: (key: string) => Promise<unknown>
  put: (key: string, value: unknown) => Promise<void>
}

export interface CounterState {
  blockConcurrencyWhile: <T>(callback: () => Promise<T>) => Promise<T>
  storage: CounterStorage
}

interface WorkflowInstanceBinding {
  get: (id: string) => Promise<{ status: () => Promise<{ status?: string }> }>
}

interface CounterStub {
  acquire: (run: string, limit: number, binding: string) => Promise<boolean>
  holds: (run: string) => Promise<boolean>
  release: (run: string) => Promise<void>
}

interface CounterNamespace {
  get: (id: unknown) => CounterStub
  idFromName: (name: string) => unknown
}

function isCounterNamespace(value: unknown): value is CounterNamespace {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "get") === "function" && typeof Reflect.get(value, "idFromName") === "function"
}

function isWorkflowInstanceBinding(value: unknown): value is WorkflowInstanceBinding {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "get") === "function"
}

async function readRuns(storage: CounterStorage, key: string): Promise<string[]> {
  const value = await storage.get(key)
  return Array.isArray(value) ? value.filter((holder): holder is string => typeof holder === "string") : []
}

async function hasEnded(binding: WorkflowInstanceBinding, run: string): Promise<boolean> {
  try {
    const { status } = await (await binding.get(run)).status()
    return status !== undefined && endedStatuses.has(status)
  }
  catch (error) {
    return isCloudflareInstanceNotFound(error)
  }
}

/**
 * The count of one Workflow, kept by one Durable Object. `blockConcurrencyWhile` keeps a second request out while a
 * request reads the instance status of the runs that hold a place, so two runs cannot take the last place. A holder whose
 * instance ended, or that Cloudflare no longer knows (it throws after retention), loses its place. `release()` moves a
 * run to the released runs, which the count skips, so an instance that replays after its release step still finds its
 * place. A replay reads the saved acquisition step and calls holds(). A fresh acquisition
 * for the same ID starts a new execution and must compete for a place again.
 */
export function createCloudflareConcurrencyCounter(state: CounterState, env: Record<string, unknown>) {
  const instancesOf = (binding: string) => {
    const instances = env[binding]
    if (!isWorkflowInstanceBinding(instances)) throw invariantError(`The Workflow binding ${binding} is missing in the Durable Object that counts its runs.`)
    return instances
  }
  let hydrated: Promise<void> | undefined
  let holders = new Set<string>()
  let released = new Set<string>()
  let version = 0
  const acquiredVersion = new Map<string, number>()
  const releasedVersion = new Map<string, number>()
  const inFlightChecks = new Map<string, Promise<boolean>>()
  const endedCache = new Map<string, number>()
  let lockChain: Promise<unknown> = Promise.resolve()

  const ensureHydrated = (): Promise<void> => {
    if (!hydrated) {
      hydrated = state.blockConcurrencyWhile(async () => {
        const [storedHolders, storedReleased] = await Promise.all([
          readRuns(state.storage, holdersKey),
          readRuns(state.storage, releasedKey),
        ])
        holders = new Set(storedHolders)
        released = new Set(storedReleased)
      }).catch((error: unknown) => {
        hydrated = undefined
        throw error
      })
    }
    return hydrated
  }

  const withMutationLock = async <T>(callback: () => Promise<T>): Promise<T> => {
    const next = lockChain.then(callback)
    lockChain = next.catch(() => undefined)
    return await next
  }

  const probeEnded = (instances: WorkflowInstanceBinding, binding: string, id: string): Promise<boolean> => {
    const cacheKey = `${binding}\0${id}`
    const cachedUntil = endedCache.get(cacheKey)
    if (cachedUntil !== undefined) {
      if (cachedUntil > Date.now()) return Promise.resolve(true)
      endedCache.delete(cacheKey)
    }
    const existing = inFlightChecks.get(cacheKey)
    if (existing) return existing
    const check = hasEnded(instances, id).then((ended) => {
      if (ended) {
        if (endedCache.size >= maxEndedCacheEntries) endedCache.delete(endedCache.keys().next().value!)
        endedCache.set(cacheKey, Date.now() + endedCacheTtlMs)
      }
      return ended
    }).finally(() => {
      inFlightChecks.delete(cacheKey)
    })
    inFlightChecks.set(cacheKey, check)
    return check
  }

  const probeRuns = async (ids: readonly string[], binding: string): Promise<Set<string>> => {
    if (!ids.length) return new Set()
    const instances = instancesOf(binding)
    const results = await Promise.all(ids.map(async id => [id, await probeEnded(instances, binding, id)] as const))
    const ended = new Set<string>()
    for (const [id, isEnded] of results) if (isEnded) ended.add(id)
    return ended
  }

  return {
    acquire: async (run: string, limit: number, binding: string): Promise<boolean> => {
      await ensureHydrated()
      endedCache.delete(`${binding}\0${run}`)
      const probedHolders = new Set<string>()
      let probeVersion = 0
      let holdersToProbe: string[] = []
      let releasedToProbe: string[] = []

      const initial = await withMutationLock(async () => {
        if (holders.has(run)) return true
        if (released.has(run)) {
          released.delete(run)
          releasedVersion.delete(run)
          version++
          await state.storage.put(releasedKey, [...released])
        }
        const atLimit = holders.size >= limit
        const pruneReleased = released.size > 0 && (atLimit || released.size >= Math.max(limit, 16))
        if (!atLimit && !pruneReleased) {
          holders.add(run)
          acquiredVersion.set(run, ++version)
          await state.storage.put(holdersKey, [...holders])
          return true
        }
        probeVersion = version
        holdersToProbe = atLimit ? [...holders] : []
        releasedToProbe = pruneReleased ? [...released] : []
        return undefined
      })
      if (initial !== undefined) return initial

      for (;;) {
        const probeIds = [...new Set([...holdersToProbe, ...releasedToProbe])]
        const ended = await probeRuns(probeIds, binding)
        for (const id of holdersToProbe) probedHolders.add(id)
        const probedAt = probeVersion

        const outcome = await withMutationLock(async () => {
          let holdersChanged = false
          let releasedChanged = false
          for (const id of ended) {
            if (holders.has(id) && (acquiredVersion.get(id) ?? 0) <= probedAt) {
              holders.delete(id)
              acquiredVersion.delete(id)
              holdersChanged = true
            }
            if (released.has(id) && (releasedVersion.get(id) ?? 0) <= probedAt) {
              released.delete(id)
              releasedVersion.delete(id)
              releasedChanged = true
            }
          }
          if (holders.has(run)) {
            if (holdersChanged || releasedChanged) {
              version++
              await Promise.all([
                ...(holdersChanged ? [state.storage.put(holdersKey, [...holders])] : []),
                ...(releasedChanged ? [state.storage.put(releasedKey, [...released])] : []),
              ])
            }
            return true
          }
          if (holders.size < limit) {
            holders.add(run)
            acquiredVersion.set(run, ++version)
            await Promise.all([
              state.storage.put(holdersKey, [...holders]),
              ...(releasedChanged ? [state.storage.put(releasedKey, [...released])] : []),
            ])
            return true
          }
          const unprobed = [...holders].filter(id => !probedHolders.has(id))
          if (unprobed.length) {
            probeVersion = version
            holdersToProbe = unprobed
            releasedToProbe = []
            return undefined
          }
          if (holdersChanged || releasedChanged) {
            version++
            await Promise.all([
              ...(holdersChanged ? [state.storage.put(holdersKey, [...holders])] : []),
              ...(releasedChanged ? [state.storage.put(releasedKey, [...released])] : []),
            ])
          }
          return false
        })
        if (outcome !== undefined) return outcome
      }
    },
    holds: async (run: string): Promise<boolean> => {
      await ensureHydrated()
      return holders.has(run) || released.has(run)
    },
    release: async (run: string): Promise<void> => {
      await ensureHydrated()
      await withMutationLock(async () => {
        if (!holders.has(run)) return
        holders.delete(run)
        acquiredVersion.delete(run)
        released.add(run)
        releasedVersion.set(run, ++version)
        await Promise.all([
          state.storage.put(holdersKey, [...holders]),
          state.storage.put(releasedKey, [...released]),
        ])
      })
    },
  }
}

/**
 * The place of the Cloudflare instance `run` in the count of the Workflow `name`. `terminate()` stops the code of a
 * canceled instance, so the counter needs no mark: `enter()` only checks that the instance still holds its place.
 */
export function createCloudflareConcurrencySlots(env: Record<string, unknown>, name: string, run: string | undefined, binding: string): WorkflowConcurrencySlots {
  const namespace = env[cloudflareConcurrencyBinding]
  if (!isCounterNamespace(namespace)) throw workflowErrorDiagnostics.WORKFLOW_CONCURRENCY_BINDING_MISSING({ name })
  if (!run) throw invariantError(`Cloudflare started the Workflow ${JSON.stringify(name)} without an instance id.`)
  const counter = () => namespace.get(namespace.idFromName(name))
  return {
    acquire: async limit => await counter().acquire(run, limit, binding),
    enter: async () => await counter().holds(run),
    leave: async () => {},
    release: async () => await counter().release(run),
  }
}
