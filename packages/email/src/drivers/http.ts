/**
 * The HTTP request path that fetch-based Email drivers share. It owns the request and response deadlines, the
 * response size limit, cancellation, and the idempotency key check. A driver builds the request and maps the status
 * of the response to its own error. A failure is retryable only when the caller says a repeat cannot send twice.
 */
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"

import { emailProviderError, isEmailProviderError } from "../provider.ts"

import type { EmailProviderError, EmailProviderErrorCode } from "../types.ts"

const MAX_RESPONSE_BYTES = 64 * 1024
const RESPONSE_READ_TIMEOUT_MS = 30_000
export const REQUEST_TIMEOUT_MS = 30_000

/** The driver name of the errors, such as `resend`, and the provider name of their messages, such as `Resend`. */
export interface HttpProvider {
  driver: string
  label: string
}

export interface HttpRequest {
  fetch: typeof fetch
  url: string
  init: RequestInit
  signal: AbortSignal | undefined
  /** `true` when a repeat of the request cannot send the message twice. */
  retryable: boolean
  /** The time to wait for the response to start, in milliseconds. The default is `REQUEST_TIMEOUT_MS`. */
  timeout?: number
  /** The error of a response whose status is not ok and whose body could not be read. */
  unreadable: (response: Response, cause: unknown) => EmailProviderError
}

export type HttpResult =
  | [error: EmailProviderError, reply: undefined]
  | [error: undefined, reply: { response: Response, text: string }]

function cancelled(signal: AbortSignal | undefined, cause: unknown): boolean {
  return signal?.aborted === true || (isRecord(cause) && cause.name === "AbortError")
}

export function isString(value: unknown): value is string {
  return typeof value === "string"
}

export function httpStatusErrorCode(status: number): EmailProviderErrorCode {
  if (status === 400 || status === 422) return "INVALID_OPTIONS"
  if (status === 401 || status === 403) return "AUTH"
  if (status === 408) return "TIMEOUT"
  if (status === 429) return "RATE_LIMIT"
  return status >= 500 ? "NETWORK" : "PROVIDER"
}

export function ownOption<T extends object, K extends keyof T>(options: T, key: K): T[K] | undefined {
  return options !== null && typeof options === "object" && Object.hasOwn(options, key) ? options[key] : undefined
}

export function validateHttpFetch(driver: string, value: unknown): typeof fetch {
  const request = value ?? globalThis.fetch
  if (typeof request !== "function") throw emailProviderError(driver, "NOT_CONFIGURED", "fetch is unavailable.")
  // SAFETY: Checked that request is a function, matching the configured or global fetch signature.
  return request as typeof fetch
}

export function readHttpEndpoint(driver: string, value: unknown, defaultUrl: string, message: string): string {
  const candidate = value === undefined ? defaultUrl : value
  if (!isString(candidate)) {
    throw emailProviderError(driver, "NOT_CONFIGURED", message, { cause: new TypeError("Endpoint must be a string.") })
  }
  let url: URL
  try {
    url = new URL(candidate)
  }
  catch (cause) {
    throw emailProviderError(driver, "NOT_CONFIGURED", message, { cause })
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) {
    throw emailProviderError(driver, "NOT_CONFIGURED", message)
  }
  return url.href.replace(/\/+$/, "")
}

export function parseRecord(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = text ? JSON.parse(text) : {}
    return isRecord(parsed) ? parsed : {}
  }
  catch {
    return {}
  }
}

export function validateIdempotencyKey(driver: string, value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined
  try {
    const normalized = new Headers({ "Idempotency-Key": value }).get("Idempotency-Key")!
    if (normalized.length < 1 || normalized.length > max) {
      throw emailProviderError(driver, "INVALID_OPTIONS", `idempotencyKey must contain between 1 and ${max} characters.`)
    }
    return normalized
  }
  catch (cause) {
    if (isEmailProviderError(cause)) throw cause
    throw emailProviderError(driver, "INVALID_OPTIONS", "idempotencyKey is not a valid HTTP header value.", { cause })
  }
}

async function readResponseText(
  provider: HttpProvider,
  response: Response,
  signal: AbortSignal,
  retryable: boolean,
): Promise<string> {
  if (!response.body) return ""
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ""
  let rejectDeadline: (cause: unknown) => void = () => {}
  const deadline = new Promise<never>((_resolve, reject) => {
    rejectDeadline = reject
  })
  const cancelRead = (cause: unknown) => {
    rejectDeadline(cause)
    void reader.cancel().catch(() => {})
  }
  const abortRead = () => cancelRead(signal.reason ?? new DOMException("aborted", "AbortError"))
  signal.addEventListener("abort", abortRead, { once: true })
  if (signal.aborted) {
    signal.removeEventListener("abort", abortRead)
    void reader.cancel().catch(() => {})
    reader.releaseLock()
    throw signal.reason ?? new DOMException("aborted", "AbortError")
  }
  const timeout = setTimeout(() => {
    cancelRead(emailProviderError(provider.driver, "TIMEOUT", `${provider.label} response timed out.`, { retryable }))
  }, RESPONSE_READ_TIMEOUT_MS)
  const read = async () => {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      if (bytes > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => {})
        throw emailProviderError(provider.driver, "PROVIDER", `${provider.label} response exceeded ${MAX_RESPONSE_BYTES} bytes.`)
      }
      text += decoder.decode(value, { stream: true })
    }
  }
  try {
    return await Promise.race([read(), deadline])
  }
  catch (cause) {
    void reader.cancel().catch(() => {})
    throw cause
  }
  finally {
    clearTimeout(timeout)
    signal.removeEventListener("abort", abortRead)
    reader.releaseLock()
  }
}

/** Sends one request and reads the text of its response, whatever the status is. */
export async function requestText(provider: HttpProvider, request: HttpRequest): Promise<HttpResult> {
  const { driver, label } = provider
  const { retryable, signal } = request
  if (signal?.aborted) {
    return [emailProviderError(driver, "CANCELLED", `${label} request was cancelled.`, { cause: signal.reason, retryable: false }), undefined]
  }
  const controller = new AbortController()
  const abort = () => controller.abort(signal?.reason)
  signal?.addEventListener("abort", abort, { once: true })
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, request.timeout ?? REQUEST_TIMEOUT_MS)
  let response: Response
  try {
    response = await request.fetch(request.url, { ...request.init, signal: controller.signal })
  }
  catch (cause) {
    clearTimeout(timeout)
    signal?.removeEventListener("abort", abort)
    if (timedOut) return [emailProviderError(driver, "TIMEOUT", `${label} request timed out.`, { cause, retryable }), undefined]
    if (cancelled(signal, cause)) return [emailProviderError(driver, "CANCELLED", `${label} request was cancelled.`, { cause, retryable: false }), undefined]
    if (isEmailProviderError(cause)) return [cause, undefined]
    return [emailProviderError(driver, "NETWORK", `${label} request failed.`, { cause, retryable }), undefined]
  }
  clearTimeout(timeout)
  try {
    return [undefined, { response, text: await readResponseText(provider, response, controller.signal, retryable) }]
  }
  catch (cause) {
    if (cancelled(signal, cause)) return [emailProviderError(driver, "CANCELLED", `${label} response was cancelled.`, { cause, retryable: false }), undefined]
    if (!response.ok) return [request.unreadable(response, cause), undefined]
    if (isEmailProviderError(cause)) return [cause, undefined]
    return [emailProviderError(driver, "NETWORK", `${label} response failed.`, { cause, retryable }), undefined]
  }
  finally {
    signal?.removeEventListener("abort", abort)
  }
}
