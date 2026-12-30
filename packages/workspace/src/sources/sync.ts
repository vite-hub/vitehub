import { mapWithLimit } from "@vite-hub/internal/concurrency"

import { workspaceError } from "../core/errors.ts"
import { sha256 } from "../core/path.ts"
import { createSourceContext, normalizeWorkspaceSources, sourceMountContainsPath, type ResolvedWorkspaceSource } from "./config.ts"
import { normalizeMetadataValue, normalizeSourceFileMetadata } from "./file-metadata.ts"
import { createWorkspaceSourceMountAuthority, sourceMountOwnsPath } from "./mount-grants.ts"
import { prepareWorkspaceSource } from "./preparation.ts"
import { normalizeSourceItemPath, readSourceItemContent } from "./source-items.ts"
import { withWorkspaceStoreMutation } from "../storage/mutation.ts"
import {
  readWorkspaceSourceSyncState,
  sourceSyncMetaKey,
  sourceSyncPathClaims,
  workspaceSourceSyncStateEquals,
  type WorkspaceSourceSyncState,
} from "./sync-state.ts"

import type {
  SnapshotOptions,
  WorkspaceDefinition,
  WorkspaceFile,
  WorkspaceSnapshot,
  WorkspaceSourceSyncCounts,
  WorkspaceSourceSyncPathResult,
  WorkspaceSourceSyncResult,
  WorkspaceSourceSyncStatus,
  WorkspaceStore,
  WorkspaceSyncOptions,
} from "../core/types.ts"

interface SourceSyncPlan {
  counts: WorkspaceSourceSyncCounts
  files: WorkspaceFile[]
  nextState: WorkspaceSourceSyncState
  paths: WorkspaceSourceSyncPathResult[]
  removals: WorkspaceSourceSyncPathResult[]
  source: ResolvedWorkspaceSource
  definitionName: string
}

const sourceSyncLocks = new Map<string, Promise<WorkspaceSourceSyncResult>>()
const sourceSyncGrants = createWorkspaceSourceMountAuthority("Source Sync")
const sourceSyncConcurrency = 16

function zeroCounts(): WorkspaceSourceSyncCounts {
  return {
    added: 0,
    removed: 0,
    unchanged: 0,
    updated: 0,
  }
}

function countPath(counts: WorkspaceSourceSyncCounts, status: WorkspaceSourceSyncPathResult["status"]) {
  counts[status]++
}

async function sourceConfigHash(source: ResolvedWorkspaceSource) {
  return await sha256({
    key: source.key,
    mountPath: source.mountPath,
    source: source.source.fingerprint,
    sync: source.sync,
  })
}

function sourceLockKey(definition: WorkspaceDefinition, source: ResolvedWorkspaceSource) {
  return `${definition.name}\0${source.key}`
}

function lockSkippedStatus(source: ResolvedWorkspaceSource): WorkspaceSourceSyncStatus {
  return {
    counts: zeroCounts(),
    mountPath: source.mountPath,
    source: source.key,
    status: "skipped",
  }
}

function resultStatus(sources: WorkspaceSourceSyncStatus[]): WorkspaceSourceSyncResult["status"] {
  if (sources.some(source => source.status === "error")) {
    return sources.some(source => source.status === "ready") ? "partial" : "error"
  }
  if (sources.every(source => source.status === "skipped")) return "skipped"
  return "ready"
}

function selectedSyncSources(definition: WorkspaceDefinition, options: WorkspaceSyncOptions) {
  const sources = normalizeWorkspaceSources(definition.sources).filter(source => source.sync)
  if (options.sources === "all") return sources

  const selected = [...new Set(options.sources)]
  return selected.map((key) => {
    const source = sources.find(item => item.key === key)
    if (!source) {
      const defined = normalizeWorkspaceSources(definition.sources).some(item => item.key === key)
      throw workspaceError(defined
        ? `[vitehub] Workspace source ${JSON.stringify(key)} is not configured for Source Sync. Add sync: true to the source binding.`
        : `[vitehub] Workspace source ${JSON.stringify(key)} does not exist.`)
    }
    return source
  })
}

