import { withAuthorization } from "vite-hub/auth/server"

import { ConsoleOperationProblem, runConsoleOperation } from "../../console-operations/index.ts"
import { consoleActiveTeamOf, consoleCallerUser, consoleJson, consoleKeyHolder } from "../../utils/console.ts"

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

const withSession = withAuthorization(true, async (request: Request, authorization) =>
  run(request, { team: consoleActiveTeamOf(authorization.session), user: consoleCallerUser(authorization.user) }, "console"))

export default {
  async fetch(request: Request): Promise<Response> {
    const key = await consoleKeyHolder(request)
    if (key === undefined) return withSession(request)
    return key instanceof Response ? key : run(request, { key }, "cli")
  },
}
