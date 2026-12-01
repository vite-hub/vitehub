import { browserRunErrors } from "./run-errors.ts"
import { runtimeBinding } from "./internal/runtime-binding.ts"
import { withBrowserTimeout } from "./internal/timeout.ts"
import availability from "#vitehub/browser/availability"
import runtimeConfig from "#vitehub/browser/runtime"

import { browserActionsUnavailableError, browserUnavailableError } from "./availability.ts"
import { isCloudflareBrowserHost } from "./internal/host-provider.ts"
export { isBrowserAvailable } from "./availability.ts"
import { cdp } from "./controllers/cdp.ts"
import { browserErrorDiagnostics } from "./error-diagnostics.ts"
import {
  browserProviderError,
  toBrowserError,
} from "./errors.ts"
import { attachCDPPage } from "./internal/cdp-page.ts"
import { resolveHostClient, usesBrowserRun } from "./internal/host-client.ts"

import type { Result } from "@vite-hub/runtime"
import type {
  BrowserAction,
  BrowserActionInput,
  BrowserContentOptions,
  BrowserRunResult,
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

async function readQuickActionText(
  response: Response,
  action: BrowserAction,
  input: Record<string, unknown>,
): Promise<string> {
  if (!response.body) return ""
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let timeoutError: Error | undefined
  const read = async () => {
    let text = ""
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        if (timeoutError) throw timeoutError
        return text + decoder.decode()
      }
      text += decoder.decode(value, { stream: true })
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
      await page.goto(url, { timeoutMs })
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

async function runPageAction(action: BrowserAction, input: Record<string, unknown>): Promise<Response> {
  if (action !== "content") {
    throw browserErrorDiagnostics.BROWSER_QUICK_ACTION_REQUIRES_BROWSER_RUN({ message: `[vitehub:browser] The ${action} quick action needs Cloudflare Browser Run, and this host runs Chromium over the Chrome DevTools Protocol.` })
  }
  return new Response(await readPageContent(input), { headers: { "content-type": "text/html; charset=utf-8" } })
}

export async function runBrowserAction(
  action: BrowserAction,
  input: BrowserActionInput,
): Promise<BrowserRunResult> {
  try {
    if (!availability.available) throw browserUnavailableError()
    if (!runtimeConfig.driver) throw browserActionsUnavailableError()
    const normalized = normalizeInput(input)
    if (!usesBrowserRun()) return await runPageAction(action, normalized)
    const binding = await resolveBinding()
    return await runQuickAction(binding, action, normalized)
  }
  catch (error) {
    const normalized = toBrowserError(error)
    return Response.json({ error: { code: normalized.code, message: normalized.message, details: normalized.details } }, { status: 500 })
  }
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

/**
 * Read a page as HTML through Browser Run or a CDP session. On Browser Run, `{ format: "markdown" }` reads Markdown instead.
 * A failed request returns `BROWSER_CONTENT_FAILED`: inspect `error.cause` on the server for the provider diagnostics or underlying error.
 */
export async function runBrowserContent(
  input: BrowserActionInput,
  options: BrowserContentOptions = {},
): Promise<Result<string, "BROWSER_CONTENT_FAILED">> {
  const normalized = normalizeInput(input)
  const action = options.format === "markdown" ? "markdown" : "content"
  let response: Response
  try {
    if (!availability.available) throw browserUnavailableError()
    if (!runtimeConfig.driver) throw browserActionsUnavailableError()
    response = usesBrowserRun()
      ? await runQuickAction(await resolveBinding(), action, normalized)
      : await runPageAction(action, normalized)
  }
  catch (error) {
    return [browserRunErrors.BROWSER_CONTENT_FAILED({ cause: toBrowserError(error) }), undefined]
  }
  if (!response.ok && !isJsonResponse(response)) {
    void response.body?.cancel().catch(() => {})
    return [browserRunErrors.BROWSER_CONTENT_FAILED({ status: response.status }), undefined]
  }
  let text: string
  try {
    text = await readQuickActionText(response, action, normalized)
  }
  catch (error) {
    return [browserRunErrors.BROWSER_CONTENT_FAILED({ cause: toBrowserError(error), status: response.ok ? undefined : response.status }), undefined]
  }
  if (!isJsonResponse(response)) return [undefined, text]
  const body = parseQuickActionJson(text)
  if (response.ok && body?.success === true && typeof body.result === "string") return [undefined, body.result]
  if (response.ok && body?.success !== false) return [undefined, text]
  return [browserRunErrors.BROWSER_CONTENT_FAILED({ status: response.status, cause: body }), undefined]
}
