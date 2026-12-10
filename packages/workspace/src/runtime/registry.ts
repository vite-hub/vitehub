import runtimeRegistry from "#vitehub-workspace-registry"

import type { WorkspaceDefinitionInput, WorkspaceStoreOptions } from "../core/types.ts"

export { setWorkspaceRuntimeConfig } from "./config.ts"

export type WorkspaceRegistryModule = {
  default?: WorkspaceDefinitionInput
}

/** The Store that the build read from the Definition source. `null` means the Definition sets no Store. */
export type WorkspaceRegistryStaticStore = { store?: WorkspaceStoreOptions | null }

export type WorkspaceRegistry = Record<string, (() => Promise<WorkspaceRegistryModule>) & WorkspaceRegistryStaticStore>
export type WorkspaceRegistryLoader = (() => WorkspaceRegistryModule | Promise<WorkspaceRegistryModule>) & WorkspaceRegistryStaticStore

const workspaceRuntimeRegistryKey = Symbol.for("vitehub.workspace.runtimeRegistry")

interface WorkspaceRuntimeRegistryState {
  loaders: Record<string, WorkspaceRegistryLoader>
  version: number
}

type WorkspaceRuntimeRegistryGlobal = typeof globalThis & Record<symbol, WorkspaceRuntimeRegistryState | undefined>

export function workspaceRuntimeRegistryState(): Readonly<WorkspaceRuntimeRegistryState> {
  const scope = globalThis as WorkspaceRuntimeRegistryGlobal
  return scope[workspaceRuntimeRegistryKey] ??= { loaders: runtimeRegistry, version: 0 }
}

export function setWorkspaceRuntimeRegistry(registry: WorkspaceRuntimeRegistryState["loaders"]): void {
  const scope = globalThis as WorkspaceRuntimeRegistryGlobal
  scope[workspaceRuntimeRegistryKey] = { loaders: registry, version: workspaceRuntimeRegistryState().version + 1 }
}

export function resetWorkspaceRuntimeRegistry(): void {
  setWorkspaceRuntimeRegistry(runtimeRegistry)
}
