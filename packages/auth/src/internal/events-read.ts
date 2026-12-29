import { toResultError } from "@vite-hub/runtime"
import type { Result } from "@vite-hub/runtime"

import { envResolverFor, resolveDefaultDefinition } from "../auth-instance.ts"
import { authErrorDiagnostics } from "../error-diagnostics.ts"
import { parseAuthEventList, parseAuthEventWindow } from "../events.ts"
import type { AuthEventAggregates, AuthEventListInput, AuthEventPage, AuthEventStore, AuthEventWindow } from "../events.ts"
import { resolveAuthOptions } from "../runtime-options.ts"
import type { AuthDefinition } from "../types.ts"

/** Read the configured log from server code. Apply access checks before returning it to a caller. */
export function getAuthEvents(definition: AuthDefinition = resolveDefaultDefinition(), request?: Pick<Request, "headers" | "url">): AuthEventStore | undefined {
  const events = resolveAuthOptions(definition, { request, env: envResolverFor(definition) }).options.events
  return events ? events.store : undefined
}

/** Why `listAuthEvents()` or `aggregateAuthEvents()` returned an error. */
export type AuthEventReadErrorCode = "AUTH_EVENT_QUERY_INVALID" | "AUTH_EVENT_READ_FAILED"

async function readAuthEvents<T>(
  definition: AuthDefinition | undefined,
  parse: () => unknown,
  read: (store: AuthEventStore) => Promise<T>,
): Promise<Result<T, AuthEventReadErrorCode>> {
  const store = getAuthEvents(definition)
  if (!store) throw authErrorDiagnostics.AUTH_R0018({ message: "Auth events are disabled. Configure events.store in defineAuth()." })
  try {
    parse()
  }
  catch (error) {
    const invalid = authErrorDiagnostics.AUTH_EVENT_QUERY_INVALID.is(error) ? error : authErrorDiagnostics.AUTH_EVENT_QUERY_INVALID({ problem: "input", cause: error })
    return [Object.assign(toResultError(invalid), { status: 400 }), undefined]
  }
  try {
    return [undefined, await read(store)]
  }
  catch (error) {
    return [toResultError(authErrorDiagnostics.AUTH_EVENT_READ_FAILED({ cause: error })), undefined]
  }
}

/** Read one page of the Auth event log. Invalid filters and store failures return `[error, undefined]`. */
export function listAuthEvents(input: AuthEventListInput = {}, definition?: AuthDefinition): Promise<Result<AuthEventPage, AuthEventReadErrorCode>> {
  return readAuthEvents(definition, () => parseAuthEventList(input), store => store.list(input))
}

/** Count the Auth events of a window. An invalid window and store failures return `[error, undefined]`. */
export function aggregateAuthEvents(window: AuthEventWindow, definition?: AuthDefinition): Promise<Result<AuthEventAggregates, AuthEventReadErrorCode>> {
  return readAuthEvents(definition, () => parseAuthEventWindow(window), store => store.aggregate(window))
}
