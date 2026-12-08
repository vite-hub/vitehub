import { parseDuration } from "@vite-hub/runtime"
import type { Duration } from "@vite-hub/runtime"

import { blobErrorDiagnostics } from "../error-diagnostics.ts"

const maxTimeout = 2_147_483_647

export function readBlobDownloadTimeout(value: unknown, option = "downloadTimeout"): number {
  // SAFETY: parseDuration() checks the value at runtime and throws RUNTIME_DURATION_INVALID for a wrong one.
  const milliseconds = parseDuration(value as Duration, option, "ceil")
  if (milliseconds > maxTimeout) throw blobErrorDiagnostics.BLOB_C0008({ message: `\`${option}\` must be no longer than ${maxTimeout} milliseconds.` })
  return milliseconds
}
