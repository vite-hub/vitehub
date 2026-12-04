import { installConsoleAccess, withConsoleAccess } from "../../src/console/runtime/server/access.ts"
import { consoleEvent } from "../console-event.ts"

import type { ConsoleAccess } from "../../src/console/runtime/server/access.ts"
import type { ConsoleRequestEvent } from "../../src/console/runtime/server/request.ts"

installConsoleAccess({ mode: "open" })

export function allowed<TEvent, TResult>(route: (event: TEvent) => Promise<TResult | Response>): (event: TEvent) => Promise<TResult> {
  return async (event) => {
    const result = await route(event)
    if (result instanceof Response) throw new Error(`Console access rejected the request with status ${result.status}.`)
    return result
  }
}

export function consoleAccess(event: ConsoleRequestEvent = consoleEvent({ url: "http://localhost/_vitehub" })): Promise<ConsoleAccess> {
  return allowed(withConsoleAccess((_event, access) => access, { anySection: true }))(event)
}
