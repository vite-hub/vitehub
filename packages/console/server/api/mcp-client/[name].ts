import { consoleMcpCallbackPath } from "@vite-hub/internal/console-mcp"
import { consoleOutboundFetch } from "../../../src/outbound-fetch.ts"
import { resolvePublicUrl } from "@vite-hub/runtime"
import { withAuthorization } from "vite-hub/auth/server"
import { useDatabase } from "vite-hub/database"

import { consoleApiKeyOf } from "../../../src/api-keys.ts"
import { databaseConsoleMcpRecords } from "../../../src/mcp-client-records.ts"
import { consoleMcpHandler } from "../../../src/mcp-client-rpc.ts"
import { operationOfPath, operationRefusal, operationRefusalOf } from "../../../src/operation-refusal.ts"
import { readConsoleRuntimeEnv } from "../../../src/runtime-env.ts"
import { consoleSecretProblem, consoleSecretVariable } from "../../../src/token-box.ts"
import { allowPrivateProjects, consoleActiveTeamOf, consoleCallerUser, consoleDiagnosticProblem, consoleTeamCaller, spendForwardBudget } from "../../utils/console.ts"

const withSession = withAuthorization(true, async (request: Request, authorization) => {
  const operation = operationOfPath(request.url)
  if (request.method !== "POST") return operationRefusal(operation, { code: "WHOCALLS_METHOD_NOT_ALLOWED", why: `Send MCP client calls with POST, not ${request.method}.`, status: 405 }, { headers: { allow: "POST" } })
  if (request.headers.get("x-vitehub-console") !== "1" || !request.headers.get("content-type")?.startsWith("application/json")) {
    return operationRefusal(operation, { code: "CONSOLE_ACCESS_DENIED", why: "Send MCP client calls from the Console page, as JSON with the x-vitehub-console header.", status: 403 })
  }
  const secret = readConsoleRuntimeEnv(consoleSecretVariable, request)
  const problem = consoleSecretProblem(secret)
  if (problem || !secret) return operationRefusal(operation, { code: "CONSOLE_SECRET_NOT_CONFIGURED", why: problem ?? "", status: 500 })
  const user = consoleCallerUser(authorization.user)
  const spent = await spendForwardBudget({ user }, "mcp-client")
  if (spent) return operationRefusalOf(operation, consoleDiagnosticProblem(429, spent.diagnostic, { "retry-after": String(spent.retryAfter) }))
  const { db } = useDatabase("default")
  const allowPrivate = allowPrivateProjects()
  const origin = resolvePublicUrl({ request }) ?? new URL(request.url).origin
  const response = await consoleMcpHandler({
    allowPrivate,
    apps: async () => {
      const caller = await consoleTeamCaller(user, consoleActiveTeamOf(authorization.session))
      if (caller instanceof Response) return []
      return (await caller.projects.list()).map(project => ({ label: project.label, url: project.url }))
    },
    fetch: consoleOutboundFetch(allowPrivate),
    records: databaseConsoleMcpRecords(db, secret),
    redirectUrl: `${origin}${consoleMcpCallbackPath}`,
    userId: user.id,
  }, origin).fetch(request)
  response.headers.set("cache-control", "no-store")
  return response
})

export default {
  fetch(request: Request): Promise<Response> {
    if (consoleApiKeyOf(request)) return Promise.resolve(operationRefusal(operationOfPath(request.url), { code: "CONSOLE_ACCESS_DENIED", why: "MCP connections of the Console belong to the person who signed in to the Console page. API keys cannot use them.", status: 403 }))
    return withSession(request)
  },
}
