import { blobErrorDiagnostics, blobErrors } from "./error-diagnostics.ts"

import type { BlobStorage, BlobStoreOptions, ReadonlyBlobStorage } from "./types.ts"

/** Returns the mode of `blob.store()` options. An unknown mode throws, so a typo never gives a writable handle. */
export function blobStoreMode(options: BlobStoreOptions | undefined): "read" | "write" {
  const mode = options?.mode ?? "write"
  if (mode !== "read" && mode !== "write") {
    throw blobErrorDiagnostics.BLOB_STORE_MODE_INVALID({ message: `Blob store mode must be "read" or "write", not ${JSON.stringify(mode)}.` })
  }
  return mode
}

/** Wraps a Blob handle in one that has only its read methods. Write methods are absent, not stubbed. */
export function readonlyBlobStorage(storage: BlobStorage): ReadonlyBlobStorage {
  return {
    get capabilities() {
      return storage.capabilities
    },
    media: {
      get: pathname => storage.media.get(pathname),
      list: options => storage.media.list(options),
      variants: pathname => storage.media.variants(pathname),
    },
    get: (pathname, options) => storage.get(pathname, options),
    head: pathname => storage.head(pathname),
    list: options => storage.list(options),
    serve: (request, pathname, options) => storage.serve(request, pathname, options),
    stream: (pathname, options) => storage.stream(pathname, options),
    url: pathname => storage.url(pathname),
    async sign(pathname, options) {
      if (options.method !== "GET") return [blobErrors.BLOB_STORE_READ_ONLY(), undefined]
      return storage.sign(pathname, options)
    },
  }
}
