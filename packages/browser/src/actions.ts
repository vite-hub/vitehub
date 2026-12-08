import { browserRunErrors } from "./run-errors.ts"
import { runtimeBinding } from "./internal/runtime-binding.ts"
import { withBrowserTimeout } from "./internal/timeout.ts"
import availability from "#vitehub/browser/availability"
import runtimeConfig from "#vitehub/browser/runtime"

import { browserActionsUnavailableError, browserUnavailableError } from "./availability.ts"
import { activeBrowserDriver, isCloudflareBrowserHost } from "./internal/host-provider.ts"
export { isBrowserAvailable } from "./availability.ts"
import { cdp } from "./controllers/cdp.ts"
import { browserErrorDiagnostics } from "./error-diagnostics.ts"
import {
  browserProviderError,
  toBrowserError,
} from "./errors.ts"
import { attachCDPPage } from "./internal/cdp-page.ts"
import { cdpBrowserCapabilities, cloudflareBrowserCapabilities, localBrowserCapabilities } from "./internal/capabilities.ts"
import { resolveHostClient, usesBrowserRun } from "./internal/host-client.ts"

import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import type { Result, ResultError } from "@vite-hub/runtime"
import type { BrowserCapabilities } from "./internal/capabilities.ts"
import type {
  BrowserAction,
  BrowserActionErrorCode,
  BrowserActionInput,
  BrowserContentOptions,
  BrowserHandle,
} from "./types.ts"

