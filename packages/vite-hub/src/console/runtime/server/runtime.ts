import { installOperationRegistryLoader } from "@vite-hub/internal/operation-registry"

import type { CollectedConsoleSection } from "@vite-hub/internal/operation-console-sections"
import type { ConsoleViewerBundle } from "../definitions.ts"
import type { ConsoleOperationContribution } from "./operation-contributions.ts"

/** A lazy runtime subsystem that the generated Console app module installs on demand. */
export type ConsoleRuntimePart = "agents" | "blob" | "databases" | "definitions" | "documents" | "env" | "schedules"

const allConsoleRuntimeParts: readonly ConsoleRuntimePart[] = ["agents", "blob", "databases", "definitions", "documents", "env", "schedules"]

/** Build-time Agent metadata used to avoid loading user Agent modules when `sections.list` can answer without them. */
export interface ConsoleRuntimeAgentHints {
  count: number
  hasColocatedSkills?: boolean
}

/** One lazily loaded Console operation source, indexed by operation namespace prefix (before the first `.`). */
export interface ConsoleRuntimeOperationEntry {
  load: () => Promise<ConsoleOperationContribution>
  namespaces?: readonly string[]
  parts?: readonly ConsoleRuntimePart[]
}

type ConsoleOperationsInstaller = Pick<
  typeof import("./operation-contributions.ts"),
  "consoleOperationRegistry" | "installConsoleOperations" | "isHeldBackConsoleOperation"
>

/** Granular Console runtime descriptor installed by generated `#vitehub/console/app` output. */
export interface ConsoleRuntimeDescriptor {
  agentHints?: ConsoleRuntimeAgentHints
  operations: {
    entries: readonly ConsoleRuntimeOperationEntry[]
    invoke?: boolean
    loadInstaller: () => Promise<ConsoleOperationsInstaller>
    sections?: readonly CollectedConsoleSection[]
    viewers?: readonly ConsoleViewerBundle[]
  }
  parts?: Partial<Record<ConsoleRuntimePart, () => Promise<() => void | Promise<void>>>>
}

interface LegacyConsoleRuntimeState {
  kind: "legacy"
  load: () => Promise<() => void>
  pending?: Promise<void>
}

interface GranularConsoleRuntimeState {
  descriptor: ConsoleRuntimeDescriptor
  entryPending: Map<number, Promise<ConsoleOperationContribution>>
  installedEntryCount?: number
  installerPending?: Promise<ConsoleOperationsInstaller>
  kind: "granular"
  loadedEntries: Map<number, ConsoleOperationContribution>
  partLoaded: Set<ConsoleRuntimePart>
  partPending: Map<ConsoleRuntimePart, Promise<void>>
}

type ConsoleRuntimeState = LegacyConsoleRuntimeState | GranularConsoleRuntimeState

const runtimeKey: unique symbol = Symbol.for("vitehub.console.runtime")
// SAFETY: This module owns the process slot shared by separately bundled generated plugins and Console routes.
const scope = globalThis as typeof globalThis & { [runtimeKey]?: ConsoleRuntimeState }

function operationNamespace(name: string): string {
  const dot = name.indexOf(".")
  return dot === -1 ? name : name.slice(0, dot)
}

function isLegacyLoader(runtime: (() => Promise<() => void>) | ConsoleRuntimeDescriptor): runtime is () => Promise<() => void> {
  return typeof runtime === "function"
}

/**
 * The generated Console app module calls this when it loads. Accepts either a granular descriptor with per-namespace
 * operation loaders and per-subsystem part loaders, or a single loader function for tests and direct callers.
 */
export function installConsoleRuntime(runtime: (() => Promise<() => void>) | ConsoleRuntimeDescriptor): void {
  scope[runtimeKey] = isLegacyLoader(runtime)
    ? { kind: "legacy", load: runtime }
    : {
        descriptor: runtime,
        entryPending: new Map(),
        kind: "granular",
        loadedEntries: new Map(),
        partLoaded: new Set(),
        partPending: new Map(),
      }
  installOperationRegistryLoader(loadConsoleOperations)
}