async function getSourceItems(source: ResolvedWorkspaceSource, ctx: ReturnType<typeof createSourceContext>) {
  await prepareWorkspaceSource(source.source, ctx)
  if (source.source.getItems) return await source.source.getItems(ctx)
  return await mapWithLimit(await source.source.getKeys(ctx), sourceSyncConcurrency, async key => await source.source.getItem(key, ctx))
}

async function shouldRemoveStalePath(store: WorkspaceStore, path: string, metadata: WorkspaceSourceSyncState["paths"][string]) {
  const file = await store.readFile(path)
  if (!file) return false
  return await sha256(file.content) === metadata.digest
}

async function planSourceSync(
  definition: WorkspaceDefinition,
  store: WorkspaceStore,
  source: ResolvedWorkspaceSource,
): Promise<SourceSyncPlan> {
  const ctx = createSourceContext(definition, source)
  const [previousState, configHash, items] = await Promise.all([
    store.getMeta?.(sourceSyncMetaKey(source.key, definition.name)).then(readWorkspaceSourceSyncState),
    sourceConfigHash(source),
    getSourceItems(source, ctx),
  ])
  const counts = zeroCounts()
  const paths: WorkspaceSourceSyncPathResult[] = []
  const files: WorkspaceFile[] = []
  const nextPaths: WorkspaceSourceSyncState["paths"] = {}

  const normalizedItems: Array<{ item: (typeof items)[number], path: string, sourcePath: string }> = []
  const seenPaths = new Set<string>()
  for (const item of items) {
    const { path, sourcePath } = normalizeSourceItemPath(source, item, { operation: "Source Sync" })
    if (seenPaths.has(path)) {
      throw workspaceError(`[vitehub] Workspace Source Sync produced duplicate path: ${path}.`)
    }
    seenPaths.add(path)
    normalizedItems.push({ item, path, sourcePath })
  }

  const planned = await mapWithLimit(normalizedItems, sourceSyncConcurrency, async ({ item, path, sourcePath }) => {
    const [content, existing] = await Promise.all([
      readSourceItemContent(item),
      store.readFile(path),
    ])
    const [digest, existingDigest] = await Promise.all([
      sha256(content),
      existing ? sha256(existing.content) : Promise.resolve(undefined),
    ])
    const metadata = normalizeSourceFileMetadata({
      ...normalizeSourceFileMetadata(item.metadata || {}),
      source: source.key,
      sourcePath,
    })
    const unchanged = existingDigest === digest
      && existing?.mediaType === item.mediaType
      && JSON.stringify(normalizeMetadataValue(existing?.metadata)) === JSON.stringify(normalizeMetadataValue(metadata))
    const status: WorkspaceSourceSyncPathResult["status"] = existing ? unchanged ? "unchanged" : "updated" : "added"
    return {
      file: status !== "unchanged" ? { path, content, mediaType: item.mediaType, metadata } : undefined,
      nextPath: {
        digest,
        mediaType: item.mediaType,
        mountPath: source.mountPath,
        sourcePath,
      },
      path,
      sourcePath,
      status,
    }
  })

  for (const entry of planned) {
    countPath(counts, entry.status)
    paths.push({ path: entry.path, sourcePath: entry.sourcePath, status: entry.status })
    nextPaths[entry.path] = entry.nextPath
    if (entry.file) files.push(entry.file)
  }

  const removals: WorkspaceSourceSyncPathResult[] = []
  if (source.sync && source.sync.stale === "remove" && previousState) {
    const staleCandidates: Array<{ metadata: WorkspaceSourceSyncState["paths"][string], path: string }> = []
    for (const path of Object.keys(previousState.paths)) {
      if (nextPaths[path]) continue
      const claims = sourceSyncPathClaims(previousState, path)
      const metadata = claims.find(claim => claim.mountPath === source.mountPath)
      if (!metadata || claims.length > 1) continue
      if (!sourceMountOwnsPath(source, path)) continue
      staleCandidates.push({ metadata, path })
    }
    const staleChecks = await mapWithLimit(staleCandidates, sourceSyncConcurrency, async ({ metadata, path }) => ({
      metadata,
      path,
      remove: await shouldRemoveStalePath(store, path, metadata),
    }))
    for (const check of staleChecks) {
      if (!check.remove) continue
      const removal = { path: check.path, sourcePath: check.metadata.sourcePath, status: "removed" as const }
      removals.push(removal)
      paths.push(removal)
      countPath(counts, "removed")
    }
  }

  const nextState = {
    configHash,
    mountPath: source.mountPath,
    paths: nextPaths,
    source: source.key,
  }

  return {
    counts,
    files,
    nextState,
    paths,
    removals,
    source,
    definitionName: definition.name,
  }
}

