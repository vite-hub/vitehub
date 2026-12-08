import { getViteHubErrorShape, ViteHubError } from "@vite-hub/runtime"
import { Diagnostic } from "nostics"
import { browserErrorDiagnostics } from "./error-diagnostics.ts"
import { browserRunErrors } from "./run-errors.ts"

import type { Result, ResultError } from "@vite-hub/runtime"
import type { BrowserSessionRefReason } from "./run-errors.ts"
import type { BrowserSessionErrorCode } from "./types.ts"

export function browserSessionStateError(action: string, state: string) {
  return browserRunErrors.BROWSER_SESSION_STATE({ action, state })
}

export function browserSessionRefError(reason: BrowserSessionRefReason) {
  return browserRunErrors.BROWSER_SESSION_REF_INVALID({ reason })
}

export function browserProviderError(provider: string, operation: string, options: { cause?: unknown, status?: number } = {}): ViteHubError {
  return new ViteHubError("BROWSER_PROVIDER_ERROR", `[vitehub:browser] ${provider} could not ${operation}.`, {
    cause: options.cause,
    details: { operation, provider, ...(options.status === undefined ? {} : { status: options.status }) },
  })
}

function isBrowserError(value: unknown): value is ViteHubError<`BROWSER_${string}`> {
  return getViteHubErrorShape(value)?.code.startsWith("BROWSER_") === true
}

function readQuietly<T>(read: () => T): T | undefined {
  try {
    return read()
  }
  catch {
    return undefined
  }
}

function errorMessage(error: unknown): string | undefined {
  if (error instanceof Error) return readQuietly(() => String(error.message))
  if (readQuietly(() => Object.prototype.toString.call(error)) !== "[object Error]") return undefined
  // SAFETY: The Error tag permits probing an optional message as unknown; readQuietly guards hostile access.
  const value = readQuietly(() => (error as { message?: unknown }).message)
  return value == null ? undefined : readQuietly(() => String(value))
}

const setupErrors = [
  browserErrorDiagnostics.BROWSER_ATTACH_TIMEOUT,
  browserErrorDiagnostics.BROWSER_BINDING_MISSING,
  browserErrorDiagnostics.BROWSER_CDP_TOKEN_INVALID,
  browserErrorDiagnostics.BROWSER_CDP_URL_INVALID,
  browserErrorDiagnostics.BROWSER_CDP_URL_REQUIRED,
  browserErrorDiagnostics.BROWSER_CHROMIUM_NOT_FOUND,
  browserErrorDiagnostics.BROWSER_CHROMIUM_SANDBOX_UNAVAILABLE,
  browserErrorDiagnostics.BROWSER_QUICK_ACTION_REQUIRES_BROWSER_RUN,
]

export function toBrowserError(error: unknown): ViteHubError<`BROWSER_${string}`> {
  const providerCause = error instanceof Error && getViteHubErrorShape(error)?.code === "BROWSER_PROVIDER_ERROR" ? error.cause : undefined
  const diagnostic = browserErrorDiagnostics.BROWSER_CHROMIUM_SANDBOX_UNAVAILABLE.is(providerCause) ? providerCause : error
  for (const setupError of setupErrors) {
    if (!setupError.is(diagnostic)) continue
    const message = diagnostic.code === "BROWSER_CHROMIUM_NOT_FOUND" ? "The local Browser driver could not find Chromium." : diagnostic.message
    return new ViteHubError(diagnostic.code, message, { cause: error, details: { fix: diagnostic.fix } })
  }
  if (isBrowserError(error)) return error
  const message = errorMessage(error) ?? readQuietly(() => String(error)) ?? ""
  return new ViteHubError(
    "BROWSER_RUNTIME_ERROR",
    message || "[vitehub:browser] Browser Definition execution failed.",
    { cause: error },
  )
}

function isOperationUnsupported(error: unknown): error is ResultError<"BROWSER_OPERATION_UNSUPPORTED"> {
  return error instanceof Diagnostic && error.code === "BROWSER_OPERATION_UNSUPPORTED"
}

function browserSessionResultError(operation: string, error: unknown): ResultError<BrowserSessionErrorCode> {
  if (browserRunErrors.BROWSER_SESSION_FAILED.is(error) || browserRunErrors.BROWSER_SESSION_STATE.is(error) || browserRunErrors.BROWSER_SESSION_REF_INVALID.is(error)) return error
  if (isOperationUnsupported(error)) return error
  const reason = (errorMessage(error) ?? "").replace(/^\[vitehub:browser\] /, "")
  return browserRunErrors.BROWSER_SESSION_FAILED({ operation, reason, cause: error })
}

export async function settleBrowserSession<TData>(operation: string, run: () => Promise<TData>): Promise<Result<TData, BrowserSessionErrorCode>> {
  try {
    return [undefined, await run()]
  }
  catch (error) {
    return [browserSessionResultError(operation, error), undefined]
  }
}

export function sessionErrorCause(error: ResultError<BrowserSessionErrorCode>): unknown {
  return error.code === "BROWSER_SESSION_FAILED" && error.cause !== undefined ? error.cause : error
}
