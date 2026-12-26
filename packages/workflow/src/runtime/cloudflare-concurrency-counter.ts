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
  const live = async (runs: string[], binding: string) => {
    const instances = instancesOf(binding)
    const ended = await Promise.all(runs.map(async run => await hasEnded(instances, run)))
    return runs.filter((_run, index) => !ended[index])
  }
  return {
    acquire: async (run: string, limit: number, binding: string): Promise<boolean> => await state.blockConcurrencyWhile(async () => {
      let [holders, released] = await Promise.all([readRuns(state.storage, holdersKey), readRuns(state.storage, releasedKey)])
      if (holders.includes(run)) return true
      if (released.includes(run)) {
        released = released.filter(id => id !== run)
        await state.storage.put(releasedKey, released)
      }
      const atLimit = holders.length >= limit
      const pruneReleased = released.length > 0 && (atLimit || released.length >= Math.max(limit, 16))
      if (atLimit && pruneReleased) {
        const [nextReleased, nextHolders] = await Promise.all([live(released, binding), live(holders, binding)])
        await state.storage.put(releasedKey, nextReleased)
        holders = nextHolders
      }
      else if (pruneReleased) {
        await state.storage.put(releasedKey, await live(released, binding))
      }
      else if (atLimit) {
        holders = await live(holders, binding)
      }
      if (holders.length >= limit) {
        await state.storage.put(holdersKey, holders)
        return false
      }
      await state.storage.put(holdersKey, [...holders, run])
      return true
    }),
    holds: async (run: string): Promise<boolean> => [...await readRuns(state.storage, holdersKey), ...await readRuns(state.storage, releasedKey)].includes(run),
    release: async (run: string): Promise<void> => await state.blockConcurrencyWhile(async () => {
      const holders = await readRuns(state.storage, holdersKey)
      if (!holders.includes(run)) return
      await state.storage.put(holdersKey, holders.filter(holder => holder !== run))
      await state.storage.put(releasedKey, [...await readRuns(state.storage, releasedKey), run])
    }),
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
