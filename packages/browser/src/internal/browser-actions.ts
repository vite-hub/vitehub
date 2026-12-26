import { isRecord } from "@vite-hub/internal/object"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { browserProviderError, toBrowserError } from "../errors.ts"
import { browserRunErrors } from "../run-errors.ts"
import { decodeBase64 } from "./base64.ts"
import { readPageAction } from "./page-actions.ts"
import { withBrowserTimeout } from "./timeout.ts"

import type { Result, ResultError } from "@vite-hub/runtime"
import type {
  BrowserAccessibilityNode,
  BrowserAction,
  BrowserActionData,
  BrowserActionErrorCode,
  BrowserActionInput,
  BrowserClient,
  BrowserHandle,
  BrowserScrapeResult,
  BrowserSnapshot,
} from "../types.ts"
import { unavailableBrowserCapabilities } from "./capabilities.ts"

import type { BrowserCapabilities } from "./capabilities.ts"
import type { CDPBrowserConnection } from "./connections.ts"

/** The Browser Run binding of a Cloudflare Worker. */
export interface BrowserRunBinding {
  quickAction(action: BrowserAction, input: Record<string, unknown>): Promise<Response>
}

/** Where an action runs: Browser Run runs it as a quick action, and another Chromium loads the page in a CDP session. */
export type BrowserActionTarget =
  | { binding: BrowserRunBinding, kind: "browser-run" }
  | { client: BrowserClient<CDPBrowserConnection>, kind: "page" }

/** What a Browser handle needs: the capabilities of the driver, and the place where an action runs. */
export interface BrowserActionSource {
  readonly capabilities: BrowserCapabilities | undefined
  connect(): Promise<BrowserActionTarget>
}

const DEFAULT_ACTION_TIMEOUT_MS = 30_000
const MAX_PROVIDER_TIMEOUT_MS = 300_000
const MAX_PROVIDER_LIFECYCLE_TIMEOUT_MS = 360_000
const PROVIDER_TIMEOUT_GRACE_MS = 30_000

function normalizeInput(input: BrowserActionInput): Record<string, unknown> {
  return typeof input === "string" ? { url: input } : input
}

function actionTimeoutMs(input: Record<string, unknown>): number {
  let requestedTimeoutMs = 0
  const ancestors = new WeakSet<object>()
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return
    if (ancestors.has(value)) return
    ancestors.add(value)
    try {
      for (const [key, nestedValue] of Object.entries(value)) {
        if ((key === "timeout" || key.endsWith("Timeout")) && typeof nestedValue === "number" && nestedValue > 0) {
          requestedTimeoutMs += Math.min(nestedValue, MAX_PROVIDER_TIMEOUT_MS)
        }
        else {
          visit(nestedValue)
        }
      }
    }
    finally {
      ancestors.delete(value)
    }
  }
  visit(input)
  if (requestedTimeoutMs <= DEFAULT_ACTION_TIMEOUT_MS) return DEFAULT_ACTION_TIMEOUT_MS
  return Math.min(requestedTimeoutMs, MAX_PROVIDER_LIFECYCLE_TIMEOUT_MS) + PROVIDER_TIMEOUT_GRACE_MS
}

async function readQuickActionBytes(
  response: Response,
  action: BrowserAction,
  input: Record<string, unknown>,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  let timeoutError: Error | undefined
  const read = async () => {
    const chunks: Uint8Array[] = []
    let length = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        if (timeoutError) throw timeoutError
        const bytes = new Uint8Array(length)
        let offset = 0
        for (const chunk of chunks) {
          bytes.set(chunk, offset)
          offset += chunk.length
        }
        return bytes
      }
      chunks.push(value)
      length += value.length
    }
  }
  try {
    return await withBrowserTimeout(
      read(),
      () => browserProviderError("cloudflare", `read ${action} quick action response`),
      {
        timeoutMs: actionTimeoutMs(input),
        onTimeout(error) {
          timeoutError = error
          void reader.cancel(error).catch(() => {})
        },
      },
    )
  }
  finally {
    try {
      if (!timeoutError) reader.releaseLock()
    }
    catch {
      // Releasing the reader must not replace the response error.
    }
  }
}

