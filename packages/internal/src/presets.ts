import { internalErrorDiagnostics } from "./error-diagnostics.ts"
import { isPlainRecord } from "./object.ts"

/** A preset selected through `extends`, with the options from the tuple form. */
export interface PresetSelection {
  preset: unknown
  /** Options from `[preset, options]`. Undefined for the bare form. */
  options?: Record<string, unknown>
}

/**
 * Split `extends` into its preset and tuple options. `owner` names the product in the error, such as `Agent` or
 * `Content`.
 */
export function readPresetSelection(extension: unknown, owner: string): PresetSelection {
  if (!Array.isArray(extension)) return { preset: extension }
  if (extension.length !== 2 || !isPlainRecord(extension[1])) {
    throw internalErrorDiagnostics.INTERNAL_PRESET_TUPLE_INVALID({ owner })
  }
  return { preset: extension[0], options: extension[1] }
}

/**
 * Reject supplied option keys that the preset does not declare in its defaults. `label` completes the message
 * `Unknown <label> option "<key>".`, such as `Agent preset`.
 */
export function assertKnownPresetOptions(defaults: unknown, supplied: Record<string, unknown>, label: string): void {
  if (defaults === null || typeof defaults !== "object") return
  for (const key of Object.keys(supplied)) {
    if (!Object.hasOwn(defaults, key)) throw internalErrorDiagnostics.INTERNAL_PRESET_OPTION_UNKNOWN({ key, label })
  }
}
