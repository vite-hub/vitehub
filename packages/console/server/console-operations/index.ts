import { consoleOperationConfirmKey, consoleOperations, findConsoleOperation } from "@vite-hub/internal/console-operations"
import { operationErrorOf, operationResultOf } from "@vite-hub/internal/operations"
import { createRegistry } from "whocalls"
import { createHttpHandler } from "whocalls/http"

import { consoleErrorDiagnostics } from "../../src/error-diagnostics.ts"
import { consoleHandledOperation } from "../../src/operation-registry.ts"
import { accessHandlers } from "./access.ts"
import { accountHandlers } from "./account.ts"
import { appEnvHandlers } from "./app-env.ts"
import { appsHandlers } from "./apps.ts"
import { ConsoleOperationProblem, consoleOperationMember } from "./context.ts"
import { keysHandlers } from "./keys.ts"
import { membersHandlers } from "./members.ts"
import { teamsHandlers } from "./teams.ts"

import type { ConsoleOperationName, ConsoleOperationOf } from "@vite-hub/internal/console-operations"
import type { OperationCaller } from "@vite-hub/internal/operations"
import type { HttpHandler } from "whocalls/http"
import type { ConsoleOperationCall, ConsoleOperationContext, ConsoleOperationHandlers } from "./context.ts"

export { ConsoleOperationProblem, answerOf, consoleOperationMember, problemOf } from "./context.ts"
export type { ConsoleMember, ConsoleOperationCall, ConsoleOperationIdentity } from "./context.ts"

const handlers: ConsoleOperationHandlers = {
  ...accountHandlers,
  ...appsHandlers,
  ...teamsHandlers,
  ...membersHandlers,
  ...keysHandlers,
  ...appEnvHandlers,
  ...accessHandlers,
}

interface ConsoleOperationApp extends ConsoleOperationCall {
  unexpected?: { error: unknown }
}

const callers = { cli: "http", console: "ui", mcp: "mcp" } as const satisfies Record<ConsoleOperationCall["surface"], OperationCaller>

export const consoleRegistry = createRegistry(
  consoleOperations.map(operation => consoleHandledOperation<ConsoleOperationApp>(operation, (input, app) => runHandler(operation, input, app))),
  { callers: ["cli", ...Object.values(callers)], name: "vitehub-console", version: "0.0.0" },
)

function assertConsoleOperationConfirmed(operation: ConsoleOperationOf<ConsoleOperationName>, input: unknown): void {
  const confirm = consoleOperationConfirmKey(operation)
  if (confirm && Reflect.get(Object(input), confirm) !== true) throw ConsoleOperationProblem.of(409, consoleErrorDiagnostics.CONSOLE_OPERATION_UNCONFIRMED({ key: confirm, name: operation.name }))
}

async function runHandler(operation: ConsoleOperationOf<ConsoleOperationName>, input: unknown, app: ConsoleOperationApp): Promise<unknown> {
  try {
    assertConsoleOperationConfirmed(operation, input)
    const team: unknown = Reflect.get(Object(input), "team")
    const context: ConsoleOperationContext = { ...app, origin: new URL(app.request.url).origin, member: () => consoleOperationMember(app.identity, typeof team === "string" ? team : undefined) }
    // SAFETY: The handler has the name of the operation, and its input passed the schema of that operation.
    const handler = handlers[operation.name] as (input: unknown, context: ConsoleOperationContext) => Promise<unknown>
    return await handler(input, context)
  }
  catch (error) {
    if (error instanceof ConsoleOperationProblem) throw operationErrorOf(error)
    app.unexpected = { error }
    throw error
  }
}

export async function runConsoleOperation(name: string, input: unknown, call: ConsoleOperationCall): Promise<unknown> {
  if (!findConsoleOperation(name)) throw ConsoleOperationProblem.of(404, consoleErrorDiagnostics.CONSOLE_OPERATION_NOT_FOUND({ name }))
  const app: ConsoleOperationApp = { ...call }
  const result = operationResultOf(await consoleRegistry.call(name, input, { app, caller: callers[call.surface] }))
  if (result.ok) return result.value
  if (app.unexpected) throw app.unexpected.error
  throw new ConsoleOperationProblem(result.status, result.code, result.message, result.fix)
}

export function consoleOperationHandler(app: ConsoleOperationApp, origin: string): HttpHandler {
  return createHttpHandler(consoleRegistry, { base: "/api/operations", context: () => ({ app }), origins: [origin] })
}

export async function serveConsoleOperation(call: ConsoleOperationCall, origin: string): Promise<Response> {
  const app: ConsoleOperationApp = { ...call }
  const request = new Request(call.request)
  request.headers.set("whocalls-caller", callers[call.surface])
  const response = await consoleOperationHandler(app, origin).fetch(request)
  if (app.unexpected) throw app.unexpected.error
  response.headers.set("cache-control", "no-store")
  return response
}
