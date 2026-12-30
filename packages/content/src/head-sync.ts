/**
 * Brings the loaded Comark instances of one ref up to its head. Calls that overlap on a ref share one pass, and
 * `refreshed` runs for each instance whose documents changed since its last load, with the ids of those documents.
 */
import type { ContentHistorySource, ContentRef } from "./collections-runtime.ts"
import type { ComarkContent } from "comark-content"

interface LoadedInstance { instance: ComarkContent, source: ContentHistorySource }

export function createHeadSync(options: {
  loaded: (ref: ContentRef) => LoadedInstance[]
  head: (ref: ContentRef) => Promise<string | null>
  refreshed: (ref: ContentRef, instance: ComarkContent, ids: string[]) => Promise<unknown>
}): (ref: ContentRef) => Promise<void> {
  const syncing = new Map<ContentRef, Promise<void>>()
  return async (ref) => {
    let pending = syncing.get(ref)
    if (!pending) {
      pending = (async () => {
        const loaded = options.loaded(ref).filter(({ instance }) => instance.status !== "created" && instance.status !== "disposed")
        if (!loaded.length) return
        const head = await options.head(ref)
        await Promise.all(loaded.filter(({ source }) => source.loadedRevision !== head).map(async ({ instance, source }) => {
          const before = source.loadedFiles
          await instance.refresh()
          const after = source.loadedFiles
          if (!before || !after) return
          const ids = new Set<string>()
          for (const path of new Set([...before.keys(), ...after.keys()])) {
            if (before.get(path) !== after.get(path)) ids.add(source.idFor(path))
          }
          if (ids.size) await options.refreshed(ref, instance, [...ids])
        }))
      })().finally(() => {
        syncing.delete(ref)
      })
      syncing.set(ref, pending)
    }
    await pending
  }
}
