import { ViteHubError } from "@vite-hub/runtime"

import type { ViteHubErrorOptions } from "@vite-hub/runtime"
import { envErrorDiagnostics } from "../error-diagnostics.ts"

const envErrorMessages = {
  ENV_DECLARATION_INVALID: "[vitehub] Env declaration is invalid.",
  ENV_ASYNC_REQUIRED: "[vitehub] Server Env requires asynchronous loading.",
  ENV_REQUIRED_MISSING: "[vitehub] Required Env value is missing.",
  ENV_RUNTIME_VALUE_INVALID: "[vitehub] Runtime Env value is invalid.",
  ENV_SOURCE_FAILED: "[vitehub] Env source resolution failed.",
} as const

const envSourceIdentifiers = [
  "custom",
  "env",
  "git:branch",
  "git:commit",
  "git:tag",
  "package.json",
  "provider",
] as const

export type EnvErrorCode = keyof typeof envErrorMessages
export type EnvSourceIdentifier = typeof envSourceIdentifiers[number]

interface EnvErrorDetailsByCode {
  ENV_ASYNC_REQUIRED: { path?: string }
  ENV_DECLARATION_INVALID: { path?: string }
  ENV_REQUIRED_MISSING: { names?: string[], path?: string, source?: EnvSourceIdentifier }
  ENV_RUNTIME_VALUE_INVALID: { path?: string, source?: EnvSourceIdentifier }
  ENV_SOURCE_FAILED: { source?: EnvSourceIdentifier }
}

export type EnvErrorDetails<TCode extends EnvErrorCode = EnvErrorCode> = EnvErrorDetailsByCode[TCode]

interface EnvErrorOptions<TCode extends EnvErrorCode = EnvErrorCode>
  extends Pick<ViteHubErrorOptions<EnvErrorDetails<TCode>>, "cause" | "details"> {
  code: TCode
}

const envSourceIdentifierSet = new Set<EnvSourceIdentifier>(envSourceIdentifiers)

function createEnvError<TCode extends EnvErrorCode>(options: EnvErrorOptions<TCode>, message: string = envErrorMessages[options.code]): ViteHubError<TCode, EnvErrorDetails<TCode>> {
  const { code, cause, details } = options
  return new ViteHubError(code, message, {
    ...(cause === undefined ? {} : { cause }),
    ...(details === undefined || Object.keys(details).length === 0 ? {} : { details }),
  })
}

export function invalidEnvDeclaration(path: string, diagnostic: string, cause?: unknown): ViteHubError<"ENV_DECLARATION_INVALID", EnvErrorDetails<"ENV_DECLARATION_INVALID">> {
  return createEnvError({
    cause: envErrorDiagnostics.ENV_R0008({ message: diagnostic, ...(cause === undefined ? {} : { cause }) }),
    code: "ENV_DECLARATION_INVALID",
    details: optionalPath(path),
  })
}

/** A declaration that claims a canonical variable name. `builtIn` marks Server Env that a ViteHub feature declares. */
export interface EnvVariableClaim {
  builtIn: boolean
  path: string
}

/**
 * Two declarations read the same canonical variable. The message names both declarations and the variable, because
 * paths and variable names are not secret. When one declaration comes from a ViteHub feature, such as a gateway
 * preset, the message tells the developer to remove the app key and read the built-in path.
 */
export function envVariableClash(root: string, name: string, first: EnvVariableClaim, second: EnvVariableClaim): ViteHubError<"ENV_DECLARATION_INVALID", EnvErrorDetails<"ENV_DECLARATION_INVALID">> {
  const builtIn = first.builtIn === second.builtIn ? undefined : first.builtIn ? first : second
  const app = builtIn === second ? first : second
  const diagnostic = builtIn
    ? builtInClash(relativeKey(root, app.path), name, relativeKey(root, builtIn.path))
    : `${second.path} and ${first.path} both read ${name}. Rename one, or set hubEnv({ prefix: false }).`
  const visible = isEnvVariableName(name) && safePath(first.path) !== undefined && safePath(second.path) !== undefined
  return createEnvError({
    cause: envErrorDiagnostics.ENV_R0008({ message: diagnostic }),
    code: "ENV_DECLARATION_INVALID",
    details: optionalPath(app.path),
  }, visible ? `[vitehub] ${diagnostic}` : envErrorMessages.ENV_DECLARATION_INVALID)
}