/** Build-time Agent hints from the installed granular runtime, when present. */
export function consoleRuntimeAgentHints(): ConsoleRuntimeAgentHints | undefined {
  const state = scope[runtimeKey]
  return state?.kind === "granular" ? state.descriptor.agentHints : undefined
}

async function runLegacyRuntime(state: LegacyConsoleRuntimeState): Promise<void> {
  await (state.pending ??= state.load().then((install) => {
    if (scope[runtimeKey] === state) install()
  }).catch((error: unknown) => {
    state.pending = undefined
    throw error
  }))
}

async function loadInstaller(state: GranularConsoleRuntimeState): Promise<ConsoleOperationsInstaller> {
  return await (state.installerPending ??= state.descriptor.operations.loadInstaller().catch((error: unknown) => {
    state.installerPending = undefined
    throw error
  }))
}

async function loadEntry(state: GranularConsoleRuntimeState, index: number): Promise<ConsoleOperationContribution> {
  const existing = state.loadedEntries.get(index)
  if (existing) return existing
  const entry = state.descriptor.operations.entries[index]!
  let pending = state.entryPending.get(index)
  if (!pending) {
    pending = entry.load().then((contribution) => {
      if (scope[runtimeKey] === state) state.loadedEntries.set(index, contribution)
      return contribution
    }).catch((error: unknown) => {
      state.entryPending.delete(index)
      throw error
    })
    state.entryPending.set(index, pending)
  }
  return await pending
}

function syncOperationsRegistry(state: GranularConsoleRuntimeState, installer: ConsoleOperationsInstaller): void {
  const { entries, invoke, sections, viewers } = state.descriptor.operations
  const contributions: ConsoleOperationContribution[] = []
  for (let index = 0; index < entries.length; index++) {
    const loaded = state.loadedEntries.get(index)
    if (loaded) contributions.push(loaded)
  }
  const allLoaded = state.loadedEntries.size === entries.length
  installer.installConsoleOperations(contributions, {
    ...(invoke !== undefined ? { invoke } : {}),
    ...(allLoaded && sections?.length ? { sections } : {}),
    ...(viewers?.length ? { viewers } : {}),
  })
  state.installedEntryCount = contributions.length
}

async function ensureOperationEntries(state: GranularConsoleRuntimeState, indices: readonly number[]): Promise<ConsoleOperationsInstaller | undefined> {
  const missing = indices.filter(index => !state.loadedEntries.has(index))
  const [installer] = await Promise.all([
    loadInstaller(state),
    ...missing.map(index => loadEntry(state, index)),
  ])
  if (scope[runtimeKey] !== state) return undefined
  if (state.installedEntryCount !== state.loadedEntries.size) syncOperationsRegistry(state, installer)
  return installer
}

async function ensurePart(state: GranularConsoleRuntimeState, part: ConsoleRuntimePart): Promise<void> {
  if (state.partLoaded.has(part)) return
  const load = state.descriptor.parts?.[part]
  if (!load) return
  let pending = state.partPending.get(part)
  if (!pending) {
    pending = load().then(async (install) => {
      if (scope[runtimeKey] !== state) return
      await install()
      if (scope[runtimeKey] === state) state.partLoaded.add(part)
    }).catch((error: unknown) => {
      state.partPending.delete(part)
      throw error
    })
    state.partPending.set(part, pending)
  }
  await pending
}

/** Load one Console runtime subsystem part once, retrying on failure. */
export async function loadConsoleRuntimePart(part: ConsoleRuntimePart): Promise<void> {
  while (true) {
    const state = scope[runtimeKey]
    if (!state) return
    if (state.kind === "legacy") {
      await runLegacyRuntime(state)
    }
    else {
      await ensurePart(state, part)
    }
    if (scope[runtimeKey] === state) return
  }
}

/** Load several Console runtime subsystem parts in parallel. */
export async function loadConsoleRuntimeParts(parts: readonly ConsoleRuntimePart[]): Promise<void> {
  if (parts.length === 0) return
  await Promise.all(parts.map(part => loadConsoleRuntimePart(part)))
}

