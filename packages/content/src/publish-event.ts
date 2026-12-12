/**
 * What follows a commit to `published`: the `onPublish()` listeners, then one `content.publish` event for each
 * published document, with its path only. A listener that throws fails the publish, as before. A failed save of an
 * event is logged, because the documents are already published.
 */
import { emitHubEvent } from "@vite-hub/runtime/internal/hub-events"

import type { ContentPublishedDocument, ContentPublishResult } from "./collections-runtime.ts"

export async function publishedDocuments(listeners: ReadonlyArray<(collections: string[]) => Promise<void> | void>, { documents, revision }: ContentPublishResult, pathFor: (document: ContentPublishedDocument) => string): Promise<void> {
  if (!revision) return
  const collections = [...new Set(documents.map(document => document.collection))]
  for (const listener of listeners) await listener(collections)
  for (const document of documents) {
    const path = pathFor(document)
    await emitHubEvent("content.publish", { path }, { key: `${revision.id}:${path}` }).catch(error => console.warn(`[vitehub] Content published ${JSON.stringify(path)} but could not save its event: ${error instanceof Error ? error.message : String(error)}`))
  }
}
