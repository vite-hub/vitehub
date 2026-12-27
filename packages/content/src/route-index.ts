import type { ComarkContent, ContentListFile } from "comark-content"

import { BoundedCache, memoize } from "./bounded-cache.ts"
import { contentPageKey, contentPagePath } from "./mcp.ts"
import { contentRoutedPages } from "./sitemap.ts"

import type { ContentSourceRef } from "./source-refs.ts"
import type { ContentCollectionsRuntime } from "./collections-types.ts"
import type { ContentSourceCommits } from "./content-source.ts"
import type { ContentRoutedPage, ContentSitemapSource } from "./sitemap.ts"

export interface ContentRouteIndexOptions {
  from(name: string): ComarkContent
  sourceCommits: ReadonlyMap<string, ContentSourceCommits>
  routedSources: readonly ContentSitemapSource[]
  sourceNames: readonly string[]
  listSources(names: readonly string[]): Promise<ContentListFile[]>
  tenant(): string | null
}

export interface ContentRouteIndex {
  attach(instance: ComarkContent): void
  sourceStamp(ref?: ContentSourceRef): Promise<string>
  bump(name?: string): void
  sourceMarkdownPage(key: string, site: string | undefined): Promise<ContentRoutedPage | undefined>
  collectionMarkdownPages(documents: ContentCollectionsRuntime, site: string): Promise<{ byKey: ReadonlyMap<string, ContentRoutedPage>, locs: ReadonlySet<string> }>
  historySourcePage(path: string, normalize: (path: string) => string): Promise<{ source: string, key: string } | null>
}

/**
 * Bounded per-state route indexes for routed Sources, published collection pages, and Source history lookups.
 * Invalidates automatically on head commit changes, cache refreshes/clears, and Comark manifest mutations.
 */
export function createContentRouteIndex(options: ContentRouteIndexOptions): ContentRouteIndex {
  const versions = new Map<string, number>()
  const routedSourceNames = options.routedSources.map(source => source.name)
  const dynamicRoutes = options.routedSources.some(source => typeof source.url === "function" || source.seo)
  const sourceRouteIndexes = new BoundedCache<Promise<ReadonlyMap<string, ContentRoutedPage>>>(32)
  const collectionRouteIndexes = new BoundedCache<Promise<{ byKey: ReadonlyMap<string, ContentRoutedPage>, locs: ReadonlySet<string> }>>(32)
  const historySourcePageIndexes = new BoundedCache<Promise<ReadonlyMap<string, { source: string, key: string }>>>(16)

  function bump(name?: string): void {
    if (name !== undefined) {
      if (versions.has(name)) versions.set(name, versions.get(name)! + 1)
      return
    }
    for (const key of versions.keys()) versions.set(key, versions.get(key)! + 1)
  }

  function attach(instance: ComarkContent): void {
    versions.set(instance.name, 0)
    const onMutation = () => bump(instance.name)
    instance.hooks.hook("file:bulk:load", onMutation)
    instance.hooks.hook("file:upsert", onMutation)
    instance.hooks.hook("file:remove", onMutation)
  }

  async function sourceStateStamp(names: readonly string[]): Promise<string> {
    const parts: string[] = []
    for (const name of names) {
      const instance = options.from(name)
      const commits = options.sourceCommits.get(name)
      const sha = commits ? (await commits.revision())?.id ?? "" : ""
      const manifest = await instance.manifest()
      const version = versions.get(name) ?? 0
      parts.push(`${name}:${sha}:${version}:${instance.status}:${manifest.time}`)
    }
    return parts.join("\0")
  }

  async function sourceStamp(ref?: ContentSourceRef): Promise<string> {
    const names = [...options.sourceNames].sort()
    const states = await Promise.allSettled(names.map(async name => {
      const revision = await options.sourceCommits.get(name)?.revision()
      if (revision) return revision.id
      const { items } = await options.from(name).manifest()
      return Object.keys(items).sort().map(key => {
        const file = items[key]!
        return [key, file.meta.hash ?? file.data]
      })
    }))
    return JSON.stringify([ref?.source, ref?.ref, ref?.sha, names.map((name, i) => {
      const state = states[i]!
      return [name, state.status === "fulfilled" ? state.value : null]
    })])
  }

  async function sourceMarkdownPage(key: string, site: string | undefined): Promise<ContentRoutedPage | undefined> {
    if (!routedSourceNames.length) return
    const load = async () => {
      const byKey = new Map<string, ContentRoutedPage>()
      for (const candidate of await contentRoutedPages([], site, options.routedSources, { all: true })) {
        if (!candidate.markdown) continue
        const pageKey = contentPageKey(contentPagePath(candidate.loc, site))
        if (!byKey.has(pageKey)) byKey.set(pageKey, candidate)
      }
      return byKey
    }
    if (dynamicRoutes) return (await load()).get(key)
    const stamp = await sourceStateStamp(routedSourceNames)
    const index = await memoize(sourceRouteIndexes, `${site ?? ""}\0${stamp}`, load)
    return index.get(key)
  }

  async function collectionMarkdownPages(documents: ContentCollectionsRuntime, site: string): Promise<{ byKey: ReadonlyMap<string, ContentRoutedPage>, locs: ReadonlySet<string> }> {
    const head = await documents.head("published")
    const tenant = options.tenant()
    return await memoize(collectionRouteIndexes, `${tenant ?? ""}\0${site}\0${head ?? ""}`, async () => {
      const byKey = new Map<string, ContentRoutedPage>()
      const locs = new Set<string>()
      for (const candidate of await contentRoutedPages([...documents.collections.values()], site, [], { all: true })) {
        locs.add(candidate.loc)
        if (!candidate.markdown) continue
        const pageKey = contentPageKey(contentPagePath(candidate.loc, site))
        if (!byKey.has(pageKey)) byKey.set(pageKey, candidate)
      }
      return { byKey, locs }
    })
  }

  async function historySourcePage(path: string, normalize: (path: string) => string): Promise<{ source: string, key: string } | null> {
    if (!options.sourceNames.length) return null
    const stamp = await sourceStateStamp(options.sourceNames)
    const index = await memoize(historySourcePageIndexes, stamp, async () => {
      const byPath = new Map<string, { source: string, key: string }>()
      for (const file of await options.listSources(options.sourceNames)) {
        const normalized = normalize(file.path)
        if (byPath.has(normalized)) continue
        const { source, key } = file.meta
        byPath.set(normalized, { source, key: key.startsWith(`${source}/`) ? key.slice(source.length + 1) : key })
      }
      return byPath
    })
    return index.get(normalize(path)) ?? null
  }

  return { attach, bump, sourceStamp, sourceMarkdownPage, collectionMarkdownPages, historySourcePage }
}
