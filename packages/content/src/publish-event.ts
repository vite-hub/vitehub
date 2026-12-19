/**
 * Local listeners get the new revision of the ref they follow after a draft or publish commit.
 * The durable events of a publish stay separate: the `onPublish()` listeners, then one `content.publish` event for each
 * published document, with its path, tenant, collection, and id. If a callback fails, we still save the events before
 * publish() reports the callback error. The documents are already published.
 */
import { emitCommittedHubEvent, hasHubEventListeners } from "@vite-hub/runtime/internal/hub-events"

import type { ContentPublishedDocument, ContentPublishResult, ContentRef } from "./collections-runtime.ts"
import type { ContentBaseReader } from "./overlay.ts"

export async function publishedDocuments(listeners: ReadonlyArray<(collections: string[]) => Promise<void> | void>, { documents, revision }: ContentPublishResult, pathFor: (document: ContentPublishedDocument) => string, tenant: string | null): Promise<void> {
  if (!revision) return
  const collections = [...new Set(documents.map(document => document.collection))]
  try {
    for (const listener of listeners) await listener(collections)
  }
  finally {
    if (hasHubEventListeners("content.publish")) {
      for (const document of documents) {
        const path = pathFor(document)
        await emitCommittedHubEvent("content.publish", { path, tenant, collection: document.collection, id: document.id }, `${revision.id}:${path}`)
      }
    }
  }
}

export interface ContentEvents {
  notify(ref: ContentRef, revision: string): void
  onChange(ref: ContentRef, listener: (revision: string) => void): () => void
  onPublish(listener: (collections: string[]) => Promise<void> | void): void
  published(result: ContentPublishResult, pathFor: (document: ContentPublishedDocument) => string): Promise<void>
  clear(): void
}

export function createContentEvents(tenant: string | null): ContentEvents {
  const draftListeners = new Set<(revision: string) => void>()
  const publishedListeners = new Set<(revision: string) => void>()
  function listenersFor(ref: ContentRef) {
    return ref === "draft" ? draftListeners : publishedListeners
  }

  function notify(ref: ContentRef, revision: string): void {
    for (const listener of listenersFor(ref)) {
      void Promise.resolve().then(() => listener(revision)).catch((error: unknown) => {
        console.warn(`[vitehub] Content ${ref} change listener failed:`, error)
      })
    }
  }

  const publishListeners: Array<(collections: string[]) => Promise<void> | void> = []
  return {
    notify,
    onChange(ref, listener) {
      const listeners = listenersFor(ref)
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    onPublish(listener) {
      publishListeners.push(listener)
    },
    async published(result, pathFor) {
      if (result.revision) notify("published", result.revision.id)
      await publishedDocuments(publishListeners, result, pathFor, tenant)
    },
    clear() {
      draftListeners.clear()
      publishedListeners.clear()
      publishListeners.length = 0
    },
  }
}

/** The events of a tenant whose documents merge the base: a base publish changes both of its refs. */
export function withBasePublishes(events: ContentEvents, base: Pick<ContentBaseReader, "onPublish">): ContentEvents {
  return {
    ...events,
    onChange(ref, listener) {
      const stops = [events.onChange(ref, listener), base.onPublish(listener)]
      return () => { for (const stop of stops) stop() }
    },
  }
}
