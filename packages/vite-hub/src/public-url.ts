/** The origin of `vitehub({ publicUrl })`. It throws `VITE_HUB_PUBLIC_URL_INVALID` for a value that is not an origin. */
import { parsePublicOrigin } from "@vite-hub/runtime/internal/public-url"

import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"

export function normalizePublicUrl(value: string): string {
  const origin = parsePublicOrigin(value)
  if (!origin) throw viteHubErrorDiagnostics.VITE_HUB_PUBLIC_URL_INVALID({ value: JSON.stringify(value) })
  return origin
}
