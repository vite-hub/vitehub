import type { WorkspaceStore } from "../core/types.ts"

/** A file path checks that item only. A directory checks what its listing shows: direct children, or every item below it when recursive. Without a scope, every item is checked. */
export type SourceSnapshotScope = string | { directory: string, recursive?: boolean }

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
  const listed = listRoot === undefined ? undefined : new Map((await store.list(listRoot, { recursive: !folder || folder.recursive })).map(entry => [entry.path, entry]))
  if ([...directories].some(directory => listed?.get(directory)?.type !== "directory")) return
  return { files, stat: async (path: string) => listed?.get(path) ?? await store.stat(path) }
}
