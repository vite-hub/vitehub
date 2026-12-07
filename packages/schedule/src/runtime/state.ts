import { AsyncLocalStorage } from "node:async_hooks"

import { createMemoryScheduleRunStore } from "./store.ts"
import { isRecordOrFunction as isObjectRecord } from "@vite-hub/internal/object"

import type { OccurrenceClaims } from "./claims.ts"
import type { ScheduleDefinition, ScheduleDefinitionRegistry, ScheduleRegistryDefinition, ScheduleRunStore, StartedScheduleStore } from "../types.ts"

type ProcessScheduleTimingRecord = Pick<ScheduleDefinition, "cron" | "timeZone">

interface HostScheduleInventory {
  timings: Readonly<Record<string, { cron: string, timeZone?: string }>>
  registry?: ScheduleDefinitionRegistry
}

/** What `useSchedule(name).start()` and the started-Schedule tick use. The generated Nitro plugin installs it. */
export interface StartedScheduleRuntime {
  /** How far back the first tick after a start runs cron minutes that no tick checked. */
  catchUpMs: number
  /** Last minute, in epoch milliseconds, that a tick of this process checked. */
  checkedThrough?: number
  /** Occurrences that another process held at a tick, by run id. The next tick tries them again. */
  held?: Map<string, { scheduledAt: Date, scheduleId: string }>
  /** The cause that each failing started Schedule last logged, by id. A held occurrence fails again each tick. */
  failing?: Map<string, string>
  /** Schedule Definitions without `cron`, by name. */
  registry: ScheduleDefinitionRegistry
  store: StartedScheduleStore
}

let runtimeRegistry: ScheduleDefinitionRegistry | undefined
let hostInventory: HostScheduleInventory | undefined
const processDefinitions = new Set<ReadonlyMap<string, ProcessScheduleTimingRecord>>()
let runtimeRegistryVersion = 0
let runStore: ScheduleRunStore | undefined
let startedRuntime: StartedScheduleRuntime | undefined
let processRuntimeInstallation: Promise<{ error: unknown } | undefined> | undefined
let occurrenceClaims: OccurrenceClaims | undefined
const loadedRegistryEntries = new Map<string, ScheduleRegistryDefinition | undefined>()
const loadingRegistryEntries = new Map<string, {
  promise: Promise<ScheduleRegistryDefinition | undefined>
  version: number
}>()
const loadingRegistryStorage = new AsyncLocalStorage<Set<string>>()

function isScheduleDefinition(value: unknown): value is ScheduleRegistryDefinition {
  return isObjectRecord(value)
    && Object.hasOwn(value, "handler")
    && typeof Reflect.get(value, "handler") === "function"
}

export function setScheduleRuntimeRegistry(registry: ScheduleDefinitionRegistry | undefined): void {
  runtimeRegistry = registry
  runtimeRegistryVersion++
  loadedRegistryEntries.clear()
  loadingRegistryEntries.clear()
}

export function getScheduleRuntimeRegistry(): ScheduleDefinitionRegistry | undefined {
  return runtimeRegistry
}

/** Publish only ready runtimes, retaining earlier snapshots until their controllers close. */
export function registerProcessScheduleDefinitions(definitions: ReadonlyMap<string, ProcessScheduleTimingRecord>): () => void {
  processDefinitions.add(definitions)
  return () => { processDefinitions.delete(definitions) }
}

export function getProcessScheduleDefinitions(): ReadonlyMap<string, ProcessScheduleTimingRecord> | undefined {
  return [...processDefinitions].at(-1)
}

/** Records the installation that `waitForProcessScheduleRuntime()` waits for. */
export function setProcessScheduleRuntimeInstallation(installation: Promise<unknown>): void {
  processRuntimeInstallation = installation.then(() => undefined, error => ({ error }))
}

/**
 * Waits until the first Process Runtime has installed, and throws its failure. Code that reads what the installation
 * publishes calls it. It returns at once when no Process Runtime installs, or when one is ready: a replacement that
 * installs later does not hold it.
 */
export async function waitForProcessScheduleRuntime(): Promise<void> {
  if (processDefinitions.size > 0) return
  const failed = await processRuntimeInstallation
  if (failed) throw failed.error
}

export function setHostScheduleInventory(inventory: HostScheduleInventory): void {
  hostInventory = inventory
}

export function getHostScheduleInventory(): HostScheduleInventory | undefined {
  return hostInventory
}

export function setScheduleRunStore(store: ScheduleRunStore | undefined): void {
  runStore = store
}

export function getScheduleRunStore(): ScheduleRunStore {
  return runStore ??= createMemoryScheduleRunStore()
}

/** Installs the claims that make each occurrence run in one process only. The Process Runtime installs them. */
export function setScheduleOccurrenceClaims(claims: OccurrenceClaims | undefined): void {
  occurrenceClaims = claims
}

export function getScheduleOccurrenceClaims(): OccurrenceClaims | undefined {
  return occurrenceClaims
}

export function setStartedScheduleRuntime(runtime: StartedScheduleRuntime | undefined): void {
  startedRuntime = runtime
}

export function getStartedScheduleRuntime(): StartedScheduleRuntime | undefined {
  return startedRuntime
}

export async function loadScheduleDefinition(name: string): Promise<ScheduleRegistryDefinition | undefined> {
  const entry = runtimeRegistry && Object.hasOwn(runtimeRegistry, name) ? runtimeRegistry[name] : undefined
  if (typeof entry !== "function") {
    return undefined
  }

  if (loadedRegistryEntries.has(name)) {
    return loadedRegistryEntries.get(name)
  }

  const activeLoads = loadingRegistryStorage.getStore()
  const inFlightEntry = loadingRegistryEntries.get(name)
  if (inFlightEntry) {
    if (activeLoads?.has(name)) return undefined
    const loaded = await inFlightEntry.promise
    return inFlightEntry.version === runtimeRegistryVersion ? loaded : undefined
  }

  const loadingVersion = runtimeRegistryVersion
  const nextActiveLoads = new Set(activeLoads)
  nextActiveLoads.add(name)
  const loadingEntry = Promise.resolve().then(() => loadingRegistryStorage.run(nextActiveLoads, async () => {
    const loaded = await entry()
    if (isScheduleDefinition(loaded)) {
      return loaded
    }
    if (isObjectRecord(loaded) && Object.hasOwn(loaded, "default")) {
      const definition = Reflect.get(loaded, "default")
      if (isScheduleDefinition(definition)) return definition
    }
    return undefined
  }))
  loadingRegistryEntries.set(name, { promise: loadingEntry, version: loadingVersion })
  try {
    const loaded = await loadingEntry
    if (loadingVersion === runtimeRegistryVersion) {
      loadedRegistryEntries.set(name, loaded)
      return loaded
    }
    return undefined
  }
  finally {
    if (loadingRegistryEntries.get(name)?.promise === loadingEntry) {
      loadingRegistryEntries.delete(name)
    }
  }
}

export function resetScheduleRuntime(): void {
  runtimeRegistry = undefined
  hostInventory = undefined
  processDefinitions.clear()
  runtimeRegistryVersion++
  runStore = undefined
  startedRuntime = undefined
  processRuntimeInstallation = undefined
  occurrenceClaims = undefined
  loadedRegistryEntries.clear()
  loadingRegistryEntries.clear()
}