async function runQuickAction(
  binding: BrowserRunBinding,
  action: BrowserAction,
  input: Record<string, unknown>,
): Promise<Response> {
  let timedOut = false
  const response = binding.quickAction(action, input).then((result) => {
    if (timedOut) void result.body?.cancel().catch(() => {})
    return result
  })
  return await withBrowserTimeout(
    response,
    () => browserProviderError("cloudflare", `run ${action} quick action`),
    {
      timeoutMs: actionTimeoutMs(input),
      onTimeout() { timedOut = true },
    },
  )
}

type ActionError = ResultError<BrowserActionErrorCode>

type ActionBody =
  | { bytes: Uint8Array<ArrayBuffer>, json: false }
  | { bytes?: Uint8Array<ArrayBuffer>, json: true, value: unknown }

function actionError(action: BrowserAction, data: { cause?: unknown, status?: number } = {}): [ResultError<"BROWSER_CONTENT_FAILED">, undefined] {
  return [browserRunErrors.BROWSER_CONTENT_FAILED({ action, ...data }), undefined]
}

const base64DataUrl = /^data:image\/[\w.+-]+;base64,/
const utf8Decoder = new TextDecoder()

function decodeDataUrl(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const text = utf8Decoder.decode(bytes.subarray(0, 64))
  const prefix = base64DataUrl.exec(text)?.[0]
  if (!prefix) return bytes
  return decodeBase64(utf8Decoder.decode(bytes.subarray(prefix.length)))
}

function isJsonResponse(response: Response): boolean {
  return response.headers.get("content-type")?.toLowerCase().includes("json") === true
}

function parseQuickActionJson(text: string): { result?: unknown, success?: unknown } | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return value && typeof value === "object" && !Array.isArray(value) ? value : undefined
  }
  catch {
    return
  }
}

async function readBrowserRunAction(binding: BrowserRunBinding, action: BrowserAction, input: Record<string, unknown>): Promise<[ActionError, undefined] | [undefined, ActionBody]> {
  let response: Response
  try {
    response = await runQuickAction(binding, action, input)
  }
  catch (error) {
    return actionError(action, { cause: toBrowserError(error) })
  }
  const json = isJsonResponse(response)
  if (!response.ok && !json) {
    void response.body?.cancel().catch(() => {})
    return actionError(action, { status: response.status })
  }
  let bytes: Uint8Array<ArrayBuffer>
  try {
    bytes = await readQuickActionBytes(response, action, input)
  }
  catch (error) {
    return actionError(action, { cause: toBrowserError(error), status: response.ok ? undefined : response.status })
  }
  if (!json) return [undefined, { bytes, json: false }]
  const body = parseQuickActionJson(new TextDecoder().decode(bytes))
  if (response.ok && body?.success === true && "result" in body) return [undefined, { bytes, json: true, value: body.result }]
  if (response.ok && body?.success !== false) return [undefined, { bytes, json: false }]
  return actionError(action, { status: response.status, cause: body })
}

async function requestAction(source: BrowserActionSource, action: BrowserAction, input: BrowserActionInput): Promise<[ActionError, undefined] | [undefined, ActionBody]> {
  const normalized = normalizeInput(input)
  const capabilities = source.capabilities
  if (capabilities && !capabilities.actions.includes(action)) return [unsupportedOperation("BROWSER", capabilities, "actions"), undefined]
  let target: BrowserActionTarget
  try {
    target = await source.connect()
  }
  catch (error) {
    return actionError(action, { cause: toBrowserError(error) })
  }
  if (target.kind === "browser-run") return await readBrowserRunAction(target.binding, action, normalized)
  try {
    const data = await readPageAction(target.client, action, normalized)
    return [undefined, "bytes" in data ? { bytes: data.bytes, json: false } : { json: true, value: data.value }]
  }
  catch (error) {
    return actionError(action, { cause: toBrowserError(error) })
  }
}

