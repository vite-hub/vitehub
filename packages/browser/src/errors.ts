import { getViteHubErrorShape, ViteHubError } from "@vite-hub/runtime"
import { browserErrorDiagnostics } from "./error-diagnostics.ts"

export function browserSessionStateError(action: string, state: string): ViteHubError {
  return new ViteHubError("BROWSER_SESSION_STATE", `[vitehub:browser] Cannot ${action} a Browser Session while it is ${state}.`, {
    details: { action, state },
  })
}

export function browserSessionRefError(reason: "audience" | "expired" | "unknown"): ViteHubError {
  return new ViteHubError("BROWSER_SESSION_REF_INVALID", "[vitehub:browser] The Browser Session reference is invalid or no longer claimable.", {
    details: { reason },
  })
}

export function browserLiveHandoffUnsupportedError(provider: string, controller?: string): ViteHubError {
  return new ViteHubError(
    "BROWSER_LIVE_HANDOFF_UNSUPPORTED",
    `[vitehub:browser] Live handoff is not supported by ${controller ? `${provider} with ${controller}` : provider}.`,
    { details: { provider, ...(controller ? { controller } : {}) } },
  )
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
