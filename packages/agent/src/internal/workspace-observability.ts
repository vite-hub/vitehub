import type { TraceContext, TraceEventLog } from "@vite-hub/runtime"
import type {
  WorkspaceMaterializeSourcesProgressEvent,
  WorkspacePrepareSessionProgressEvent,
} from "@vite-hub/workspace"

interface WorkspaceSetupObserversOptions {
  invocationId?: string
  runId?: string
  trace?: TraceContext
  traceLog?: TraceEventLog
  workspace?: string
}

export interface WorkspaceSetupObservers {
  materialization: (event: WorkspaceMaterializeSourcesProgressEvent) => Promise<void>
  preparation: (event: WorkspacePrepareSessionProgressEvent) => Promise<void>
}

function readableBytes(bytes: number | undefined): string | undefined {
  if (bytes === undefined) return
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function readableDuration(durationMs: number | undefined): string | undefined {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return
  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`
  if (durationMs < 60_000) return `${(durationMs / 1_000).toFixed(1)}s`
  const seconds = Math.round(durationMs / 1_000)
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function detail(parts: Array<string | undefined>): string | undefined {
  const values = parts.filter((part): part is string => Boolean(part))
  return values.length ? values.join(" · ") : undefined
}

function countDetail(count: number | undefined, singular: string, plural: string): string | undefined {
  return count === undefined ? undefined : `${count} ${count === 1 ? singular : plural}`
}

function filesDetail(files: number | undefined): string | undefined {
  return countDetail(files, "file", "files")
}

function listingDetail(listingMs: number | undefined): string | undefined {
  const duration = readableDuration(listingMs)
  return duration ? `${duration} listing` : undefined
}

function revisionAttributes(revision: WorkspaceMaterializeSourcesProgressEvent["revision"]) {
  return revision
    ? {
        "workspace.source.revision.id": revision.id,
        "workspace.source.revision.immutable": revision.immutable,
        "workspace.source.revision.ref": revision.ref,
      }
    : {}
}

function eventSuffix(status: WorkspaceMaterializeSourcesProgressEvent["status"] | WorkspacePrepareSessionProgressEvent["status"]) {
  if (status === "started") return "start"
  if (status === "updating") return "progress"
  if (status === "failed") return "error"
  return "finish"
}

async function append(traceLog: TraceEventLog | undefined, event: Parameters<TraceEventLog["append"]>[0]): Promise<void> {
  try {
    await traceLog?.append(event)
  }
  catch {
    // Invocation tracing must never make Workspace setup fail.
  }
}

function correlatedEvent(
  options: WorkspaceSetupObserversOptions,
  event: Parameters<TraceEventLog["append"]>[0],
): Parameters<TraceEventLog["append"]>[0] {
  const attributes = { ...event.attributes }
  if (options.invocationId) attributes["agent.invocation.id"] = options.invocationId
  if (options.runId) attributes["agent.run.id"] = options.runId
  return {
    ...event,
    trace: event.trace || options.trace,
    attributes,
  }
}

export function createWorkspaceSetupObservers(options: WorkspaceSetupObserversOptions): WorkspaceSetupObservers {
  return {
    async materialization(event) {
      const counts = event.counts
      const stepId = `vitehub.workspace.materialization:${JSON.stringify([event.source, event.path || "."])}`
      const title = event.status === "failed"
        ? "Workspace source failed"
        : event.status === "completed"
          ? "Workspace source materialized"
          : "Materializing workspace source"
      await append(options.traceLog, correlatedEvent(options, {
        attributes: {
          "error.message": event.error,
          "step.id": stepId,
          "vitehub.activity.detail": detail([
            event.source,
            event.provider,
            filesDetail(event.files),
            readableBytes(event.bytes),
            event.cacheStatus ? `cache ${event.cacheStatus}` : undefined,
            event.revision?.id,
          ]),
          "vitehub.activity.kind": "preparation",
          "vitehub.activity.title": title,
          "vitehub.inspect.target": "workspace",
          "workspace.materialization.bytes": event.bytes,
          "workspace.materialization.cache.status": event.cacheStatus,
          "workspace.materialization.count.added": counts?.added,
          "workspace.materialization.count.removed": counts?.removed,
          "workspace.materialization.count.unchanged": counts?.unchanged,
          "workspace.materialization.count.updated": counts?.updated,
          "workspace.materialization.directories": event.directories,
          "workspace.materialization.durationMs": event.durationMs,
          "workspace.materialization.files": event.files,
          "workspace.materialization.path": event.path,
          "workspace.materialization.status": event.status,
          "workspace.name": options.workspace,
          "workspace.source": event.source,
          "workspace.source.mount": event.mountPath,
          "workspace.source.provider": event.provider,
          ...revisionAttributes(event.revision),
        },
        name: event.status === "completed"
          ? "vitehub.workspace.materialization.completed"
          : event.status === "failed"
            ? "vitehub.workspace.error"
            : `vitehub.workspace.materialization.${eventSuffix(event.status)}`,
        type: event.status === "failed" ? "error" : "lifecycle",
      }))
    },
    async preparation(event) {
      const bytes = typeof event.data?.bytes === "number" ? event.data.bytes : undefined
      const directories = typeof event.data?.directories === "number" ? event.data.directories : undefined
      const entries = typeof event.data?.entries === "number" ? event.data.entries : undefined
      const files = typeof event.data?.files === "number" ? event.data.files : undefined
      const listingMs = typeof event.data?.listingMs === "number" ? event.data.listingMs : undefined
      const revision = typeof event.data?.revision === "string" ? event.data.revision : undefined
      const stepId = `vitehub.${event.id}`
      await append(options.traceLog, correlatedEvent(options, {
        attributes: {
          "error.message": event.error,
          "step.id": stepId,
          "vitehub.activity.detail": detail([
            countDetail(directories, "directory", "directories"),
            countDetail(entries, "entry", "entries"),
            filesDetail(files),
            readableBytes(bytes),
            listingDetail(listingMs),
            revision,
          ]),
          "vitehub.activity.kind": "preparation",
          "vitehub.activity.title": event.label,
          "vitehub.inspect.target": "workspace",
          "workspace.name": options.workspace,
          "workspace.preparation.bytes": bytes,
          "workspace.preparation.directories": directories,
          "workspace.preparation.durationMs": event.durationMs,
          "workspace.preparation.entries": entries,
          "workspace.preparation.files": files,
          "workspace.preparation.listingMs": listingMs,
          "workspace.preparation.revision": revision,
          "workspace.preparation.status": event.status,
        },
        name: `${stepId}.${eventSuffix(event.status)}`,
        type: event.status === "failed" ? "error" : "lifecycle",
      }))
    },
  }
}
