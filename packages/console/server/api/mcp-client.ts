import { consoleMcpCallbackPath } from "@vite-hub/internal/console-mcp"
import { consoleOutboundFetch } from "../../src/outbound-fetch.ts"
import { resolvePublicUrl } from "@vite-hub/runtime"
import { withAuthorization } from "vite-hub/auth/server"
import { useDatabase } from "vite-hub/database"

import { consoleApiKeyOf } from "../../src/api-keys.ts"
import { databaseConsoleMcpRecords } from "../../src/mcp-client-records.ts"
import { answerConsoleMcpCall, consoleMcpReplyStatus, readConsoleMcpRequest } from "../../src/mcp-client-rpc.ts"
import { readConsoleRuntimeEnv } from "../../src/runtime-env.ts"
import { consoleSecretProblem, consoleSecretVariable } from "../../src/token-box.ts"
import { allowPrivateProjects, consoleActiveTeamOf, consoleCallerUser, consoleDiagnosticProblem, consoleProblem, consoleTeamCaller, spendForwardBudget } from "../utils/console.ts"

const withSession = withAuthorization(true, async (request: Request, authorization) => {
  if (request.method !== "POST") return new Response(null, { headers: { allow: "POST" }, status: 405 })
  if (request.headers.get("x-vitehub-console") !== "1" || !request.headers.get("content-type")?.startsWith("application/json")) {
    return consoleProblem(403, "CONSOLE_ACCESS_DENIED", "Send MCP client calls from the Console page, as JSON with the x-vitehub-console header.")
  }
  const secret = readConsoleRuntimeEnv(consoleSecretVariable, request)
  const problem = consoleSecretProblem(secret)
  if (problem || !secret) return consoleProblem(500, "CONSOLE_SECRET_NOT_CONFIGURED", problem ?? "")
  const text = await readConsoleMcpRequest(request)
  if (text === undefined) return consoleProblem(413, "CONSOLE_REQUEST_INVALID", "The call is too large. Send tool arguments under 256 KiB.")
  let body: unknown
  try {
    body = JSON.parse(text)
  }
  catch {
    return consoleProblem(400, "CONSOLE_REQUEST_INVALID", "The request body is not JSON.")
  }
  const user = consoleCallerUser(authorization.user)
  const spent = await spendForwardBudget({ user }, "mcp-client")
  if (spent) return consoleDiagnosticProblem(429, spent.diagnostic, { "retry-after": String(spent.retryAfter) })
  const { db } = useDatabase("default")
  const allowPrivate = allowPrivateProjects()
  const reply = await answerConsoleMcpCall(body, {
    allowPrivate,
    apps: async () => {
      const caller = await consoleTeamCaller(user, consoleActiveTeamOf(authorization.session))
      if (caller instanceof Response) return []
      return (await caller.projects.list()).map(project => ({ label: project.label, url: project.url }))
    },
    fetch: consoleOutboundFetch(allowPrivate),
    records: databaseConsoleMcpRecords(db, secret),
    redirectUrl: `${resolvePublicUrl({ request }) ?? new URL(request.url).origin}${consoleMcpCallbackPath}`,
    userId: user.id,
  })
  return Response.json(reply, { headers: { "cache-control": "no-store" }, status: consoleMcpReplyStatus(reply) })
})

export default {
  fetch(request: Request): Promise<Response> {
    if (consoleApiKeyOf(request)) return Promise.resolve(consoleProblem(403, "CONSOLE_ACCESS_DENIED", "MCP connections of the Console belong to the person who signed in to the Console page. API keys cannot use them."))
    return withSession(request)
  },
}
