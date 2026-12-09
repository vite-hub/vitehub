/**
 * Materializes the Sources of an invocation overlay. Startup Sources that the base Workspace holds refresh in the base.
 *
 * A startup Source is shared when the base snapshot was made from the same Source configuration as the overlay's
 * Source. Its refresh runs in the base Workspace, so the snapshot and its `materializedAt` persist, and concurrent
 * overlays wait on the base's serialized refresh. The refresh does not take the invocation's signal: an aborted
 * invocation stops waiting, and the refresh still finishes for the next one. Only complete Source refreshes for
 * unscoped overlays can use the base. Other refreshes stay in the overlay store, so invocation-specific files never
 * reach the base.
 */
import { abortable } from "@vite-hub/internal/abort"

import { normalizeWorkspacePath } from "../core/path.ts"
import { resolveWorkspaceMetadataTarget } from "../storage/metadata-target.ts"
import { forwardWorkspaceStoreTarget } from "../storage/target.ts"
import { normalizeWorkspaceSources, type ResolvedWorkspaceSource } from "./config.ts"
import { materializesCompleteSource, readCurrentSourceSnapshot, reconcileRemovedStartupSources } from "./materialization.ts"

import type {
  WorkspaceDefinition,
  WorkspaceMaterializeSourcesOptions,
  WorkspaceMaterializeSourcesProgressEvent,
  WorkspaceMaterializeSourcesResult,
  WorkspaceSourceMaterializationStatus,
  WorkspaceStore,
} from "../core/types.ts"
import type { ReadonlyWorkspaceFacade, WritableWorkspaceFacade } from "../core/use.ts"

type Materialize = (options?: WorkspaceMaterializeSourcesOptions) => Promise<WorkspaceMaterializeSourcesResult>

export function createOverlaySourceMaterializer(input: {
  base: ReadonlyWorkspaceFacade & Partial<Pick<WritableWorkspaceFacade, "materializeSources">>
  definition: WorkspaceDefinition
  overlayStore: WorkspaceStore
  materializeOverlay: Materialize
}): Materialize {
  const workspace = input.definition.name
  const sources = normalizeWorkspaceSources(input.definition.sources)
  const startupSources = sources.filter(source => source.materialize === "startup")
  const baseMetadata: Pick<WorkspaceStore, "getMeta"> = {
    async getMeta(key) {
      return await (await resolveWorkspaceMetadataTarget(input.base))?.getMeta?.(key) ?? await input.base.getMeta?.(key)
    },
  }
  forwardWorkspaceStoreTarget(input.base, baseMetadata)
  const baseSnapshot = async (source: ResolvedWorkspaceSource) => await readCurrentSourceSnapshot(baseMetadata, workspace, source)
  const materializeBase = input.base.materializeSources?.bind(input.base) ?? input.base.fs.materializeSources?.bind(input.base.fs)

  return async (options = {}) => {
    if (!materializeBase) return await input.materializeOverlay(options)
    const shared: ResolvedWorkspaceSource[] = []
    for (const source of startupSources) {
      if ((options.sources === undefined || options.sources.includes(source.key))
        && materializesCompleteSource(source, options)
        && await baseSnapshot(source)) shared.push(source)
    }
    if (!shared.length) return await input.materializeOverlay(options)
    const started = Date.now()
    if (options.sources === undefined && !normalizeWorkspacePath(options.path ?? "")) {
      await reconcileRemovedStartupSources(workspace, input.overlayStore, startupSources)
    }
    const { onProgress, signal, ...baseOptions } = options
    const completed = new Map<string, WorkspaceMaterializeSourcesProgressEvent>()
    const base = await abortable(signal, "[vitehub] Workspace source materialization was aborted.", async () => await materializeBase({
      ...baseOptions,
      sources: shared.map(source => source.key),
      async onProgress(event) {
        if (event.status === "completed") completed.set(event.source, event)
        if (!signal?.aborted) await onProgress?.(event)
      },
    }))
    const reused: WorkspaceSourceMaterializationStatus[] = []
    for (const status of base.sources) {
      const source = shared.find(item => item.key === status.source)
      if (status.status === "ready" && source && (await baseSnapshot(source))?.status === "ready") reused.push(status)
    }
    const remaining = (options.sources ?? sources.map(source => source.key))
      .filter(key => !reused.some(status => status.source === key))
    const overlay = remaining.length ? await input.materializeOverlay({ ...options, sources: remaining }) : undefined
    const reusedTotal = (field: "bytes" | "directories" | "files") =>
      reused.reduce((total, status) => total + (completed.get(status.source)?.[field] ?? 0), 0)
    return {
      bytes: reusedTotal("bytes") + (overlay?.bytes ?? 0),
      directories: reusedTotal("directories") + (overlay?.directories ?? 0),
      durationMs: Date.now() - started,
      files: reusedTotal("files") + (overlay?.files ?? 0),
      path: overlay?.path ?? base.path,
      sources: [...reused, ...overlay?.sources ?? []],
    }
  }
}
