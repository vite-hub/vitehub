import { AsyncLocalStorage } from "node:async_hooks"

import type { ResolvedWorkflowOptions, WorkflowDefinition, WorkflowDefinitionRegistry } from "../types.ts"
import { workflowErrorDiagnostics } from "../error-diagnostics.ts"
import { setWorkflowDevRecorder } from "./dev-recorder.ts"
import { resetInlineWorkflowRuns } from "./inline.ts"

/** @internal Host helpers for ViteHub packages, kept out of the root of `@vite-hub/workflow`. */
export { getCloudflareWorkflowBindingName } from "../integrations/cloudflare.ts"
export type { CloudflareWorkflowBinding, CloudflareWorkflowInstance, WorkflowProviderStep } from "../types.ts"

const RUNS_LIMIT = 1024
const RUNS_TTL_MS = 5 * 60 * 1000

let runtimeConfig: false | ResolvedWorkflowOptions | undefined
let runtimeRegistry: WorkflowDefinitionRegistry | undefined
const inlineRegistry = new Map<string, WorkflowDefinition>()
const loadingRegistryEntries = new Map<string, Promise<WorkflowDefinition | undefined>>()
const loadedRegistryEntries = new Map<string, WorkflowDefinition | undefined>()
let runtimeRegistryGeneration = 0
let fallbackEvent: unknown
const eventStorage = new AsyncLocalStorage<unknown>()
const requestStorage = new AsyncLocalStorage<unknown>()
const loadingRegistryStorage = new AsyncLocalStorage<Set<string>>()

export interface WorkflowRunState<TResult = unknown> {
  error?: unknown
  expiresAt?: number
  payload?: unknown
  promise: Promise<{ result?: TResult, status: "completed" | "failed", error?: unknown }>
  result?: TResult
  /** Set while a delayed inline run waits for its start time, in milliseconds. The run reports `queued` until then. */
  startAt?: number
  status: "running" | "completed" | "failed"
}

type ActiveRunReference = WeakRef<WorkflowRunState> | WorkflowRunState
const runs = new Map<string, ActiveRunReference>()
const inFlightRuns = new Map<string, WorkflowRunState>()
const fallbackRunKeys = new Set<string>()
let collectedRuns: FinalizationRegistry<{ key: string, reference: WeakRef<WorkflowRunState> }> | undefined
const completedRuns = new Map<string, WorkflowRunState>()

function isWeakReference(reference: ActiveRunReference): reference is WeakRef<WorkflowRunState> {
  return reference !== null && "deref" in reference
}

function getRunKey(name: string, id: string): string {
  return JSON.stringify([name, id])
}

function pruneWorkflowRuns(): void {
  const now = Date.now()
  for (const [key, run] of completedRuns) {
    if (run.expiresAt && run.expiresAt <= now) {
      completedRuns.delete(key)
    }
  }
  while (completedRuns.size > RUNS_LIMIT) {
    completedRuns.delete(completedRuns.keys().next().value!)
  }
}

export function setWorkflowRuntimeConfig(config: false | ResolvedWorkflowOptions | undefined): void {
  runtimeConfig = config
}

export function getWorkflowRuntimeConfig(): false | ResolvedWorkflowOptions | undefined {
  return runtimeConfig
}

export function setWorkflowRuntimeRegistry(registry: WorkflowDefinitionRegistry | undefined): void {
  if (runtimeRegistry !== registry) loadingRegistryEntries.clear()
  runtimeRegistryGeneration++
  runtimeRegistry = registry
  loadedRegistryEntries.clear()
}

export function getWorkflowRuntimeRegistry(): WorkflowDefinitionRegistry | undefined {
  return runtimeRegistry
}

export function getInlineWorkflowDefinitions(): ReadonlyMap<string, WorkflowDefinition> {
  return inlineRegistry
}

/** @internal Registers a Workflow Definition that is not a discovered file, such as the Workflow of an Agent turn. */
export function registerInlineWorkflowDefinition(name: string, definition: WorkflowDefinition): void {
  if (!name || typeof name !== "string") {
    throw workflowErrorDiagnostics.WORKFLOW_R0023({ message: "An inline Workflow requires a name." })
  }
  const existing = inlineRegistry.get(name)
  if (existing && existing !== definition) {
    throw workflowErrorDiagnostics.WORKFLOW_R0024({ message: `Duplicate workflow name "${name}" from inline definitions.` })
  }
  inlineRegistry.set(name, definition)
}

function enterStorage(storage: AsyncLocalStorage<unknown>, event: unknown): void {
  try {
    storage.enterWith(event)
  }
  catch {
    // AsyncLocalStorage.enterWith is unsupported on some edge runtimes.
  }
}

export function enterWorkflowRuntimeEvent(event: unknown): void {
  fallbackEvent = event
  enterStorage(eventStorage, event)
}

export function getWorkflowRuntimeEvent(): unknown {
  return eventStorage.getStore() ?? fallbackEvent
}

export function runWithWorkflowRequestEvent<T>(event: unknown, next: () => T): T {
  return requestStorage.run(event, next)
}

/**
 * The event of the current request or runtime scope, without the provider fallback.
 */
export function getWorkflowRequestEvent(): unknown {
  return requestStorage.getStore() ?? eventStorage.getStore()
}

export async function runWithWorkflowRuntimeEvent<T>(event: unknown, run: () => T | Promise<T>): Promise<T> {
  return await eventStorage.run(event, run)
}

