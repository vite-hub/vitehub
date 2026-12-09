/* Check known sizes and count the actual bytes of a bounded Blob read. */
import { readBody } from "@vite-hub/runtime/body"

import { blobErrors } from "../error-diagnostics.ts"

export function checkBlobReadSize(pathname: string, maxBytes: number, size?: number, body?: ReadableStream) {
  if (!(size !== undefined && size > maxBytes)) return
  if (body) void body.cancel().catch(() => undefined)
  throw blobErrors.BLOB_READ_TOO_LARGE({ maxBytes, pathname })
}

export async function readBlobBytes(pathname: string, maxBytes: number, body: ReadableStream, size?: number) {
  checkBlobReadSize(pathname, maxBytes, size, body)
  try {
    return await readBody(new Response(body), { as: "bytes", maxBytes })
  }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "RUNTIME_BODY_TOO_LARGE") {
      throw blobErrors.BLOB_READ_TOO_LARGE({ maxBytes, pathname })
    }
    throw error
  }
}
