import { configuredAppOrigin } from "@vite-hub/runtime/internal/public-url"
import { withAuthorization } from "vite-hub/auth/server"

import { problemOf, serveConsoleOperation } from "../../console-operations/index.ts"
import { consoleActiveTeamOf, consoleCallerUser, consoleJson, consoleKeyHolder, consoleProblem } from "../../utils/console.ts"

import type { Result } from "whocalls"

function publicOrigin(request: Request): string {
  return configuredAppOrigin(request) ?? new URL(request.url).origin
}

async function refusal(request: Request, response: Response): Promise<Response> {
  const { code, fix, message, status } = await problemOf(response)
  const operation = new URL(request.url).pathname.split("/").at(-1)!
  return consoleJson({ ok: false, operation, changed: "no", failure: { code, why: message, ...(fix ? { fix } : {}), status }, durationMs: 0 } satisfies Result, status)
}

const withSession = withAuthorization(true, async (request: Request, authorization) => {
  const origin = publicOrigin(request)
  const fetchSite = request.headers.get("sec-fetch-site")
  if (request.headers.get("origin") !== origin || (fetchSite !== null && fetchSite !== "same-origin")) {
    return refusal(request, consoleProblem(403, "CONSOLE_OPERATION_ORIGIN_FORBIDDEN", "Send session requests from the Console's own origin."))
  }
  return serveConsoleOperation({ identity: { team: consoleActiveTeamOf(authorization.session), user: consoleCallerUser(authorization.user) }, request, surface: "console" }, origin)
})

export default {
  async fetch(request: Request): Promise<Response> {
    const key = await consoleKeyHolder(request)
    if (key === undefined) return withSession(request)
    return key instanceof Response ? refusal(request, key) : serveConsoleOperation({ identity: { key }, request, surface: "cli" }, publicOrigin(request))
  },
}
