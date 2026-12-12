/**
 * Contract: early `If-None-Match` revalidation for handlers that know their version before doing work.
 * `notModified` returns a bodiless 304 when a GET or HEAD request matches the entity-tag, and `undefined` otherwise.
 * Uses the same weak comparison as the compressor, so a tag the compressor weakened still matches.
 */
import { compressErrors } from "./errors.ts"
import { matches } from "./etag.ts"

const ENTITY_TAG = /^(?:W\/)?"[\x21\x23-\x7E\x80-\xFF]*"$/

/**
 * Answers a conditional GET or HEAD with 304 before the handler builds its body.
 * Use the same `etag` on the full response (a weak tag if shared across encodings).
 * Pass the full response's cache headers, including `Vary` when it varies by encoding.
 */
export function notModified(request: Request, etag: string, init?: { headers?: ConstructorParameters<typeof Headers>[0] }): Response | undefined {
  if (!ENTITY_TAG.test(etag)) {
    throw compressErrors.COMPRESS_OPTION_INVALID({ expected: 'a quoted entity-tag such as \'W/"v1"\'', option: "etag", value: etag })
  }
  if (request.method !== "GET" && request.method !== "HEAD") return
  const condition = request.headers.get("if-none-match")
  if (!condition || !matches(condition, etag)) return
  const headers = new Headers(init?.headers)
  headers.set("etag", etag)
  return new Response(null, { status: 304, headers })
}
