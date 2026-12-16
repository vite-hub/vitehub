/**
 * The shape of one Console account operation, such as `apps.list`: the contract that the ViteHub Console API
 * (`POST /api/operations/:name`), the account MCP (`/mcp/account`), and the `vitehub` CLI share. An entry names the
 * operation, its kind, its input schema, its MCP tool, and its CLI command. It has no handler: the Console runs it, and
 * a missing handler fails the Console typecheck.
 *
 * Invariants: each entry is a whocalls operation. An entry without an MCP tool or a CLI command names the reason in
 * `exclude`. A destructive entry names the input key that confirms it (`confirm`, by default), and every surface refuses
 * the call until that key is `true`. An entry with `oauthScope` runs on MCP only for a grant that has that scope. An
 * entry stays inside the Console unless it sets `openWorld`, and a write that is not `additive` can overwrite data. The
 * input keys cannot use the CLI flags of every Console command (`consoleOperationFlags`).
 */
import * as v from "valibot"

import { defineOperation, invalidDefinition, operationInputJsonSchema, reservedOperationFlags } from "../operation-definition.ts"
import { isRecord } from "../object.ts"

import type { OperationDefinition, OperationInit } from "../operation-definition.ts"

/**
 * The OAuth scopes that account MCP tools can need, with the text that the consent screen shows. A grant from before a
 * scope existed lacks it, so the person approves it again before an Agent can call those tools.
 */
export const consoleOAuthScopes = {
  "teams:write": "Create, change, and leave your teams, move apps between them, and manage their members and invitations.",
  "teams:delete": "Permanently delete teams you own, including their memberships, invitations, and team-bound API keys.",
  "keys:write": "Create and revoke your API keys, and revoke the MCP connections of your account.",
} as const

export type ConsoleOAuthScope = keyof typeof consoleOAuthScopes

/** The CLI flags of every Console command. */
export const consoleOperationFlags: readonly string[] = ["console", ...reservedOperationFlags]

export type ConsoleOperationDefinition<Name extends string, Input, Output, Accepts = Input> = Omit<OperationInit<Input, Output, Accepts>, "http" | "invoke" | "run" | "scope" | "section" | "user"> & {
  /** `<group>.<verb>`, such as `apps.list`. The Console route is `POST /api/operations/<name>`. */
  name: Name
  /** For a destructive operation: the input key that confirms the call when it is `true`. Defaults to `confirm`. */
  confirm?: string
  /** The OAuth scope that an MCP grant needs to call the tool. */
  oauthScope?: ConsoleOAuthScope
}

/** A checked Console account operation. It runs only in the Console, so its `run` throws. */
export type ConsoleOperation<Name extends string = string, Input = unknown, Output = unknown, Accepts = Input> = OperationDefinition<Input, Output, Name, Accepts> & Pick<ConsoleOperationDefinition<Name, Input, Output>, "confirm" | "oauthScope"> & {
  section: false
}

/** The input key that confirms a destructive operation, or nothing for a read or a write. */
export function consoleOperationConfirmKey(operation: Pick<ConsoleOperation, "confirm" | "kind">): string | undefined {
  return operation.kind === "destructive" ? operation.confirm ?? "confirm" : undefined
}

/** `team` of each operation that acts on one team. */
export const teamInput = v.optional(v.pipe(v.string(), v.description("The id or slug of a team from list_teams. Without it, the call acts on your default team: the team that you opened last in the Console, or the default team of the CLI key. A CLI key from `vitehub login` acts on any team that you are in; a key that you made in the Console acts only on its own team.")))

/** `confirm` of a destructive operation. */
export const confirmInput = v.pipe(v.literal(true), v.description("The caller asserts that the user agreed to the change."))

/**
 * Define one Console account operation. Pass the output type first: `defineConsoleOperation<{ apps: ConsoleApp[] }>()({ ... })`.
 * It defines the entry with `defineOperation()` and checks the rules of the module contract.
 */
export function defineConsoleOperation<Output>() {
  return <const Name extends string, Input, Accepts>(definition: ConsoleOperationDefinition<Name, Input, Output, Accepts>): ConsoleOperation<Name, Input, Output, Accepts> => {
    const { name } = definition
    if (definition.confirm !== undefined && definition.kind !== "destructive") throw invalidDefinition(name, "only a destructive operation names a confirm key.")
    const run = (): never => {
      throw invalidDefinition(name, "a Console account operation runs only in the Console.")
    }
    const operation: ConsoleOperation<Name, Input, Output, Accepts> = { ...defineOperation({ openWorld: false, ...definition, run, section: false }, { flags: consoleOperationFlags }), section: false }
    const confirm = consoleOperationConfirmKey(operation)
    const properties = operationInputJsonSchema(operation).properties
    if (confirm && !(isRecord(properties) && confirm in properties)) throw invalidDefinition(name, `the input has no ${JSON.stringify(confirm)} key to confirm the call.`)
    return operation
  }
}
