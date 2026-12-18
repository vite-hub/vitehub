/**
 * The Console account operations: what a signed-in person can do in the ViteHub Console, as one list that the Console
 * API (`POST /api/operations/:name`), the account MCP, and the `vitehub` CLI read. Each group has its own file, so a
 * change to one group touches one file: add the entries to the array of the group, and this module needs no edit. The Console gives each entry a handler, typed by `ConsoleOperationHandlers`.
 *
 * This module holds no handler and reads no database. Its entries throw when something calls their `run`.
 */
import { accessOperations } from "./access.ts"
import { accountOperations } from "./account.ts"
import { appEnvOperations } from "./app-env.ts"
import { appsOperations } from "./apps.ts"
import { keysOperations } from "./keys.ts"
import { membersOperations } from "./members.ts"
import { teamsOperations } from "./teams.ts"
import { trashOperations } from "./trash.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { ConsoleOperation } from "./define.ts"

export * from "./access.ts"
export * from "./account.ts"
export * from "./app-env.ts"
export * from "./apps.ts"
export * from "./keys.ts"
export * from "./members.ts"
export * from "./teams.ts"
export * from "./trash.ts"
export { consoleOAuthScopes, consoleOperationFlags, consoleOperationConfirmKey, confirmInput, defineConsoleOperation, teamInput } from "./define.ts"
export type { ConsoleOAuthScope, ConsoleOperation, ConsoleOperationDefinition } from "./define.ts"

/** Every Console account operation, in the order of `vitehub --help`. */
export const consoleOperations = [
  ...accountOperations,
  ...appsOperations,
  ...teamsOperations,
  ...trashOperations,
  ...membersOperations,
  ...keysOperations,
  ...appEnvOperations,
  ...accessOperations,
] as const

type Operations = (typeof consoleOperations)[number]

/** The name of a Console account operation, such as `apps.list`. */
export type ConsoleOperationName = Operations["name"]

/** The Console account operation of a name. */
export type ConsoleOperationOf<Name extends ConsoleOperationName> = Extract<Operations, { name: Name }>

/** The checked input of a Console account operation. */
export type ConsoleOperationInput<Name extends ConsoleOperationName> = StandardSchemaV1.InferOutput<ConsoleOperationOf<Name>["input"]>

/** The answer of a Console account operation. */
export type ConsoleOperationOutput<Name extends ConsoleOperationName> = ConsoleOperationOf<Name> extends ConsoleOperation<Name, infer _Input, infer Output, infer _Accepts> ? Output : never

/** The Console account operation of a name, or nothing for an unknown name. */
export function findConsoleOperation(name: string): Operations | undefined {
  return consoleOperations.find(operation => operation.name === name)
}