interface BrowserRunBinding {
  quickAction(action: BrowserAction, input: Record<string, unknown>): Promise<Response>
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

async function resolveBinding(): Promise<BrowserRunBinding> {
  const bindingOption = runtimeConfig.binding
  if (!availability.available || runtimeConfig.driver !== "cloudflare" || !bindingOption) throw browserUnavailableError()
  const binding = await runtimeBinding(bindingOption)
  if (!binding || typeof (binding as BrowserRunBinding).quickAction !== "function") {
    if (!isCloudflareBrowserHost()) throw browserActionsUnavailableError()
    throw browserErrorDiagnostics.BROWSER_BINDING_MISSING({ binding: bindingOption })
  }
  return binding as BrowserRunBinding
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
      reader.releaseLock()
    }
    catch {}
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

async function readPageContent(input: Record<string, unknown>): Promise<string> {
  const url = input.url
  const timeout = input.timeout
  if (typeof url !== "string" || !url || Object.keys(input).some(key => key !== "url" && key !== "timeout")
    || (timeout !== undefined && (typeof timeout !== "number" || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > MAX_PROVIDER_TIMEOUT_MS))) {
    throw browserErrorDiagnostics.BROWSER_QUICK_ACTION_REQUIRES_BROWSER_RUN({ message: "[vitehub:browser] The content action off Cloudflare needs a URL and accepts only an optional navigation timeout from 1 to 300000 milliseconds." })
  }
  const timeoutMs = typeof timeout === "number" ? timeout : DEFAULT_ACTION_TIMEOUT_MS
  const session = await (await resolveHostClient()).open()
  try {
    const control = await withBrowserTimeout(session.attach(cdp()), () => browserProviderError("cdp", "attach the browser controller"))
    try {
      const { page } = await attachCDPPage(control.client)
      await page.goto(url, { timeout: `${timeoutMs}ms` })
      return await page.content()
    }
    finally {
      await control.release()
    }
  }
  finally {
    await session.close()
  }
}

async function runPageAction(input: Record<string, unknown>): Promise<Response> {
  return new Response(await readPageContent(input), { headers: { "content-type": "text/html; charset=utf-8" } })
}

const driverCapabilities: Readonly<Record<string, BrowserCapabilities>> = {
  cdp: cdpBrowserCapabilities,
  cloudflare: cloudflareBrowserCapabilities,
  local: localBrowserCapabilities,
}

function configuredCapabilities(): BrowserCapabilities | undefined {
  const driver = activeBrowserDriver()
  return availability.available && driver && Object.hasOwn(driverCapabilities, driver) ? driverCapabilities[driver] : undefined
}

type ActionError = ResultError<BrowserActionErrorCode>

type ActionBody =
  | { bytes: Uint8Array<ArrayBuffer>, json: false }
  | { bytes: Uint8Array<ArrayBuffer>, json: true, value: unknown }

function actionError(action: BrowserAction, data: { cause?: unknown, status?: number } = {}): [ResultError<"BROWSER_CONTENT_FAILED">, undefined] {
  return [browserRunErrors.BROWSER_CONTENT_FAILED({ action, ...data }), undefined]
}

const base64DataUrl = /^data:image\/[\w.+-]+;base64,/

function decodeDataUrl(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const text = new TextDecoder().decode(bytes.subarray(0, 64))
  const prefix = base64DataUrl.exec(text)?.[0]
  if (!prefix) return bytes
  const binary = atob(new TextDecoder().decode(bytes.subarray(prefix.length)))
  return Uint8Array.from(binary, char => char.charCodeAt(0))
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

async function requestAction(action: BrowserAction, input: BrowserActionInput): Promise<[ActionError, undefined] | [undefined, ActionBody]> {
  const normalized = normalizeInput(input)
  const capabilities = configuredCapabilities()
  if (capabilities && !capabilities.actions.includes(action)) return [unsupportedOperation("BROWSER", capabilities, "actions"), undefined]
  let response: Response
  try {
    if (!availability.available) throw browserUnavailableError()
    if (!runtimeConfig.driver) throw browserActionsUnavailableError()
    response = usesBrowserRun()
      ? await runQuickAction(await resolveBinding(), action, normalized)
      : await runPageAction(normalized)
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
    bytes = await readQuickActionBytes(response, action, normalized)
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

async function bytesAction(action: "pdf" | "screenshot", input: BrowserActionInput): Promise<Result<Uint8Array<ArrayBuffer>, BrowserActionErrorCode>> {
  const [error, body] = await requestAction(action, input)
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

async function textAction(action: "content" | "markdown", input: BrowserActionInput): Promise<Result<string, BrowserActionErrorCode>> {
  const [error, body] = await requestAction(action, input)
  if (error) return [error, undefined]
  if (body.json && typeof body.value === "string") return [undefined, body.value]
  return [undefined, new TextDecoder().decode(body.bytes)]
}

async function jsonAction(action: "accessibilityTree" | "json" | "links" | "scrape" | "snapshot", input: BrowserActionInput): Promise<Result<unknown, BrowserActionErrorCode>> {
  const [error, body] = await requestAction(action, input)
  if (error) return [error, undefined]
  if (body.json) return [undefined, body.value]
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(body.bytes))
    return [undefined, value]
  }
  catch (cause) {
    return actionError(action, { cause })
  }
}

async function linksAction(input: BrowserActionInput): Promise<Result<string[], BrowserActionErrorCode>> {
  const [error, value] = await jsonAction("links", input)
  if (error) return [error, undefined]
  if (!Array.isArray(value) || !value.every(link => typeof link === "string")) return actionError("links", { cause: value })
  return [undefined, value]
}

const browserHandle: BrowserHandle = Object.freeze({
  get capabilities() {
    return configuredCapabilities()
  },
  accessibilityTree: (input: BrowserActionInput) => jsonAction("accessibilityTree", input),
  content: (input: BrowserActionInput) => textAction("content", input),
  json: (input: BrowserActionInput) => jsonAction("json", input),
  links: linksAction,
  markdown: (input: BrowserActionInput) => textAction("markdown", input),
  pdf: (input: BrowserActionInput) => bytesAction("pdf", input),
  scrape: (input: BrowserActionInput) => jsonAction("scrape", input),
  screenshot: (input: BrowserActionInput) => bytesAction("screenshot", input),
  snapshot: (input: BrowserActionInput) => jsonAction("snapshot", input),
})

/**
 * The Browser of this build. Each action loads one page and returns `[error, data]`: bytes for `screenshot` and `pdf`,
 * text for `content` and `markdown`, and the JSON result for the others. A failure returns `BROWSER_CONTENT_FAILED`
 * with the provider error in `error.cause`. An action that `capabilities.actions` lacks returns `BROWSER_OPERATION_UNSUPPORTED`.
 */
export function useBrowser(): BrowserHandle {
  return browserHandle
}

/**
 * Read a page as HTML through Browser Run or a CDP session. On Browser Run, `{ format: "markdown" }` reads Markdown instead.
 * A failed request returns `BROWSER_CONTENT_FAILED`: inspect `error.cause` on the server for the provider diagnostics or underlying error.
 */
export async function runBrowserContent(
  input: BrowserActionInput,
  options: BrowserContentOptions = {},
): Promise<Result<string, BrowserActionErrorCode>> {
  return await textAction(options.format === "markdown" ? "markdown" : "content", input)
}
