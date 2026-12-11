/**
 * Contract: the diagnostic error catalog of `@vite-hub/compress`. Every configuration error thrown
 * by option normalization, policy planning, or the Vite plugin comes from `compressErrors`.
 * This module defines error shapes only and performs no validation itself.
 */

import { defineErrors } from "@vite-hub/runtime"

import type { ErrorCatalog } from "@vite-hub/runtime"

type CompressOptionInvalidData = {
  expected: string
  option: string
  value: unknown
}

type CompressErrorCodes = {
  COMPRESS_OPTION_INVALID: {
    fix: (data: CompressOptionInvalidData) => string
    why: (data: CompressOptionInvalidData) => string
  }
}

function formatOptionValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value)
  if (typeof value === "number" || typeof value === "boolean" || value === null || value === undefined) return String(value)
  try {
    return JSON.stringify(value) ?? String(value)
  }
  catch {
    return String(value)
  }
}

/** Diagnostic catalog for `@vite-hub/compress` configuration errors. */
export const compressErrors: ErrorCatalog<CompressErrorCodes> = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/compress/diagnostics",
  codes: {
    COMPRESS_OPTION_INVALID: {
      why: ({ expected, option, value }: CompressOptionInvalidData) =>
        `\`${option}\` cannot be ${formatOptionValue(value)}. Expected ${expected}.`,
      fix: ({ expected, option }: CompressOptionInvalidData) =>
        `Set \`${option}\` to ${expected}, or remove it to use the default.`,
    },
  },
})

/** Union of diagnostic codes exported by `@vite-hub/compress`. */
export type CompressErrorCode = keyof CompressErrorCodes
