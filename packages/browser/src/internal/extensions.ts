import { isRecord } from "@vite-hub/internal/object"

import { browserErrorDiagnostics } from "../error-diagnostics.ts"

import type { BrowserExtensions } from "../types.ts"

/** Throws `BROWSER_EXTENSIONS_INVALID` unless `value` is `{ paths: string[], required?: boolean }`. */
export function assertBrowserExtensions(value: unknown): asserts value is BrowserExtensions {
  const invalid = (reason: string) => browserErrorDiagnostics.BROWSER_EXTENSIONS_INVALID({ reason })
  if (!isRecord(value)) throw invalid("`extensions` must be an object with `paths`.")
  const unknownKey = Object.keys(value).find(key => key !== "paths" && key !== "required")
  if (unknownKey) throw invalid(`\`extensions\` does not support the "${unknownKey}" option.`)
  if (!Array.isArray(value.paths) || !value.paths.every(path => typeof path === "string" && path.trim())) {
    throw invalid("`extensions.paths` must be an array of folder paths.")
  }
  if (value.required !== undefined && typeof value.required !== "boolean") throw invalid("`extensions.required` must be a boolean.")
}
