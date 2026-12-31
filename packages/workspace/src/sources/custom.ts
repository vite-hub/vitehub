import { lookup } from "mrmime"

import { workspaceError } from "../core/errors.ts"
import { normalizeSafeWorkspacePath } from "../core/path.ts"

import type { ExactOptions, WorkspaceSourceRuntimeOptions } from "./runtime-options.ts"
import type { MaybePromise, SourceContext, WorkspaceContent, WorkspaceSource, WorkspaceSourceItem } from "../core/types.ts"

type CustomWorkspaceSourceFile = Omit<WorkspaceSourceItem, "content" | "contentStream" | "key" | "path"> & {
  content: WorkspaceContent | ((context: SourceContext) => MaybePromise<WorkspaceContent>)
  path: string
}
type CustomWorkspaceSourceFiles = WorkspaceSourceRuntimeOptions & Pick<WorkspaceSource, "probeKeys"> & {
  files: readonly CustomWorkspaceSourceFile[]
}

export function custom<const TSource extends CustomWorkspaceSourceFiles>(source: ExactOptions<TSource, CustomWorkspaceSourceFiles>): WorkspaceSource
export function custom<const TSource extends WorkspaceSource>(source: ExactOptions<TSource, WorkspaceSource>): WorkspaceSource
export function custom(source: WorkspaceSource | CustomWorkspaceSourceFiles): WorkspaceSource {
  if (!Object.hasOwn(source, "files") || !Array.isArray((source as Partial<CustomWorkspaceSourceFiles>).files)) return source as WorkspaceSource

  const { files: inputFiles, ...options } = source as CustomWorkspaceSourceFiles
  const files = inputFiles.map(file => ({
    ...file,
    path: normalizeSafeWorkspacePath(file.path),
  }))

  const filesByPath = new Map<string, CustomWorkspaceSourceFile>()
  for (const file of files) {
    if (!filesByPath.has(file.path)) filesByPath.set(file.path, file)
  }

  async function getItem(key: string, context: SourceContext): Promise<WorkspaceSourceItem> {
    const file = filesByPath.get(key)
    if (!file) throw workspaceError(`[vitehub] Custom Workspace Source file does not exist: ${key}.`)
    const { content, ...item } = file
    return {
      ...item,
      content: typeof content === "function" ? await content(context) : content,
      key,
      mediaType: item.mediaType || lookup(key) || undefined,
    }
  }

  return {
    ...options,
    async getKeys() {
      return files.map(file => file.path)
    },
    getItem,
    ...(files.every(file => typeof file.content !== "function") ? {
      independentReads: true,
      async getItems(context: SourceContext) { return await Promise.all(files.map(file => getItem(file.path, context))) },
    } : {}),
  }
}
