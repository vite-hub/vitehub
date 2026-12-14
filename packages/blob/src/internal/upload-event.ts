/**
 * The `blob.upload` event of a stored object. Blob saves it after a write that keeps its object: `put()`, the
 * `complete()` of a multipart upload, and the `complete` step of a direct upload. It carries the pathname, size, and
 * content type, never the bytes. A retry keeps the upload key. Overwriting the same path creates a new key.
 */
import { emitCommittedHubEvent, hasHubEventListeners } from "@vite-hub/runtime/internal/hub-events"

import type { BlobObject } from "../types.ts"

export async function emitBlobUpload(store: string, object: BlobObject, onFailure?: (error: unknown) => void): Promise<void> {
  if (!hasHubEventListeners("blob.upload")) return
  const data = { store, pathname: object.pathname, size: object.size ?? 0, ...(object.contentType ? { contentType: object.contentType } : {}) }
  await emitCommittedHubEvent("blob.upload", data, crypto.randomUUID(), onFailure)
}
