import { runtimeErrorDiagnostics } from "./error-diagnostics.ts"

export interface ReadBodyOptions<As extends "text" | "bytes" = "text"> {
  /** The most bytes to accept. The read stops with `RUNTIME_BODY_TOO_LARGE` when the body is larger. */
  maxBytes: number
  /** `"text"` decodes UTF-8 (the default). `"bytes"` returns a `Uint8Array`. */
  as?: As
}

/**
 * Read the body of a `Response` that must fit in `maxBytes`. It checks `Content-Length` first and refuses a larger
 * body before it reads a byte. It also counts the bytes that arrive, and cancels the body at the first chunk over the
 * limit, so a server that lies about its size, or sends no size, cannot fill memory. It throws `RUNTIME_BODY_TOO_LARGE`.
 */
export async function readBody(response: Response, options: ReadBodyOptions<"bytes">): Promise<Uint8Array<ArrayBuffer>>
export async function readBody(response: Response, options: ReadBodyOptions<"text">): Promise<string>
export async function readBody(response: Response, { maxBytes, as = "text" }: ReadBodyOptions<"text" | "bytes">): Promise<string | Uint8Array<ArrayBuffer>> {
  const tooLarge = () => runtimeErrorDiagnostics.RUNTIME_BODY_TOO_LARGE({ limit: String(maxBytes) })
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel()
    throw tooLarge()
  }
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = response.body?.getReader()
  for (;;) {
    const chunk = await reader?.read()
    if (!chunk || chunk.done) break
    size += chunk.value.byteLength
    if (size > maxBytes) {
      await reader?.cancel()
      throw tooLarge()
    }
    chunks.push(chunk.value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return as === "bytes" ? bytes : new TextDecoder().decode(bytes)
}
