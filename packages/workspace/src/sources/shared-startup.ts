/**
 * Materializes the Sources of an invocation overlay, and refreshes shared startup Sources in the base Workspace.
 *
 * A startup Source that invocation resolution left as the declared input is the same Source in every
 * invocation. Its refresh runs through the base Workspace, so the snapshot and its `materializedAt`
 * persist, and concurrent overlays wait on the base's serialized refresh instead of each downloading
 * the Source again. The overlay uses a base result only when the base snapshot matches the overlay's
 * Source configuration. Resolved Sources, other Sources, and Sources that the base cannot refresh
 * materialize in the overlay store, so invocation-specific files never reach the base.
 */
import { normalizeWorkspaceSources } from "./config.ts"
import { readCurrentSourceSnapshot } from "./materialization.ts"

import type {
  WorkspaceAssets,
  WorkspaceDefinition,
  WorkspaceMaterializeSourcesOptions,
  WorkspaceMaterializeSourcesResult,
  WorkspaceSourceMaterializationStatus,
  WorkspaceStore,
} from "../core/types.ts"

type Materialize = (options?: WorkspaceMaterializeSourcesOptions) => Promise<WorkspaceMaterializeSourcesResult>

export function createOverlaySourceMaterializer(input: {
  base: Pick<WorkspaceAssets, "materializeSources">
  definition: WorkspaceDefinition
  resolvedDefinition: WorkspaceDefinition
  overlayStore: WorkspaceStore
  materializeOverlay: Materialize
}): Materialize {
  const sources = normalizeWorkspaceSources(input.resolvedDefinition.sources)
  const sharedSources = sources.filter(source => source.materialize === "startup"
    && input.resolvedDefinition.sources?.[source.key] === input.definition.sources?.[source.key])

  return async (options = {}) => {
    const shared = sharedSources.filter(source => options.sources === undefined || options.sources.includes(source.key))
    if (!shared.length || !input.base.materializeSources) return await input.materializeOverlay(options)
    const started = Date.now()
    const base = await input.base.materializeSources({ ...options, sources: shared.map(source => source.key) })
    const reused: WorkspaceSourceMaterializationStatus[] = []
    for (const status of base.sources) {
      const source = shared.find(item => item.key === status.source)
      if (status.status !== "ready" || !source) continue
      const snapshot = await readCurrentSourceSnapshot(input.overlayStore, input.resolvedDefinition.name, source)
      if (snapshot?.status === "ready") reused.push(status)
    }
    const remaining = (options.sources ?? sources.map(source => source.key))
      .filter(key => !reused.some(status => status.source === key))
    const overlay = remaining.length ? await input.materializeOverlay({ ...options, sources: remaining }) : undefined
    return {
      bytes: base.bytes + (overlay?.bytes ?? 0),
      directories: base.directories + (overlay?.directories ?? 0),
      durationMs: Date.now() - started,
      files: base.files + (overlay?.files ?? 0),
      path: overlay?.path ?? base.path,
      sources: [...reused, ...overlay?.sources ?? []],
    }
  }
}
