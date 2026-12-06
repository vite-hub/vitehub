import { configuredAppOrigin } from "@vite-hub/runtime/internal/public-url"
import { withAuthorization } from "vite-hub/auth/server"

import { ConsoleOperationProblem, runConsoleOperation } from "../../console-operations/index.ts"
import { consoleActiveTeamOf, consoleCallerUser, consoleJson, consoleKeyCaller, consoleProblem } from "../../utils/console.ts"

import type { ConsoleOperationCall } from "../../console-operations/index.ts"

const prefix = "/api/operations/"

function problemResponse({ code, fix, message, status }: ConsoleOperationProblem): Response {
  return consoleJson({ code, ...(fix ? { fix } : {}), message, ok: false, status }, status)
}

function inputOf(text: string): unknown {
  try {
    return text ? JSON.parse(text) : {}
  }
  catch {
    throw new ConsoleOperationProblem(400, "CONSOLE_OPERATION_INVALID_INPUT", "Send the input of the operation as a JSON object, such as {}.")
  }
}

async function run(request: Request, identity: ConsoleOperationCall["identity"], surface: ConsoleOperationCall["surface"]): Promise<Response> {
  const url = new URL(request.url)
  const name = decodeURIComponent(url.pathname.slice(url.pathname.indexOf(prefix) + prefix.length))
  try {
    const value = await runConsoleOperation(name, inputOf(await request.text()), { identity, origin: url.origin, surface })
    return consoleJson({ ok: true, value: value ?? null })
  }
  catch (error: unknown) {
    if (error instanceof ConsoleOperationProblem) return problemResponse(error)
    throw error
  }
}

const withSession = withAuthorization(true, async (request: Request, authorization) => {
  const origin = configuredAppOrigin(request) ?? new URL(request.url).origin
  const fetchSite = request.headers.get("sec-fetch-site")
  if (request.headers.get("origin") !== origin || (fetchSite !== null && fetchSite !== "same-origin")) {
    return consoleProblem(403, "CONSOLE_OPERATION_ORIGIN_FORBIDDEN", "Send session requests from the Console's own origin.")
  }
  return run(request, { team: consoleActiveTeamOf(authorization.session), user: consoleCallerUser(authorization.user) }, "console")
})

export default {
  async fetch(request: Request): Promise<Response> {
    const mediaType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
    if (mediaType !== "application/json") {
      return consoleProblem(415, "CONSOLE_OPERATION_UNSUPPORTED_MEDIA_TYPE", "Send the input of the operation with Content-Type: application/json.")
    }
    const key = await consoleKeyCaller(request)
    if (key === undefined) return withSession(request)
    return key instanceof Response ? key : run(request, { key }, "cli")
  },
}
