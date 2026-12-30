import { getViteHubErrorShape, isRuntimeDiagnostic } from "@vite-hub/runtime"

import { workspaceNotFoundError } from "./errors.ts"
import type { ValidatedWorkspaceName, Workspace, WorkspaceDefinition, WorkspaceDefinitionInput } from "./types.ts"
import { createWorkspace } from "./workspace.ts"
import { resetWorkspaceRuntimeRegistry, setWorkspaceRuntimeRegistry, workspaceRuntimeRegistryState, type WorkspaceRegistry, type WorkspaceRegistryLoader } from "../runtime/registry.ts"
import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"

export type { WorkspaceRegistry, WorkspaceRegistryModule } from "../runtime/registry.ts"

const workspaceRegistryStateKey = Symbol.for("vitehub.workspace.registryState")

interface WorkspaceRegistryState {
  loadingDefinitions: Map<string, {
    consumers: number
    generation: number
    load: WorkspaceRegistryLoader
    promise: Promise<WorkspaceDefinition>
  }>
  loadGenerations: Map<string, number>
  loadedDefinitions: Map<string, WorkspaceDefinition>
  registeredDefinitions: Map<string, WorkspaceDefinition>
  registryVersion: number
  scopedDefinitions: Map<string, Map<string, WorkspaceDefinition>>
}

type WorkspaceRegistryGlobal = typeof globalThis & Record<symbol, WorkspaceRegistryState | undefined>

function workspaceRegistryState(): WorkspaceRegistryState {
  // SAFETY: Registry normalization establishes the asserted Workspace definition contract.
  const scope = globalThis as WorkspaceRegistryGlobal
  scope[workspaceRegistryStateKey] ??= {
    loadingDefinitions: new Map(),
    loadGenerations: new Map<string, number>(),
    loadedDefinitions: new Map<string, WorkspaceDefinition>(),
    registeredDefinitions: new Map<string, WorkspaceDefinition>(),
    registryVersion: workspaceRuntimeRegistryState().version,
    scopedDefinitions: new Map(),
  }
  const state = scope[workspaceRegistryStateKey]
  state.loadingDefinitions ??= new Map()
  state.loadGenerations ??= new Map<string, number>()
  state.scopedDefinitions ??= new Map()
  const { version } = workspaceRuntimeRegistryState()
  if (state.registryVersion !== version) {
    invalidateWorkspaceLoads(state)
    state.loadedDefinitions.clear()
    state.registryVersion = version
  }
  return state
}

function pickWorkspaceFields(definition: WorkspaceDefinitionInput | Record<string, unknown>): WorkspaceDefinitionInput {
  // SAFETY: Agent-wrapped definitions keep WorkspaceDefinitionInput fields alongside extra agent properties stripped below.
  const record = definition as WorkspaceDefinitionInput & Record<string, unknown>
  const {
    __vitehubWorkspaceAgent: _agent,
    __vitehubWorkspaceAgentOptions: _agentOptions,
    description: _description,
    fallback: _fallback,
    instructions: _instructions,
    model: _model,
    name: _agentName,
    resolve: _resolve,
    run: _run,
    stepLimit: _stepLimit,
    workspace: _workspace,
    ...workspace
  } = record
  return workspace
}

/**
 * The error for a failed loader of the generated Workspace registry. The registry runs plain source text without the
 * Workspace catalog, so its own failures and the errors of the Definition module get a code here. A coded error passes.
 */
export function workspaceRegistryLoadError(workspace: string, error: unknown): unknown {
  if (isRuntimeDiagnostic(error) || getViteHubErrorShape(error)) return error
  const reason = error instanceof Error ? error.message : String(error)
  return workspaceErrorDiagnostics.WORKSPACE_REGISTRY_LOAD_FAILED({ reason, workspace, cause: error })
}

export function normalizeWorkspaceDefinition(name: string, definition: WorkspaceDefinitionInput | undefined): WorkspaceDefinition {
  if (!definition) throw workspaceNotFoundError(name)
  // SAFETY: Workspace agent definitions attach their workspace option under __vitehubWorkspaceAgentOptions.
  const workspaceAgentOptions = (definition as { __vitehubWorkspaceAgentOptions?: { workspace?: string | WorkspaceDefinitionInput } }).__vitehubWorkspaceAgentOptions
  if (workspaceAgentOptions?.workspace) {
    const injectedWorkspace = pickWorkspaceFields(definition)
    const configuredWorkspace = typeof workspaceAgentOptions.workspace === "string" ? {} : workspaceAgentOptions.workspace
    const sources = mergeWorkspaceSources(injectedWorkspace.sources, configuredWorkspace.sources)
    const normalizedWorkspace: WorkspaceDefinition = {
      ...injectedWorkspace,
      ...configuredWorkspace,
      rootDir: configuredWorkspace.rootDir ?? injectedWorkspace.rootDir,
      sourceRootDir: configuredWorkspace.sourceRootDir ?? injectedWorkspace.sourceRootDir,
      name,
    }
    if (sources) normalizedWorkspace.sources = sources
    return normalizedWorkspace
  }
  if ("name" in definition) {
    throw workspaceErrorDiagnostics.WORKSPACE_R0021({ message: `[vitehub] Workspace definition "${name}" must not declare a name. Workspace names are inferred from filenames.` })
  }
  return { ...pickWorkspaceFields(definition), name }
}

function mergeWorkspaceSources(
  injected: WorkspaceDefinitionInput["sources"] | undefined,
  configured: WorkspaceDefinitionInput["sources"] | undefined,
): WorkspaceDefinitionInput["sources"] | undefined {
  if (!injected && !configured) return undefined
  return { ...injected, ...configured }
}

