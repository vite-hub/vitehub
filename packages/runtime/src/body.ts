/* Read a Response within a byte limit. Stop the body without waiting for cancellation to finish. */
import { runtimeErrorDiagnostics } from "./error-diagnostics.ts"

export type ReadBodyOptions<As extends "text" | "bytes" = "text"> = {
  /** The most bytes to accept. Use a finite, non-negative number. */
  maxBytes: number
  truncate?: boolean
} & (As extends "bytes" ? { as: "bytes" } : { as?: "text" })

/**
 * Read the body of a `Response` as UTF-8 text (default) or as a `Uint8Array` (`as: "bytes"`).
 * Throw `RUNTIME_BODY_TOO_LARGE` if the body exceeds `maxBytes`. With `truncate: true`, return the first `maxBytes` bytes,
 * cancel the rest, and drop a UTF-8 character that the limit cuts. Check `Content-Length` first for bodies without
 * content encoding. Count stream bytes even when the header is missing or incorrect.
 * Throw `RUNTIME_BODY_LIMIT_INVALID` if `maxBytes` is not finite and non-negative.
 */
export async function readBody(response: Response, options: ReadBodyOptions<"bytes">): Promise<Uint8Array<ArrayBuffer>>
export async function readBody(response: Response, options: ReadBodyOptions<"text">): Promise<string>
export async function readBody(response: Response, { maxBytes, as = "text", truncate = false }: ReadBodyOptions<"text" | "bytes">): Promise<string | Uint8Array<ArrayBuffer>> {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) {
    throw runtimeErrorDiagnostics.RUNTIME_BODY_LIMIT_INVALID({ limit: String(maxBytes) })
  }
  const byteLimit = truncate ? Math.floor(maxBytes) : maxBytes
  const tooLarge = () => runtimeErrorDiagnostics.RUNTIME_BODY_TOO_LARGE({ limit: String(maxBytes) })
  const { body, headers } = response
  if (!body) return as === "bytes" ? new Uint8Array(0) : ""
  const encoding = headers.get("content-encoding")
  if (!truncate && (encoding === null || encoding.toLowerCase() === "identity") && Number(headers.get("content-length")) > maxBytes) {
    void body.cancel().catch(() => undefined)
    throw tooLarge()
  }
  const chunks: Uint8Array[] = []
  let size = 0
  let cut = false
  const reader = body.getReader()
  try {
    for (;;) {
      if (truncate && size === byteLimit) {
        cut = true
        void reader.cancel().catch(() => undefined)
        break
      }
      const chunk = await reader.read()
      if (chunk.done) break
      let value = chunk.value
      if (size + value.byteLength > byteLimit) {
        if (!truncate) {
          void reader.cancel().catch(() => undefined)
          throw tooLarge()
        }
        value = value.subarray(0, byteLimit - size)
      }
      chunks.push(value)
      size += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return as === "bytes" ? bytes : new TextDecoder().decode(bytes, { stream: cut })
}
