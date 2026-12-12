/**
 * The `blob.upload` event of a stored object. Blob saves it after a write that keeps its object: `put()`, the
 * `complete()` of a multipart upload, and the `complete` step of a direct upload. It carries the pathname, size, and
 * content type, never the bytes. A failed save is logged and never fails the upload that already succeeded.
 */
import { emitHubEvent } from "@vite-hub/runtime/internal/hub-events"

import type { BlobObject } from "../types.ts"

export async function emitBlobUpload(store: string, object: BlobObject, onFailure?: (error: unknown) => void): Promise<void> {
  try {
    await emitHubEvent("blob.upload", { store, pathname: object.pathname, size: object.size ?? 0, ...(object.contentType ? { contentType: object.contentType } : {}) })
  }
  catch (error) {
    if (onFailure) onFailure(error)
    else console.warn(`[vitehub] Blob stored ${object.pathname} but could not save its upload event: ${error instanceof Error ? error.message : String(error)}`)
  }
}