export async function loadWorkflowDefinition(name: string): Promise<WorkflowDefinition | undefined> {
  const generation = runtimeRegistryGeneration
  const inlineDefinition = inlineRegistry.get(name)
  const entry = runtimeRegistry && Object.hasOwn(runtimeRegistry, name) ? runtimeRegistry[name] : undefined

  if (entry && loadedRegistryEntries.has(name)) {
    return loadedRegistryEntries.get(name)
  }

  if (inlineDefinition) {
    if (entry) {
      throw workflowErrorDiagnostics.WORKFLOW_R0025({ message: `Duplicate workflow name "${name}" from inline and discovered definitions.` })
    }
    return inlineDefinition
  }

  if (!entry) {
    return undefined
  }

  const activeLoads = loadingRegistryStorage.getStore()
  const inFlightEntry = loadingRegistryEntries.get(name)
  if (inFlightEntry) {
    return activeLoads?.has(name) ? undefined : await inFlightEntry
  }

  const nextActiveLoads = new Set(activeLoads)
  nextActiveLoads.add(name)
  const loadingEntry = Promise.resolve().then(() => loadingRegistryStorage.run(nextActiveLoads, async () => {
    const loaded: unknown = await entry()
    if (!loaded || typeof loaded !== "object") {
      return undefined
    }
    // SAFETY: Registry module exports are validated as WorkflowDefinitions at this boundary.
    const definition = ("default" in loaded ? loaded.default : loaded) as WorkflowDefinition | undefined
    return definition && typeof definition.run === "function" ? definition : undefined
  }))
  loadingRegistryEntries.set(name, loadingEntry)
  try {
    const loaded = await loadingEntry
    if (generation === runtimeRegistryGeneration && loadingRegistryEntries.get(name) === loadingEntry) {
      loadedRegistryEntries.set(name, loaded)
    }
    return loaded
  }
  finally {
    if (loadingRegistryEntries.get(name) === loadingEntry) {
      loadingRegistryEntries.delete(name)
    }
  }
}

export function setWorkflowRun<TResult = unknown>(
  name: string,
  id: string,
  promise: Promise<{ result?: TResult, status: "completed" | "failed", error?: unknown }>,
  payload?: unknown,
  retainInFlight = false,
): WorkflowRunState<TResult> {
  pruneWorkflowRuns()
  const key = getRunKey(name, id)
  const canUseWeakReferences = globalThis.WeakRef !== undefined && globalThis.FinalizationRegistry !== undefined
  if (canUseWeakReferences) {
    collectedRuns ??= new FinalizationRegistry(({ key, reference }) => {
      if (runs.get(key) === reference) runs.delete(key)
    })
  }
  const previous = runs.get(key)
  if (previous && canUseWeakReferences) collectedRuns?.unregister(previous)
  fallbackRunKeys.delete(key)
  completedRuns.delete(key)
  const state: WorkflowRunState<TResult> = {
    payload,
    promise: promise.then((resolved) => {
      state.status = resolved.status
      state.result = resolved.result
      state.error = resolved.error
      state.expiresAt = Date.now() + RUNS_TTL_MS
      if (inFlightRuns.get(key) === state) inFlightRuns.delete(key)
      const active = runs.get(key)
      const activeState = active && isWeakReference(active) ? active.deref() : active
      if (activeState === state) {
        runs.delete(key)
        fallbackRunKeys.delete(key)
        if (isWeakReference(reference)) collectedRuns?.unregister(reference)
        completedRuns.set(key, state)
        pruneWorkflowRuns()
      }
      return resolved
    }),
    status: "running",
  }
  const reference: ActiveRunReference = canUseWeakReferences ? new WeakRef(state) : state
  runs.set(key, reference)
  if (retainInFlight) inFlightRuns.set(key, state)
  if (isWeakReference(reference)) collectedRuns?.register(state, { key, reference }, reference)
  else {
    fallbackRunKeys.add(key)
    while (fallbackRunKeys.size > RUNS_LIMIT) {
      const oldest = fallbackRunKeys.values().next().value!
      fallbackRunKeys.delete(oldest)
      runs.delete(oldest)
      inFlightRuns.delete(oldest)
    }
  }
  return state
}

export function getWorkflowRunState(name: string, id: string): WorkflowRunState | undefined {
  pruneWorkflowRuns()
  const key = getRunKey(name, id)
  const inFlight = inFlightRuns.get(key)
  if (inFlight) return inFlight
  const reference = runs.get(key)
  const state = reference && isWeakReference(reference) ? reference.deref() : reference
  if (reference && !state) {
    runs.delete(key)
    if (isWeakReference(reference)) collectedRuns?.unregister(reference)
  }
  return state ?? completedRuns.get(key)
}

export function resetWorkflowRuntime(): void {
  runtimeRegistryGeneration++
  runtimeConfig = undefined
  runtimeRegistry = undefined
  inlineRegistry.clear()
  loadingRegistryEntries.clear()
  loadedRegistryEntries.clear()
  fallbackEvent = undefined
  for (const reference of runs.values()) {
    if (isWeakReference(reference)) collectedRuns?.unregister(reference)
  }
  runs.clear()
  inFlightRuns.clear()
  fallbackRunKeys.clear()
  completedRuns.clear()
  resetInlineWorkflowRuns()
  setWorkflowDevRecorder(undefined)
}