function builtInClash(appKey: string, name: string, builtInKey: string): string {
  return `Server Env key ${appKey} reads ${name}, and ViteHub already declares that variable as env.server.${builtInKey}. If the built-in declaration reads the value you need, remove ${appKey} and read useServerEnv(event).${builtInKey}. If ${appKey} has its own source or options for that value, move it to env.server.${builtInKey}. If it is a different value, rename ${appKey}.`
}

function relativeKey(root: string, path: string): string {
  return path.startsWith(`${root}.`) ? path.slice(root.length + 1) : path
}

export function asyncServerEnvRequired(path: string): ViteHubError<"ENV_ASYNC_REQUIRED", EnvErrorDetails<"ENV_ASYNC_REQUIRED">> {
  return createEnvError({
    cause: envErrorDiagnostics.ENV_R0009({ message: `Server Env at ${path} uses env.provider(). Use loadServerEnv() or runWithServerEnv().` }),
    code: "ENV_ASYNC_REQUIRED",
    details: optionalPath(path),
  })
}

/**
 * The message and details name the declaration path and the variables that can supply it, so the operator
 * knows what to set. Names are not secret; the value never appears because there is none.
 */
export function missingRequiredEnv(source: string, diagnostic: string, path?: string, names: readonly string[] = []): ViteHubError<"ENV_REQUIRED_MISSING", EnvErrorDetails<"ENV_REQUIRED_MISSING">> {
  const pathDetails = optionalPath(path)
  const variables = names.filter(isEnvVariableName).slice(0, 8)
  const subject = pathDetails.path ? `Required Env value ${pathDetails.path} is missing.` : "Required Env value is missing."
  const supply = variables.length ? ` Set ${variables.join(" or ")}.` : ""
  return createEnvError({
    cause: envErrorDiagnostics.ENV_R0010({ message: diagnostic }),
    code: "ENV_REQUIRED_MISSING",
    details: {
      ...(variables.length ? { names: variables } : {}),
      ...pathDetails,
      source: publicSourceIdentifier(source),
    },
  }, `[vitehub] ${subject}${supply}`)
}

function isEnvVariableName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)
}

export function invalidRuntimeEnvValue(source: string, diagnostic: string, path?: string): ViteHubError<"ENV_RUNTIME_VALUE_INVALID", EnvErrorDetails<"ENV_RUNTIME_VALUE_INVALID">> {
  return createEnvError({
    cause: envErrorDiagnostics.ENV_R0011({ message: diagnostic }),
    code: "ENV_RUNTIME_VALUE_INVALID",
    details: { ...optionalPath(path), source: publicSourceIdentifier(source) },
  })
}

export function envSourceFailed(source: string, cause: unknown): ViteHubError<"ENV_SOURCE_FAILED", EnvErrorDetails<"ENV_SOURCE_FAILED">> {
  return createEnvError({
    cause,
    code: "ENV_SOURCE_FAILED",
    details: { source: publicSourceIdentifier(source) },
  })
}

export function isAbortError(value: unknown): boolean {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return false
  try {
    return (value as { name?: unknown }).name === "AbortError"
  }
  catch {
    return false
  }
}

function publicSourceIdentifier(source: string): EnvSourceIdentifier {
  if (envSourceIdentifierSet.has(source as EnvSourceIdentifier)) return source as EnvSourceIdentifier
  if (source.startsWith("env:")) return "env"
  if (source.startsWith("package.json:")) return "package.json"
  return "custom"
}

function optionalPath(path: unknown): { path?: string } {
  const normalized = safePath(path)
  return normalized ? { path: normalized } : {}
}

function safePath(path: unknown): string | undefined {
  if (typeof path !== "string" || path.length > 256) return undefined
  return /^(?:env|runtime)(?:\.[A-Za-z_$][A-Za-z0-9_$-]{0,63}){0,8}$/.test(path) ? path : undefined
}
