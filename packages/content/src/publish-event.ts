/**
 * What follows a commit to `published`: the `onPublish()` listeners, then one `content.publish` event for each
 * published document, with its path only. If a callback fails, we still save the events before
 * publish() reports the callback error. The documents are already published.
 */
import { emitCommittedHubEvent, hasHubEventListeners } from "@vite-hub/runtime/internal/hub-events"

import type { ContentPublishedDocument, ContentPublishResult } from "./collections-runtime.ts"

export async function publishedDocuments(listeners: ReadonlyArray<(collections: string[]) => Promise<void> | void>, { documents, revision }: ContentPublishResult, pathFor: (document: ContentPublishedDocument) => string): Promise<void> {
  if (!revision) return
  const collections = [...new Set(documents.map(document => document.collection))]
  try {
    for (const listener of listeners) await listener(collections)
  }
  finally {
    if (hasHubEventListeners("content.publish")) {
      for (const document of documents) {
        const path = pathFor(document)
        await emitCommittedHubEvent("content.publish", { path }, `${revision.id}:${path}`)
      }
    }
  }
}
