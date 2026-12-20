import { readCurrentSourceSnapshot } from "./sources/materialization.ts"
import { resolveWorkspaceMetadataTarget } from "./storage/metadata-target.ts"
import type { WorkspaceEntry, WorkspaceSourceMaterializationStatus } from "./core/types.ts"
import type { WorkspaceSourceMetadata } from "./sources/config.ts"

export { assertWorkspaceRules } from "./core/rule-keys.ts"

export async function listMaterializedWorkspaceEntries(workspace: unknown): Promise<WorkspaceEntry[] | undefined> {
  const metadata = await resolveWorkspaceMetadataTarget(workspace)
  return await metadata?.list?.("", { recursive: true })
}

export async function listMaterializedWorkspaceSourceEntries(
  workspace: unknown,
  source: WorkspaceSourceMetadata,
): Promise<WorkspaceEntry[] | undefined> {
  const metadata = await resolveWorkspaceMetadataTarget(workspace)
  if (!metadata?.list || metadata.workspaceName === undefined) return
  const snapshot = await readCurrentSourceSnapshot(metadata, metadata.workspaceName, source)
  if (!snapshot) return []
  const items = snapshot.items ?? {}
  const directories = new Set<string>()
  for (const path of Object.keys(items)) {
    for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
      const parent = path.slice(0, end)
      if (directories.has(parent)) break
      directories.add(parent)
    }
  }
  return (await metadata.list("", { recursive: true })).filter(entry =>
    entry.type === "file" ? Object.hasOwn(items, entry.path) : directories.has(entry.path),
  )
}

export {
  normalizeWorkspaceSourceMetadata,
  normalizeWorkspaceSourcesMetadata,
  workspaceSourceGrantPaths,
} from "./sources/config.ts"
export type { WorkspaceSourceMetadata } from "./sources/config.ts"

export async function readWorkspaceSourceMaterializationStatus(
  workspace: unknown,
  source: WorkspaceSourceMetadata,
): Promise<WorkspaceSourceMaterializationStatus | undefined> {
  const metadata = await resolveWorkspaceMetadataTarget(workspace)
  if (metadata?.workspaceName === undefined) return
  const snapshot = await readCurrentSourceSnapshot(metadata, metadata.workspaceName, source)
  if (typeof snapshot !== "object" || snapshot === null) return
  const status = snapshot.status
  if (status !== "lazy" && status !== "updating" && status !== "ready" && status !== "error") return
  return {
    materializedAt: typeof snapshot.materializedAt === "string" ? snapshot.materializedAt : undefined,
    mountPath: typeof snapshot.mountPath === "string" ? snapshot.mountPath : "",
    source: typeof snapshot.source === "string" ? snapshot.source : source.key,
    status,
  }
}
