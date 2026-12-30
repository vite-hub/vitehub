import { createAuthConsole, type AuthConsole } from "../console-runtime.ts"
import type { AuthConsoleHostOptions, AuthConsoleOptions } from "../console-types.ts"
import { requestProvider, resolveDefaultDefinition, resolveRequestAuthOptions } from "../auth-instance.ts"

import type { ViteHubContext } from "@vite-hub/runtime"

/**
 * Resolve the primary Definition once, with the same request context for the provider and Console policy.
 * `host.impersonation` lets the Console start impersonation. It is off by default.
 */
export function getAuthConsoleForRequest(request: Request, event?: ViteHubContext, host?: AuthConsoleHostOptions): AuthConsole {
  const definition = resolveDefaultDefinition()
  const resolved = resolveRequestAuthOptions(definition, request, event)
  // SAFETY: Auth Definitions validate `console` before the runtime resolves their options.
  const consoleOptions = resolved.options.console as AuthConsoleOptions | undefined
  return createAuthConsole(
    requestProvider(definition, resolved, request),
    consoleOptions,
    resolved.options.events ? resolved.options.events.store : undefined,
    host,
  )
}