/** Load all Console operation modules into the installed operation registry without eagerly loading unrelated runtime parts. */
export async function loadConsoleOperations(): Promise<void> {
  while (true) {
    const state = scope[runtimeKey]
    if (!state) return
    if (state.kind === "legacy") {
      await runLegacyRuntime(state)
    }
    else {
      const indices = state.descriptor.operations.entries.map((_, index) => index)
      const scheduleParts = state.descriptor.operations.entries.some(entry => entry.parts?.includes("schedules"))
        ? [ensurePart(state, "schedules")]
        : []
      await Promise.all([ensureOperationEntries(state, indices), ...scheduleParts])
    }
    if (scope[runtimeKey] === state) return
  }
}

/** Load only the operation module(s) and runtime part(s) required for one Console operation name. */
export async function loadConsoleOperation(name: string): Promise<void> {
  while (true) {
    const state = scope[runtimeKey]
    if (!state) return
    if (state.kind === "legacy") {
      await runLegacyRuntime(state)
      if (scope[runtimeKey] === state) return
      continue
    }
    if (name === "project.get") {
      await ensureOperationEntries(state, state.descriptor.operations.entries.map((_, index) => index))
      if (scope[runtimeKey] === state) return
      continue
    }
    if (name === "sections.list") {
      await Promise.all([
        ensureOperationEntries(state, state.descriptor.operations.entries.map((_, index) => index)),
        ensurePart(state, "definitions"),
      ])
      if (scope[runtimeKey] === state) return
      continue
    }
    if (name === "definitions.list") {
      await ensurePart(state, "definitions")
      if (scope[runtimeKey] === state) return
      continue
    }
    if (name === "sections.viewer") {
      await ensureOperationEntries(state, [])
      if (scope[runtimeKey] === state) return
      continue
    }
    const namespace = operationNamespace(name)
    const { entries } = state.descriptor.operations
    const matchingIndices: number[] = []
    const matchingParts = new Set<ConsoleRuntimePart>()
    const unindexedIndices: number[] = []
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index]!
      if (entry.namespaces === undefined) {
        unindexedIndices.push(index)
        if ((namespace === "schedule" || namespace === "schedules") && entry.parts?.includes("schedules")) matchingParts.add("schedules")
      }
      else if (entry.namespaces.includes(namespace)) {
        matchingIndices.push(index)
        for (const part of entry.parts ?? []) matchingParts.add(part)
      }
    }
    const [installer] = await Promise.all([
      ensureOperationEntries(state, matchingIndices),
      ...[...matchingParts].map(part => ensurePart(state, part)),
    ])
    if (scope[runtimeKey] !== state) continue
    if (
      installer
      && unindexedIndices.length > 0
      && !installer.consoleOperationRegistry().get(name)
      && !installer.isHeldBackConsoleOperation(name)
    ) {
      const unindexedParts = new Set<ConsoleRuntimePart>()
      for (const index of unindexedIndices) {
        for (const part of entries[index]!.parts ?? []) unindexedParts.add(part)
      }
      await Promise.all([
        ensureOperationEntries(state, unindexedIndices),
        ...[...unindexedParts].map(part => ensurePart(state, part)),
      ])
    }
    if (scope[runtimeKey] === state) return
  }
}

/** Load the full Console runtime once. Without an installed runtime, there is nothing to load. */
export async function loadConsoleRuntime(): Promise<void> {
  while (true) {
    const state = scope[runtimeKey]
    if (!state) return
    if (state.kind === "legacy") {
      await runLegacyRuntime(state)
    }
    else {
      const indices = state.descriptor.operations.entries.map((_, index) => index)
      const parts = allConsoleRuntimeParts.filter(part => state.descriptor.parts?.[part] !== undefined)
      await Promise.all([
        ensureOperationEntries(state, indices),
        ...parts.map(part => ensurePart(state, part)),
      ])
    }
    if (scope[runtimeKey] === state) return
  }
}
