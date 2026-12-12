import { workspaceError } from "../core/errors.ts"
import { contentStreamToBytes, normalizeSafeWorkspacePath } from "../core/path.ts"
import { sourceMountContainsPath, type ResolvedWorkspaceSource } from "./config.ts"

import type { WorkspaceContent, WorkspaceContentStream, WorkspaceSourceItem } from "../core/types.ts"

export function normalizeWorkspaceSourceItemPath(
  source: ResolvedWorkspaceSource,
  rawSourcePath: string,
  options: { operation?: string } = {},
) {
  const sourcePath = normalizeSafeWorkspacePath(rawSourcePath, { allowEmpty: false, allowReserved: true })
  const label = options.operation ? `${options.operation} item path` : "source item path"
  if (sourcePath.split("/").some(part => part === ".git" || part === ".vitehub")) {
    throw workspaceError(`[vitehub] Workspace ${label} is reserved: ${rawSourcePath}.`)
  }

  const mountedPath = source.mountPath ? `${source.mountPath}/${sourcePath}` : sourcePath
  const path = normalizeSafeWorkspacePath(mountedPath, { allowEmpty: false })
  if (source.mountPath && !sourceMountContainsPath(source, path)) {
    throw workspaceError(`[vitehub] Workspace ${label} escapes source mount: ${rawSourcePath}.`)
  }

  return { path, sourcePath }
}

export function normalizeSourceItemPath(
  source: ResolvedWorkspaceSource,
  item: WorkspaceSourceItem,
  options: { operation?: string } = {},
) {
  return normalizeWorkspaceSourceItemPath(source, item.path || item.key, options)
}

type SourceItemContent =
  | { content: WorkspaceContent, contentStream?: undefined }
  | { content?: undefined, contentStream: WorkspaceContentStream }

/** One rule for item content: a stream excludes `content` and `data`, `data` becomes JSON, and no content is an empty string. */
export function sourceItemContent(item: WorkspaceSourceItem): SourceItemContent {
  if (item.contentStream) {
    if (item.content !== undefined || item.data !== undefined) {
      throw workspaceError("[vitehub] Workspace source items cannot define contentStream with content or data.")
    }
    return { contentStream: item.contentStream }
  }
  return { content: item.content ?? (item.data === undefined ? "" : JSON.stringify(item.data, null, 2)) }
}

/** Reads the whole item content. Use `sourceItemContent` to keep a stream as a stream. */
export async function readSourceItemContent(item: WorkspaceSourceItem): Promise<WorkspaceContent> {
  const value = sourceItemContent(item)
  return value.contentStream ? await contentStreamToBytes(value.contentStream) : value.content
}
