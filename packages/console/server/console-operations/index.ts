import { consoleOperationConfirmKey, findConsoleOperation } from "@vite-hub/internal/console-operations"
import { parseOperationInput } from "@vite-hub/internal/operations"

import { consoleErrorDiagnostics } from "../../src/error-diagnostics.ts"
import { accessHandlers } from "./access.ts"
import { accountHandlers } from "./account.ts"
import { appEnvHandlers } from "./app-env.ts"
import { appsHandlers } from "./apps.ts"
import { ConsoleOperationProblem, consoleOperationMember } from "./context.ts"
import { keysHandlers } from "./keys.ts"
import { membersHandlers } from "./members.ts"
import { teamsHandlers } from "./teams.ts"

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

export async function runConsoleOperation(name: string, input: unknown, call: ConsoleOperationCall): Promise<unknown> {
  const operation = findConsoleOperation(name)
  if (!operation) throw ConsoleOperationProblem.of(404, consoleErrorDiagnostics.CONSOLE_OPERATION_NOT_FOUND({ name }))
  const parsed = await parseOperationInput(operation, input).catch((error: unknown) => {
    throw new ConsoleOperationProblem(400, "CONSOLE_OPERATION_INVALID_INPUT", error instanceof Error ? error.message : String(error))
  })
  const confirm = consoleOperationConfirmKey(operation)
  if (confirm && Reflect.get(Object(parsed), confirm) !== true) throw ConsoleOperationProblem.of(409, consoleErrorDiagnostics.CONSOLE_OPERATION_UNCONFIRMED({ key: confirm, name }))
  const team: unknown = Reflect.get(Object(parsed), "team")
  const context: ConsoleOperationContext = { ...call, origin: new URL(call.request.url).origin, member: () => consoleOperationMember(call.identity, typeof team === "string" ? team : undefined) }
  // SAFETY: The handler has the name of the operation, and its input passed the schema of that operation.
  const handler = handlers[operation.name] as (input: unknown, context: ConsoleOperationContext) => Promise<unknown>
  return handler(parsed, context)
}
