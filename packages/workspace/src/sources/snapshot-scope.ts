import type { WorkspaceEntry, WorkspaceStore } from "../core/types.ts"

/**
 * A file path checks that item only. A directory checks what its listing shows: direct children, or every item below it when recursive. Without a scope, every item is checked.
 * `listing` returns the caller's store listing of that directory, so the check and the caller's result share one listing.
 */
export type SourceSnapshotScope = string | { directory: string, listing?: () => Promise<WorkspaceEntry[]>, recursive?: boolean }

/** Lists a Source snapshot's items in scope with one store listing. Resolves undefined when a directory that holds scoped items is missing. */
export async function listSnapshotScope(store: WorkspaceStore, mountPath: string, paths: string[], scope: SourceSnapshotScope | undefined) {
  const folder = typeof scope === "object" ? scope : undefined
  const files = scope === undefined ? paths : typeof scope === "string" ? paths.filter(path => path === scope) : []
  const directories = new Set<string>()
  const prefix = folder?.directory ? `${folder.directory}/` : ""
  for (const path of folder ? paths.filter(path => path.startsWith(prefix)) : []) {
    const child = path.indexOf("/", prefix.length)
    if (folder?.recursive || child === -1) files.push(path)
    else directories.add(path.slice(0, child))
  }
  let listRoot: string | undefined
  if (folder && (files.length || directories.size)) listRoot = folder.recursive && mountPath.startsWith(prefix) ? mountPath : folder.directory
  else if (scope === undefined && mountPath) listRoot = mountPath
  const entries = folder?.listing && listRoot !== undefined ? folder.listing() : listRoot === undefined ? undefined : store.list(listRoot, { recursive: !folder || folder.recursive })
  const listed = entries && new Map((await entries).map(entry => [entry.path, entry]))
  const stat = async (path: string) => listed?.get(path) ?? await store.stat(path)
  for (const directory of directories) {
    if ((await stat(directory))?.type !== "directory") return
  }
  return { files, stat }
}