async function bytesAction(source: BrowserActionSource, action: "pdf" | "screenshot", input: BrowserActionInput): Promise<Result<Uint8Array<ArrayBuffer>, BrowserActionErrorCode>> {
  const [error, body] = await requestAction(source, action, input)
  if (error) return [error, undefined]
  if (body.json) return actionError(action, { cause: body.value })
  if (action === "pdf") return [undefined, body.bytes]
  try {
    return [undefined, decodeDataUrl(body.bytes)]
  }
  catch (cause) {
    return actionError(action, { cause })
  }
}

async function textAction(source: BrowserActionSource, action: "content" | "markdown", input: BrowserActionInput): Promise<Result<string, BrowserActionErrorCode>> {
  const [error, body] = await requestAction(source, action, input)
  if (error) return [error, undefined]
  if (body.json && typeof body.value === "string") return [undefined, body.value]
  if (body.bytes) return [undefined, new TextDecoder().decode(body.bytes)]
  return actionError(action, { cause: body.json ? body.value : undefined })
}

type JsonAction = "accessibilityTree" | "json" | "links" | "scrape" | "snapshot"

const jsonShapes: { [TAction in JsonAction]: (value: unknown) => value is BrowserActionData[TAction] } = {
  accessibilityTree: (value): value is BrowserAccessibilityNode | null => value === null || (isRecord(value) && typeof value.role === "string"),
  json: (value): value is unknown => value !== undefined,
  links: (value): value is string[] => Array.isArray(value) && value.every(link => typeof link === "string"),
  scrape: (value): value is BrowserScrapeResult[] => Array.isArray(value) && value.every(item => isRecord(item) && typeof item.selector === "string" && Array.isArray(item.results)),
  snapshot: (value): value is BrowserSnapshot => isRecord(value) && typeof value.content === "string" && typeof value.screenshot === "string",
}

async function jsonAction<TAction extends JsonAction>(
  source: BrowserActionSource,
  action: TAction,
  input: BrowserActionInput,
): Promise<Result<BrowserActionData[TAction], BrowserActionErrorCode>> {
  const [error, body] = await requestAction(source, action, input)
  if (error) return [error, undefined]
  let value: unknown
  try {
    value = body.json ? body.value : JSON.parse(new TextDecoder().decode(body.bytes))
  }
  catch (cause) {
    return actionError(action, { cause })
  }
  if (action === "accessibilityTree" && isRecord(value) && "accessibilityTree" in value) value = value.accessibilityTree
  const shape: (value: unknown) => value is BrowserActionData[TAction] = jsonShapes[action]
  return shape(value) ? [undefined, value] : actionError(action, { cause: value })
}

/**
 * The Browser handle of one driver. Browser Run runs each action as a quick action. Another Chromium loads the page in
 * a CDP session and reads the same data from it. `json` needs a model, so only Browser Run runs it.
 */
export function createBrowserActions(source: BrowserActionSource): BrowserHandle {
  return Object.freeze({
    get capabilities() {
      return source.capabilities ?? unavailableBrowserCapabilities
    },
    accessibilityTree: (input: BrowserActionInput) => jsonAction(source, "accessibilityTree", input),
    content: (input: BrowserActionInput) => textAction(source, "content", input),
    json: (input: BrowserActionInput) => jsonAction(source, "json", input),
    links: (input: BrowserActionInput) => jsonAction(source, "links", input),
    markdown: (input: BrowserActionInput) => textAction(source, "markdown", input),
    pdf: (input: BrowserActionInput) => bytesAction(source, "pdf", input),
    scrape: (input: BrowserActionInput) => jsonAction(source, "scrape", input),
    screenshot: (input: BrowserActionInput) => bytesAction(source, "screenshot", input),
    snapshot: (input: BrowserActionInput) => jsonAction(source, "snapshot", input),
  })
}
