/**
 * Contract: the diagnostic error catalog of `@vite-hub/compress`. Every configuration error thrown
 * by option normalization, policy planning, or the Vite plugin comes from `compressErrors`.
 * This module defines error shapes only and performs no validation itself.
 */

import { defineErrors } from "@vite-hub/runtime"

import type { ErrorCatalog } from "@vite-hub/runtime"
import type { Encoding } from "./types.ts"

type CompressEncodingsUnsupportedData = {
  encodings: readonly Encoding[]
  host: string
}

type CompressOptionInvalidData = {
  expected: string
  option: string
  value: unknown
}

type CompressUrlSchemaAsyncData = {
  key: string
}

type CompressUrlStateUnserializableData = {
  reason: string
}

type CompressErrorCodes = {
  COMPRESS_ENCODINGS_UNSUPPORTED: {
    fix: (data: CompressEncodingsUnsupportedData) => string
    why: (data: CompressEncodingsUnsupportedData) => string
  }
  COMPRESS_OPTION_INVALID: {
    fix: (data: CompressOptionInvalidData) => string
    why: (data: CompressOptionInvalidData) => string
  }
  COMPRESS_URL_SCHEMA_ASYNC: {
    fix: (data: CompressUrlSchemaAsyncData) => string
    why: (data: CompressUrlSchemaAsyncData) => string
  }
  COMPRESS_URL_STATE_UNSERIALIZABLE: {
    fix: (data: CompressUrlStateUnserializableData) => string
    why: (data: CompressUrlStateUnserializableData) => string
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

function supportedEncodingsForHost(host: string): { add: string, label: string } {
  if (host === "cloudflare") {
    return { add: 'Add "gzip" to `encodings`', label: '"gzip"' }
  }
  if (host === "node") {
    return { add: 'Add "zstd", "br", or "gzip" to `encodings`', label: '"zstd", "br", and "gzip"' }
  }
  return { add: 'Add "br" or "gzip" to `encodings`', label: '"br" and "gzip"' }
}

/** Diagnostic catalog for `@vite-hub/compress` errors. */
export const compressErrors: ErrorCatalog<CompressErrorCodes> = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/compress/diagnostics",
  codes: {
    COMPRESS_ENCODINGS_UNSUPPORTED: {
      why: ({ encodings, host }: CompressEncodingsUnsupportedData) => host === "aws-lambda"
        ? "The buffered Lambda handler decodes compressed text as UTF-8 and corrupts the response."
        : `None of the configured encodings (${encodings.map(encoding => JSON.stringify(encoding)).join(", ")}) can run on the ${JSON.stringify(host)} host when \`mode\` is "always". The ${JSON.stringify(host)} host supports ${supportedEncodingsForHost(host).label} in \`mode: "always"\`.`,
      fix: ({ host }: CompressEncodingsUnsupportedData) => host === "aws-lambda"
        ? 'Set `mode` to "auto" to serve uncompressed responses with ETags.'
        : `${supportedEncodingsForHost(host).add}, remove \`encodings\` to use the default, or switch \`mode\` to "auto" so ${JSON.stringify(host)} handles compression.`,
    },
    COMPRESS_OPTION_INVALID: {
      why: ({ expected, option, value }: CompressOptionInvalidData) =>
        `\`${option}\` cannot be ${formatOptionValue(value)}. Expected ${expected}.`,
      fix: ({ expected, option }: CompressOptionInvalidData) =>
        `Set \`${option}\` to ${expected}, or remove it to use the default.`,
    },
    COMPRESS_URL_SCHEMA_ASYNC: {
      why: ({ key }: CompressUrlSchemaAsyncData) =>
        `\`useUrlState(${JSON.stringify(key)})\` received a Standard Schema whose \`validate()\` returned a Promise, but \`useUrlState()\` resolves its initial state synchronously during setup.`,
      fix: () =>
        `Pass a synchronous Standard Schema (for example a synchronous Valibot or Zod schema) to \`options.schema\`, or run async checks outside \`useUrlState()\`.`,
    },
    COMPRESS_URL_STATE_UNSERIALIZABLE: {
      why: ({ reason }: CompressUrlStateUnserializableData) =>
        `\`encodeUrlState()\` could not serialize the value to JSON: ${reason}.`,
      fix: () =>
        `Pass a plain JSON-serializable value (objects, arrays, strings, numbers, booleans, or null) without circular references, functions, symbols, or top-level \`undefined\`.`,
    },
  },
})

/** Union of diagnostic codes exported by `@vite-hub/compress`. */
export type CompressErrorCode = keyof CompressErrorCodes