async function applySourceSyncPlan(store: WorkspaceStore, plan: SourceSyncPlan) {
  const sourceStore = sourceSyncGrants.store(sourceSyncGrants.grant(plan.source), store)
  const current = await store.getMeta?.(sourceSyncMetaKey(plan.source.key, plan.definitionName)).then(readWorkspaceSourceSyncState)
  if (plan.source.mountPath) await sourceStore.mkdir(plan.source.mountPath, { recursive: true })
  await mapWithLimit(plan.files, sourceSyncConcurrency, async (file) => {
    await sourceStore.writeFile(file.path, file)
  })
  await mapWithLimit(plan.removals, sourceSyncConcurrency, async (removal) => {
    await sourceStore.rm(removal.path, { force: true })
  })
  await pruneEmptySourceDirectories(sourceStore, plan.source, plan.removals)
  const paths: WorkspaceSourceSyncState["paths"] = {}
  const claims: NonNullable<WorkspaceSourceSyncState["claims"]> = {}
  for (const path of new Set([...Object.keys(current?.paths ?? {}), ...Object.keys(plan.nextState.paths)])) {
    const retained = current?.paths[path] ? sourceSyncPathClaims(current, path).filter(claim => claim.mountPath !== plan.source.mountPath).map(claim => ({ ...claim })) : []
    const next = plan.nextState.paths[path]
    if (next) retained.push(next)
    if (retained.length === 0) continue
    const digest = next?.digest ?? current!.paths[path]!.digest
    for (const claim of retained) claim.digest = digest
    paths[path] = retained[retained.length - 1]!
    if (retained.length > 1) claims[path] = retained.sort((left, right) => left.mountPath!.localeCompare(right.mountPath!))
  }
  const nextState: WorkspaceSourceSyncState = { ...plan.nextState, paths }
  if (Object.keys(claims).length) nextState.claims = claims
  if (!workspaceSourceSyncStateEquals(current, nextState)) {
    await store.setMeta?.(sourceSyncMetaKey(plan.source.key, plan.definitionName), nextState)
  }
}

async function pruneEmptySourceDirectories(store: WorkspaceStore, source: ResolvedWorkspaceSource, removals: WorkspaceSourceSyncPathResult[]) {
  const directories = new Set<string>()
  for (const removal of removals) {
    for (const directory of parentDirectories(removal.path)) {
      if (directory === source.mountPath) continue
      if (source.mountPath && !sourceMountContainsPath(source, directory)) continue
      directories.add(directory)
    }
  }

  for (const directory of [...directories].sort((left, right) => right.length - left.length)) {
    const stat = await store.stat(directory)
    if (stat?.type !== "directory") continue
    if ((await store.list(directory)).length > 0) continue
    await store.rm(directory, { force: true, recursive: true })
  }
}

function parentDirectories(path: string): string[] {
  const parts = path.split("/").filter(Boolean)
  const directories: string[] = []
  for (let index = parts.length - 1; index > 0; index--) {
    directories.push(parts.slice(0, index).join("/"))
  }
  return directories
}

function statusFromPlan(plan: SourceSyncPlan, details: WorkspaceSyncOptions["details"]): WorkspaceSourceSyncStatus {
  return {
    counts: plan.counts,
    mountPath: plan.source.mountPath,
    paths: details === "paths" ? plan.paths : undefined,
    source: plan.source.key,
    status: "ready",
  }
}

async function snapshotSyncedWorkspace(
  store: WorkspaceStore,
  options: WorkspaceSyncOptions,
): Promise<WorkspaceSnapshot | undefined> {
  if (!options.snapshot) return

  const snapshotOptions = typeof options.snapshot === "object"
    ? options.snapshot
    : {}
  return await store.snapshot(normalizeSnapshotOptions(snapshotOptions))
}