export function registerWorkspace(name: string, definition: WorkspaceDefinitionInput): WorkspaceDefinition {
  if (!name || typeof name !== "string") {
    throw workspaceErrorDiagnostics.WORKSPACE_R0022({ message: "[vitehub] registerWorkspace requires a string name." })
  }
  const registered = normalizeWorkspaceDefinition(name, definition)
  workspaceRegistryState().registeredDefinitions.set(name, registered)
  return registered
}

/** Replace one generated catalog's definitions without replacing application registrations. */
export function setWorkspaceRuntimeDefinitions(scope: string, definitions: Record<string, WorkspaceDefinitionInput>): void {
  const normalized = new Map(Object.entries(definitions).map(([name, definition]) => [name, normalizeWorkspaceDefinition(name, definition)]))
  const state = workspaceRegistryState()
  if (normalized.size) state.scopedDefinitions.set(scope, normalized)
  else state.scopedDefinitions.delete(scope)
}

export function setWorkspaceRegistry(registry: WorkspaceRegistry): void {
  setWorkspaceRuntimeRegistry(registry)
  workspaceRegistryState()
}

export function resetWorkspaceRegistry(): void {
  resetWorkspaceRuntimeRegistry()
  workspaceRegistryState()
}

function invalidateWorkspaceLoads(state: WorkspaceRegistryState): void {
  for (const [name, loading] of state.loadingDefinitions) {
    if (state.loadGenerations.get(name) === loading.generation) {
      state.loadGenerations.set(name, loading.generation + 1)
    }
  }
  state.loadingDefinitions.clear()
}

/** The Definition that is known without a load. For a lazy registry entry, only the Store that the build read. */
export function peekWorkspaceStoreDefinition(name: string): WorkspaceDefinition | undefined {
  const state = workspaceRegistryState()
  const registered = state.registeredDefinitions.get(name)
  if (registered) return registered
  for (const definitions of state.scopedDefinitions.values()) {
    const definition = definitions.get(name)
    if (definition) return definition
  }
  const loaded = state.loadedDefinitions.get(name)
  if (loaded) return loaded
  const store = workspaceRuntimeRegistryState().loaders[name]?.store
  if (store === undefined) return
  return store ? { name, store } : { name }
}

async function resolveWorkspaceDefinition(name: string, abortSignal?: AbortSignal): Promise<WorkspaceDefinition> {
  const state = workspaceRegistryState()
  const registered = state.registeredDefinitions.get(name)
  if (registered) return registered
  for (const definitions of state.scopedDefinitions.values()) {
    const definition = definitions.get(name)
    if (definition) return definition
  }
  const existing = state.loadedDefinitions.get(name)
  if (existing) return existing

  const load = workspaceRuntimeRegistryState().loaders[name]
  if (!load) throw workspaceNotFoundError(name)

  let loading = state.loadingDefinitions.get(name)
  if (!loading || loading.load !== load) {
    const generation = (state.loadGenerations.get(name) ?? 0) + 1
    state.loadGenerations.set(name, generation)
    const promise = (async () => load())().catch((error: unknown) => {
      throw workspaceRegistryLoadError(name, error)
    }).then((mod) => {
      const definition = normalizeWorkspaceDefinition(name, mod.default)
      if (state.loadGenerations.get(name) === generation && workspaceRuntimeRegistryState().loaders[name] === load) {
        state.loadedDefinitions.set(name, definition)
      }
      return definition
    })
    loading = { consumers: 0, generation, load, promise }
    state.loadingDefinitions.set(name, loading)
    void promise.finally(() => {
      if (state.loadingDefinitions.get(name) === loading) state.loadingDefinitions.delete(name)
    }).catch(() => {})
  }

  loading.consumers++
  let aborted = false
  let rejectAbort!: (reason?: unknown) => void
  const abort = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
  const onAbort = () => {
    aborted = true
    rejectAbort(abortSignal?.reason)
  }
  if (abortSignal?.aborted) onAbort()
  else abortSignal?.addEventListener("abort", onAbort, { once: true })
  try {
    if (!abortSignal) return await loading.promise
    return await Promise.race([loading.promise, abort])
  }
  finally {
    abortSignal?.removeEventListener("abort", onAbort)
    loading.consumers--
    if (aborted && loading.consumers === 0 && state.loadingDefinitions.get(name) === loading) {
      state.loadingDefinitions.delete(name)
      if (state.loadGenerations.get(name) === loading.generation) {
        state.loadGenerations.set(name, loading.generation + 1)
      }
    }
  }
}

/** Whether a Workspace Definition has this name. Use it to check a name that comes from a request or a database. */
export function isWorkspaceName(name: string): name is ValidatedWorkspaceName {
  const state = workspaceRegistryState()
  return state.registeredDefinitions.has(name)
    || [...state.scopedDefinitions.values()].some(definitions => definitions.has(name))
    || Object.hasOwn(workspaceRuntimeRegistryState().loaders, name)
}

export async function resolveRegisteredWorkspaceDefinition(name: string, abortSignal?: AbortSignal): Promise<WorkspaceDefinition> {
  return resolveWorkspaceDefinition(name, abortSignal)
}

export async function useRegisteredWorkspace(name: string, options: { reuseStartupSnapshots?: boolean, partition?: string } = {}): Promise<Workspace> {
  const definition = await resolveWorkspaceDefinition(name)
  return createWorkspace(definition, options)
}
