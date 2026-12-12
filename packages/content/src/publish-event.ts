/**
 * What follows a commit to `published`: the `onPublish()` listeners, then one `content.publish` event for each
 * published document, with its path only. A listener that throws fails the publish, as before. A failed save of an
 * event is logged, because the documents are already published.
 */
import { emitHubEvent } from "@vite-hub/runtime/internal/hub-events"

export async function publishedDocuments(listeners: ReadonlyArray<(collections: string[]) => Promise<void> | void>, collections: string[], paths: string[], revision: string): Promise<void> {
  for (const listener of listeners) await listener(collections)
  for (const path of paths) {
    await emitHubEvent("content.publish", { path }, { key: `${revision}:${path}` }).catch(error => console.warn(`[vitehub] Content published ${JSON.stringify(path)} but could not save its event: ${error instanceof Error ? error.message : String(error)}`))
  }
}
