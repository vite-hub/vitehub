import { mapWithLimit } from "@vite-hub/internal/concurrency"

import { createMatchesAny } from "../core/glob.ts"
import { isWorkspaceBytes, normalizeWorkspacePath } from "../core/path.ts"
import { createSourceContext } from "../sources/config.ts"
import { prepareWorkspaceSource } from "../sources/preparation.ts"

import type { LoaderContext, WorkspaceContent, WorkspaceLoader, WorkspaceSourceItem } from "../core/types.ts"

const filesLoaderConcurrency = 16

export interface FilesLoaderOptions {
  include?: string | string[]
  exclude?: string | string[]
  transform?: (item: WorkspaceSourceItem) => WorkspaceContent | WorkspaceSourceItem | Promise<WorkspaceContent | WorkspaceSourceItem>
}

export function files(options: FilesLoaderOptions = {}): WorkspaceLoader {
  const matchesInclude = options.include ? createMatchesAny(options.include) : undefined
  const matchesExclude = options.exclude ? createMatchesAny(options.exclude) : undefined
  const shouldLoad = (path: string) => {
    if (matchesInclude && !matchesInclude(path)) return false
    if (matchesExclude && matchesExclude(path)) return false
    return true
  }

  return {
    name: "files",
    async load(ctx: LoaderContext) {
      for (const source of ctx.sources) {
        ctx.signal?.throwIfAborted()
        const sourceContext = createSourceContext({
          name: ctx.workspace,
          rootDir: ctx.rootDir,
          sourceRootDir: ctx.sourceRootDir,
        }, { key: source.key, mountPath: "" }, ctx.store, { abortSignal: ctx.signal })
        await prepareWorkspaceSource(source, sourceContext)
        ctx.signal?.throwIfAborted()
        const keys = await source.getKeys(sourceContext)
        const batchSize = source.independentReads ? filesLoaderConcurrency : 1
        for (let offset = 0; offset < keys.length; offset += batchSize) {
          ctx.signal?.throwIfAborted()
          const chunk = keys.slice(offset, offset + batchSize)
          const rawItems = await mapWithLimit(chunk, filesLoaderConcurrency, async (key) => {
            ctx.signal?.throwIfAborted()
            return await source.getItem(key, sourceContext)
          })
          const prepared: PreparedFile[] = []
          for (const rawItem of rawItems) {
            ctx.signal?.throwIfAborted()
            const rawPath = normalizeWorkspacePath(rawItem.path || rawItem.key)
            if (!shouldLoad(rawPath)) continue

            const transformed = options.transform ? await options.transform(rawItem) : rawItem
            ctx.signal?.throwIfAborted()
            const item = typeof transformed === "string" || isWorkspaceBytes(transformed)
              ? { ...rawItem, content: transformed }
              : transformed
            const path = normalizeWorkspacePath(item.path || rawPath)
            const content = item.content ?? (typeof item.data === "undefined" ? "" : JSON.stringify(item.data, null, 2))
            const digest = ctx.generateDigest({ content, metadata: item.metadata, mediaType: item.mediaType })
            const entry = {
              content,
              digest,
              item,
              metaKey: `loader:files:${source.key}:${path}:digest`,
              path,
            }
            if (options.transform || batchSize === 1) await writeEntry(ctx, entry)
            else prepared.push(entry)
          }
          if (!prepared.length) continue
          const seenPaths = new Set<string>()
          const unchanged = await mapWithLimit(prepared, filesLoaderConcurrency, async (entry) => {
            if (seenPaths.has(entry.path)) return undefined
            seenPaths.add(entry.path)
            return await isUnchanged(ctx, entry)
          })
          for (const [index, entry] of prepared.entries()) {
            await writeEntry(ctx, entry, unchanged[index])
          }
        }
      }
    },
  }
}

interface PreparedFile {
  content: WorkspaceContent
  digest: string
  item: WorkspaceSourceItem
  metaKey: string
  path: string
}

async function isUnchanged(ctx: LoaderContext, entry: PreparedFile) {
  ctx.signal?.throwIfAborted()
  const previousDigest = await ctx.store.getMeta?.(entry.metaKey)
  ctx.signal?.throwIfAborted()
  return previousDigest === entry.digest && Boolean(await ctx.store.stat(entry.path))
}

async function writeEntry(ctx: LoaderContext, entry: PreparedFile, prefetched?: boolean) {
  const unchanged = prefetched ?? await isUnchanged(ctx, entry)
  ctx.signal?.throwIfAborted()
  if (unchanged) return
  await ctx.store.writeFile(entry.path, {
    path: entry.path,
    content: entry.content,
    mediaType: entry.item.mediaType,
    metadata: entry.item.metadata,
  })
  ctx.signal?.throwIfAborted()
  await ctx.store.setMeta?.(entry.metaKey, entry.digest)
}
