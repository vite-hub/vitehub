import { configuredAppOrigin } from "@vite-hub/runtime/internal/public-url"
import { withAuthorization } from "vite-hub/auth/server"

import { operationOfPath, operationRefusalOf } from "../../../src/operation-refusal.ts"
import { serveConsoleOperation } from "../../console-operations/index.ts"
import { consoleActiveTeamOf, consoleCallerUser, consoleKeyHolder, consoleProblem } from "../../utils/console.ts"

function publicOrigin(request: Request): string {
  return configuredAppOrigin(request) ?? new URL(request.url).origin
}

const withSession = withAuthorization(true, async (request: Request, authorization) => {
  const origin = publicOrigin(request)
  const fetchSite = request.headers.get("sec-fetch-site")
  if (request.headers.get("origin") !== origin || (fetchSite !== null && fetchSite !== "same-origin")) {
    return operationRefusalOf(operationOfPath(request.url), consoleProblem(403, "CONSOLE_OPERATION_ORIGIN_FORBIDDEN", "Send session requests from the Console's own origin."))
  }
  return serveConsoleOperation({ identity: { team: consoleActiveTeamOf(authorization.session), user: consoleCallerUser(authorization.user) }, request, surface: "console" }, origin)
})

export default {
  async fetch(request: Request): Promise<Response> {
    const key = await consoleKeyHolder(request)
    if (key === undefined) return withSession(request)
    return key instanceof Response ? operationRefusalOf(operationOfPath(request.url), key) : serveConsoleOperation({ identity: { key }, request, surface: "cli" }, publicOrigin(request))
  },
}
