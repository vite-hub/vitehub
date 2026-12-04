import { installStandardContext } from "@vite-hub/runtime/internal/h3"

import type { ViteHubContext } from "@vite-hub/runtime"

export function requestEvent(request: Request, env?: Record<string, unknown>): ViteHubContext {
  const event = { req: request, res: { headers: new Headers() }, ...(env ? { env } : {}) }
  installStandardContext(event)
  return event
}
