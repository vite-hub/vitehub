import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import { sourceError } from "./errors.ts"

import type { Source, SourceContext, SourceEntry, SourceItem, SourceKey } from "./types.ts"

/** One part of a parent item. Its key is unique inside the parent and has no `#`. */
export type SplitSourcePart = SourceItem<string, unknown, object>

export interface SplitSourceOptions<TSource extends Source, TPart extends SplitSourcePart> {
  /** The Source whose items are split. */
  source: TSource
  /** Defaults to the parent Source name. */
  name?: string
  /** Returns the parts of one parent item, in order. Return an empty array to skip the item. */
  split(item: SourceEntry<TSource>): readonly TPart[] | Promise<readonly TPart[]>
}

/** A part's key: the parent key, `#`, and the part key. */
export type SplitSourceKey<TSource extends Source> = `${SourceKey<TSource>}#${string}`

/** A part as the split Source returns it: its full key, and the parent's path when the part has none. */
export type SplitSourceItem<TSource extends Source, TPart extends SplitSourcePart> = Omit<TPart, "key"> & {
  key: SplitSourceKey<TSource>
}

type SplitSourceMeta<TSource extends Source> = NonNullable<TSource["getMeta"]> extends (...args: any[]) => infer TResult
  ? TResult
  : Promise<undefined>

export type SplitSource<TSource extends Source, TPart extends SplitSourcePart> = Omit<Source<SplitSourceKey<TSource>>, "getItem" | "getItems" | "getMeta"> & {
  getItem(key: SplitSourceKey<TSource>, ctx: SourceContext): Promise<SplitSourceItem<TSource, TPart>>
  getItems(ctx: SourceContext): Promise<SplitSourceItem<TSource, TPart>[]>
  getMeta(key: SplitSourceKey<TSource>, ctx: SourceContext): SplitSourceMeta<TSource>
}

/** Split each item of a Source into parts, such as the sections of a Markdown file. Each part is an item. */
export function splitSource<const TSource extends Source, TPart extends SplitSourcePart>(
  options: SplitSourceOptions<TSource, TPart>,
): SplitSource<TSource, TPart> {
  const parent: Source = options.source
  type Item = SplitSourceItem<TSource, TPart>
  type Parts = Map<string, Item>
  const splitCaches = new WeakMap<SourceContext, Map<string, Promise<Parts>>>()

  async function partsOf(item: SourceItem): Promise<Parts> {
    // SAFETY: The parent Source returned this item, so it is an entry of TSource.
    const parts: unknown = await options.split(item as SourceEntry<TSource>)
    if (!Array.isArray(parts)) {
      throw sourceError(`[vitehub] splitSource() split() must return an array for ${JSON.stringify(item.key)}.`)
    }
    const indexed: Parts = new Map()
    parts.forEach((part: TPart) => {
      if (!part.key || part.key.includes("#")) {
        throw sourceError(`[vitehub] splitSource() part key ${JSON.stringify(part.key)} in ${JSON.stringify(item.key)} must be a non-empty string without "#".`)
      }
      // SAFETY: The parent Source returned item.key, so it is a SourceKey<TSource>.
      const key = `${item.key}#${part.key}` as SplitSourceKey<TSource>
      if (indexed.has(key)) {
        throw sourceError(`[vitehub] splitSource() returned the part key ${JSON.stringify(part.key)} twice for ${JSON.stringify(item.key)}.`)
      }
      const path = part.path ?? item.path
      const metadata = item.metadata === undefined
        ? part.metadata
        : part.metadata === undefined
          ? item.metadata
          : { ...item.metadata, ...part.metadata }
      const result: Item = {
        ...part,
        key,
        ...(path === undefined ? {} : { path }),
        ...(metadata === undefined ? {} : { metadata }),
      }
      indexed.set(key, result)
    })
    return indexed
  }

  function cachedPartsOf(item: SourceItem | string, ctx: SourceContext): Promise<Parts> {
    let splitCache = splitCaches.get(ctx)
    if (!splitCache) {
      splitCache = new Map()
      splitCaches.set(ctx, splitCache)
    }
    const key = typeof item === "string" ? item : item.key
    const cached = splitCache.get(key)
    if (cached) return cached
    const result = typeof item === "string" ? parent.getItem(key, ctx).then(partsOf) : partsOf(item)
    splitCache.set(key, result)
    result.catch(() => splitCache.delete(key))
    return result
  }

  async function getItems(ctx: SourceContext): Promise<Item[]> {
    const globReader = parent.getItems && Reflect.get(parent.getItems, Symbol.for("vitehub.source.glob.getItems"))
    const groups = globReader
      ? await mapWithLimit(await parent.getKeys(ctx), 32, key => cachedPartsOf(key, ctx))
      : await Promise.all((parent.getItems ? await parent.getItems(ctx) : await parent.getKeys(ctx)).map(item => cachedPartsOf(item, ctx)))
    const items: Item[] = []
    for (const group of groups) {
      for (const part of group.values()) items.push(part)
    }
    return items
  }

  return {
    name: options.name ?? parent.name,
    capabilities: defineDriverCapabilities(options.name ?? parent.name, {
      files: true,
      revision: parent.capabilities?.revision ?? Boolean(parent.resolveRevision),
      meta: parent.capabilities?.meta ?? Boolean(parent.getMeta),
    }, {
      meta: `The parent Source "${parent.name}" has no metadata.`,
      revision: `The parent Source "${parent.name}" has no revision.`,
    }),
    ...(parent.cache === undefined ? {} : { cache: parent.cache }),
    ...(parent.fingerprint === undefined ? {} : { fingerprint: parent.fingerprint }),
    ...(parent.resolveRevision ? { resolveRevision: (ctx: SourceContext) => parent.resolveRevision!(ctx) } : {}),
    ...(parent.prepare ? { prepare: (ctx: SourceContext) => parent.prepare!(ctx) } : {}),
    async getKeys(ctx) {
      return (await getItems(ctx)).map(part => part.key)
    },
    async getItem(key, ctx) {
      const id = String(key)
      const at = id.lastIndexOf("#")
      if (at < 1) throw sourceError(`[vitehub] splitSource() key ${JSON.stringify(id)} has no "#" between the item and the part.`)
      const parts = await cachedPartsOf(id.slice(0, at), ctx)
      const part = parts.get(key)
      if (!part) throw sourceError(`[vitehub] splitSource() could not find ${JSON.stringify(key)}.`)
      return part
    },
    getMeta(key, ctx) {
      // SAFETY: A valid part delegates metadata to its parent, and a parent without getMeta returns undefined.
      return (async () => {
        const id = String(key)
        const at = id.lastIndexOf("#")
        if (at < 1) return undefined
        const parentKey = id.slice(0, at)
        const cached = splitCaches.get(ctx)?.get(parentKey)
        if (!cached) return await parent.getMeta?.(parentKey, ctx)
        const parts = await cached
        if (!parts.has(key)) {
          throw sourceError(`[vitehub] splitSource() could not find ${JSON.stringify(key)}.`)
        }
        return await parent.getMeta?.(parentKey, ctx)
      })() as SplitSourceMeta<TSource>
    },
    getItems,
  }
}
