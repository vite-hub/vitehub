/*
 * The Comark hub of the base content or of one tenant: the shared Source instances plus one instance per collection,
 * which reads the collection from the Workspace history of that runtime. `draft()` pins the collection instances to
 * the `draft` ref, `sync(ref)` refreshes the loaded instances of a ref whose head moved and hands the changed ids to
 * `refreshed`, and a publish refreshes the published ones. `dispose()` disposes only the collection instances, since
 * the Source instances are shared.
 */
import { contentHub } from "./content-hub.ts"
import { createHeadSync } from "./head-sync.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"

import type { ComarkContent, ContentHubOptions } from "comark-content"
import type { ContentHub } from "./content-hub.ts"
import type { ContentRef } from "./collections-runtime.ts"
import type { ContentCollectionsRuntime, ContentHistorySource } from "./collections-types.ts"

export interface CollectionHubs {
  /** The hub of the `published` ref. */
  readonly hub: ContentHub<ComarkContent[]>
  /** The hub with every collection pinned to the `draft` ref. */
  draft(): ContentHub<ComarkContent[]>
  /** Refresh the loaded collection instances of a ref when its head moved. */
  sync(ref: ContentRef): Promise<void>
  dispose(): Promise<void>
}

type Loaded = Array<{ instance: ComarkContent, source: ContentHistorySource }>

export function createCollectionHubs(sources: ComarkContent[], documents: ContentCollectionsRuntime | undefined, open: (name: string, source: ContentHistorySource) => ComarkContent, options: ContentHubOptions, refreshed: (ref: ContentRef, instance: ComarkContent, ids: string[]) => Promise<unknown>): CollectionHubs {
  const published: Loaded = []
  for (const name of documents?.collections.keys() ?? []) {
    if (sources.some(source => source.name === name)) throw contentErrorDiagnostics.CONTENT_COLLECTION_NAME_TAKEN({ name })
    const source = documents!.comarkSource(name)
    published.push({ instance: open(name, source), source })
  }
  const hub = contentHub([...sources, ...published.map(({ instance }) => instance)], options)
  let draft: { hub: ContentHub<ComarkContent[]>, loaded: Loaded } | undefined
  function draftHub() {
    if (!draft) {
      const pinned = hub.withRefs(Object.fromEntries(published.map(({ instance }) => [instance.name, "draft"])))
      const names = new Set(published.map(({ instance }) => instance.name))
      draft = {
        hub: pinned,
        // SAFETY: Collection instances read a ContentHistorySource, and withRef() pins it through comarkSource().
        loaded: pinned.instances.filter(instance => names.has(instance.name)).map(instance => ({ instance, source: instance.getSource(instance.name) as ContentHistorySource })),
      }
    }
    return draft
  }
  const live = (loaded: Loaded) => loaded.filter(({ instance }) => instance.status !== "created" && instance.status !== "disposed")
  documents?.events.onPublish(async (names) => {
    await Promise.all(live(published).filter(({ instance }) => names.includes(instance.name)).map(({ instance }) => instance.refresh()))
  })
  const sync = createHeadSync({ loaded: ref => ref === "draft" ? draftHub().loaded : published, head: ref => documents!.sourceHead(ref), refreshed })
  return {
    hub,
    draft: () => draftHub().hub,
    sync: async (ref) => {
      if (documents) await sync(ref)
    },
    async dispose() {
      await Promise.all([...published, ...draft?.loaded ?? []].map(({ instance }) => instance.dispose()))
    },
  }
}
