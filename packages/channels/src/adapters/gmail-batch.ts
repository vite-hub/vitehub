/*
 * Encodes and decodes Google Gmail HTTP Batch API (`multipart/mixed`) payloads.
 * Owns: request serialization for `POST https://gmail.googleapis.com/batch/gmail/v1` and per-part HTTP response parsing.
 * Invariants: handles CRLF and LF delimiters, quoted or unquoted multipart boundaries, and UTF-8 bodies without losing part ordering.
 * Does not: perform network I/O, authenticate requests, or map HTTP errors to diagnostics. `gmail-client.ts` owns those.
 */
import { isRecord } from "@vite-hub/internal/object"

import type { GmailRequest } from "./gmail-client.ts"

export const gmailBatchUrl = "https://gmail.googleapis.com/batch/gmail/v1"
export const gmailBatchFullChunkSize = 20
export const gmailBatchLightChunkSize = 50

export interface GmailBatchPartResponse {
  body: unknown
  ok: boolean
  status: number
}

export type GmailBatchResult =
  | { fallback: true }
  | { fallback: false, parts: GmailBatchPartResponse[] }

export type GmailBatchExecutor = (requests: readonly GmailRequest[]) => Promise<GmailBatchResult>

/** Serializes Gmail REST requests as a single `multipart/mixed` HTTP batch body. */
export function encodeGmailBatchRequest(
  requests: readonly GmailRequest[],
  toUrl: (request: GmailRequest) => string,
): { body: string, boundary: string, contentType: string } {
  const boundary = `batch_${crypto.randomUUID().replaceAll("-", "")}`
  const parts: string[] = []
  for (let index = 0; index < requests.length; index++) {
    const request = requests[index]!
    const url = new URL(toUrl(request))
    const innerBody = request.body ? JSON.stringify(request.body) : undefined
    const inner = innerBody === undefined
      ? `${request.method} ${url.pathname}${url.search} HTTP/1.1\r\n`
      : `${request.method} ${url.pathname}${url.search} HTTP/1.1\r\nContent-Type: application/json\r\n\r\n${innerBody}`
    parts.push(`--${boundary}\r\nContent-Type: application/http\r\nContent-ID: <item-${index}>\r\n\r\n${inner}\r\n`)
  }
  return {
    body: `${parts.join("")}--${boundary}--\r\n`,
    boundary,
    contentType: `multipart/mixed; boundary=${boundary}`,
  }
}

/** Reads the multipart boundary parameter from a `Content-Type` header. */
export function extractMultipartBoundary(contentType: string | null): string | undefined {
  if (!contentType || !/^multipart\/[^;\s]+/i.test(contentType.trim())) return undefined
  const match = /;\s*boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentType)
  const boundary = match?.[1] ?? match?.[2]
  return boundary || undefined
}

function splitHeaderAndBody(text: string): [string, string] | undefined {
  const crlf = text.indexOf("\r\n\r\n")
  const lf = text.indexOf("\n\n")
  if (crlf >= 0 && (lf < 0 || crlf < lf)) return [text.slice(0, crlf), text.slice(crlf + 4)]
  if (lf >= 0) return [text.slice(0, lf), text.slice(lf + 2)]
  return undefined
}

function parseJsonBody(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  try {
    return JSON.parse(trimmed)
  }
  catch {
    return undefined
  }
}

/** Parses a Gmail `multipart/mixed` batch response into per-request status and JSON bodies in request order. */
export function parseGmailBatchResponse(
  body: string,
  contentType: string | null,
  expectedCount: number,
): GmailBatchPartResponse[] | undefined {
  const boundary = extractMultipartBoundary(contentType)
  if (!boundary || expectedCount < 0) return undefined
  const delimiter = `--${boundary}`
  let pos = body.indexOf(delimiter)
  if (pos < 0) return undefined

  const results = Array.from<GmailBatchPartResponse | undefined>({ length: expectedCount })
  let sequentialIndex = 0
  while (true) {
    pos += delimiter.length
    if (body.startsWith("--", pos)) break
    while (pos < body.length && (body.charCodeAt(pos) === 32 || body.charCodeAt(pos) === 9)) pos += 1
    if (body.startsWith("\r\n", pos)) pos += 2
    else if (body.charCodeAt(pos) === 10) pos += 1
    else return undefined

    const partStart = pos
    let nextBoundary = -1
    let searchFrom = partStart
    while (true) {
      const candidate = body.indexOf(delimiter, searchFrom)
      if (candidate < 0) return undefined
      const beforeOk = candidate === partStart || body.charCodeAt(candidate - 1) === 10
      const afterPos = candidate + delimiter.length
      const afterChar = body.charCodeAt(afterPos)
      const afterOk = body.startsWith("--", afterPos) || afterChar === 13 || afterChar === 10 || afterChar === 32 || afterChar === 9
      if (beforeOk && afterOk) {
        nextBoundary = candidate
        break
      }
      searchFrom = candidate + delimiter.length
    }

    let partEnd = nextBoundary
    if (partEnd > partStart && body.charCodeAt(partEnd - 1) === 10) partEnd -= 1
    if (partEnd > partStart && body.charCodeAt(partEnd - 1) === 13) partEnd -= 1
    const rawPart = body.slice(partStart, partEnd)
    pos = nextBoundary

    const outer = splitHeaderAndBody(rawPart)
    if (!outer) return undefined
    const [outerHeaders, innerRaw] = outer
    const cidMatch = /^content-id\s*:\s*<?(?:response-)?item-(\d+)>?\s*$/im.exec(outerHeaders)
    const partIndex = cidMatch ? Number(cidMatch[1]) : sequentialIndex
    sequentialIndex += 1
    if (!Number.isSafeInteger(partIndex) || partIndex < 0 || partIndex >= expectedCount || results[partIndex] !== undefined) {
      return undefined
    }

    const inner = splitHeaderAndBody(innerRaw)
    const innerHead = inner ? inner[0] : innerRaw
    const innerBody = inner ? inner[1] : ""
    const statusLine = innerHead.split(/\r?\n/, 1)[0] ?? ""
    const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/i.exec(statusLine.trim())
    if (!statusMatch) return undefined
    const status = Number(statusMatch[1])
    results[partIndex] = {
      body: parseJsonBody(innerBody),
      ok: status >= 200 && status < 300,
      status,
    }
  }

  const resolved: GmailBatchPartResponse[] = []
  for (let index = 0; index < expectedCount; index++) {
    const part = results[index]
    if (!part) return undefined
    resolved.push(part)
  }
  return resolved
}

export function isGmailQuotaError(body: unknown): boolean {
  if (!isRecord(body) || !isRecord(body.error)) return false
  if (body.error.status === "RESOURCE_EXHAUSTED") return true
  const errors = body.error.errors
  return Array.isArray(errors) && errors.some((entry: unknown) =>
    isRecord(entry) && typeof entry.reason === "string" && /^(?:userRateLimitExceeded|rateLimitExceeded|dailyLimitExceeded|quotaExceeded)$/.test(entry.reason),
  )
}