function normalizeSnapshotOptions(options: WorkspaceSyncOptions["snapshot"]): SnapshotOptions {
  if (!options || typeof options !== "object") return { name: "source-sync" }
  return {
    name: options.name || options.message || "source-sync",
  }
}

async function syncWorkspaceSourcesUnlocked(
  definition: WorkspaceDefinition,
  store: WorkspaceStore,
  options: WorkspaceSyncOptions,
  sources: ResolvedWorkspaceSource[],
  initialStatuses: WorkspaceSourceSyncStatus[],
  started: number,
): Promise<WorkspaceSourceSyncResult> {
  const statuses: WorkspaceSourceSyncStatus[] = [...initialStatuses]
  const plans: SourceSyncPlan[] = []

  for (const source of sources) {
    try {
      plans.push(await planSourceSync(definition, store, source))
    }
    catch (error) {
      statuses.push({
        counts: zeroCounts(),
        error: error instanceof Error ? error.message : String(error),
        mountPath: source.mountPath,
        source: source.key,
        status: "error",
      })
    }
  }

  if (statuses.some(status => status.status === "error") && !options.publishPartial) {
    return {
      durationMs: Date.now() - started,
      sources: [...statuses, ...plans.map(plan => ({
        counts: plan.counts,
        mountPath: plan.source.mountPath,
        paths: options.details === "paths" ? plan.paths : undefined,
        source: plan.source.key,
        status: "skipped" as const,
      }))],
      status: resultStatus(statuses),
    }
  }

  for (const plan of plans) {
    await applySourceSyncPlan(store, plan)
  }

  const planStatuses = plans.map(plan => statusFromPlan(plan, options.details))
  const resultSources = [...statuses, ...planStatuses]
  const snapshot = resultStatus(resultSources) === "ready" || options.publishPartial && planStatuses.length > 0
    ? await snapshotSyncedWorkspace(store, options)
    : undefined

  return {
    durationMs: Date.now() - started,
    snapshot,
    sources: resultSources,
    status: resultStatus(resultSources),
  }
}

export async function syncWorkspaceSources(
  definition: WorkspaceDefinition,
  store: WorkspaceStore,
  options: WorkspaceSyncOptions,
): Promise<WorkspaceSourceSyncResult> {
  if (!options || !options.sources) {
    throw workspaceError("[vitehub] workspace.sync({ sources }) requires an explicit Source selection.")
  }

  if (!store.getMeta || !store.setMeta) {
    throw workspaceError("[vitehub] Workspace Source Sync requires a Workspace Store with metadata support.")
  }

  const started = Date.now()
  const sources = selectedSyncSources(definition, options)
  if (sources.length === 0) {
    return {
      durationMs: 0,
      sources: [],
      status: "skipped",
    }
  }

  const statuses: WorkspaceSourceSyncStatus[] = []
  const runnableSources: ResolvedWorkspaceSource[] = []
  for (const source of sources) {
    const key = sourceLockKey(definition, source)
    let existing = sourceSyncLocks.get(key)
    while (existing) {
      if (source.sync && source.sync.concurrency === "skip") {
        statuses.push(lockSkippedStatus(source))
        break
      }
      await existing.catch(() => undefined)
      existing = sourceSyncLocks.get(key)
    }
    if (!statuses.some(status => status.source === source.key)) runnableSources.push(source)
  }

  for (const source of runnableSources.slice()) {
    if (source.sync && source.sync.concurrency === "skip" && sourceSyncLocks.has(sourceLockKey(definition, source))) {
      statuses.push(lockSkippedStatus(source))
      runnableSources.splice(runnableSources.indexOf(source), 1)
    }
  }

  if (runnableSources.length === 0) {
    return {
      durationMs: Date.now() - started,
      sources: statuses,
      status: resultStatus(statuses),
    }
  }

  const lockKeys = runnableSources.map(source => sourceLockKey(definition, source)).sort()
  const promise = withWorkspaceStoreMutation(store, () =>
    syncWorkspaceSourcesUnlocked(definition, store, options, runnableSources, statuses, started))
  for (const key of lockKeys) sourceSyncLocks.set(key, promise)
  try {
    return await promise
  }
  finally {
    for (const key of lockKeys) {
      if (sourceSyncLocks.get(key) === promise) sourceSyncLocks.delete(key)
    }
  }
}
