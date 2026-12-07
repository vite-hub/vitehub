/**
 * The shape of one Console account operation, such as `apps.list`: the contract that the ViteHub Console API
 * (`POST /api/operations/:name`), the account MCP (`/mcp/account`), and the `vitehub` CLI share. An entry names the
 * operation, its kind, its input schema, its MCP tool, and its CLI command. It has no handler: the Console runs it, and
 * a missing handler fails the Console typecheck.
 *
 * Invariants: an entry with `mcp: false` or `cli: false` has a `reason`. A destructive entry names the input key that
 * confirms it (`confirm`, by default), and every surface refuses the call until that key is `true`. An entry with
 * `oauthScope` runs on MCP only for a grant that has that scope. The input keys cannot use the CLI flags of every
 * Console command (`consoleOperationFlags`).
 */
import * as v from "valibot"

import { defineOperation, invalidDefinition, operationInputJsonSchema } from "../operation-definition.ts"
import { isRecord } from "../object.ts"

import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"
import type { OperationDefinition } from "../operation-definition.ts"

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
export const consoleOperationFlags: readonly string[] = ["console", "input", "json", "timeout", "yes"]

export interface ConsoleOperationDefinition<Name extends string, Input, Output> extends Pick<OperationDefinition<Input, Output>, "description" | "input" | "kind" | "output" | "readOnlyWhen"> {
  /** `<group>.<verb>`, such as `apps.list`. The Console route is `POST /api/operations/<name>`. */
  name: Name
  /**
   * The account MCP tool, named `verb_noun` in snake case, such as `list_apps`. `idempotent` and `openWorld` set the
   * tool hints; the kind sets the others. `false` only with a `reason`.
   */
  mcp: false | { name: string, title: string, idempotent?: boolean, openWorld?: boolean }
  /** The `vitehub <namespace> <command>` command. `default` runs it for `vitehub <namespace>`. `false` only with a `reason`. */
  cli: false | { namespace: string, command: string, positional?: string[], default?: boolean }
  /** Why the MCP tool or the CLI command does not exist. */
  reason?: string
  /** For a destructive operation: the input key that confirms the call when it is `true`. Defaults to `confirm`. */
  confirm?: string
  /** The OAuth scope that an MCP grant needs to call the tool. */
  oauthScope?: ConsoleOAuthScope
}

/** A checked Console account operation. Its input converts to JSON Schema. It runs only in the Console, so its `run` throws. */
export interface ConsoleOperation<Name extends string = string, Input = unknown, Output = unknown> extends Omit<ConsoleOperationDefinition<Name, Input, Output>, "input">, Pick<OperationDefinition<Input, Output>, "run"> {
  input: StandardSchemaV1<unknown, Input> & StandardJSONSchemaV1<unknown, Input>
  section: false
}

/** The input key that confirms a destructive operation, or nothing for a read or a write. */
export function consoleOperationConfirmKey(operation: Pick<ConsoleOperation, "confirm" | "kind">): string | undefined {
  return operation.kind === "destructive" ? operation.confirm ?? "confirm" : undefined
}

const toolName = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/

/** `team` of each operation that acts on one team. */
export const teamInput = v.optional(v.pipe(v.string(), v.description("The id or slug of a team from list_teams. Without it, the call acts on your default team: the team that you opened last in the Console, or the default team of the CLI key. A CLI key from `vitehub login` acts on any team that you are in; a key that you made in the Console acts only on its own team.")))

/** `confirm` of a destructive operation. */
export const confirmInput = v.pipe(v.literal(true), v.description("The caller asserts that the user agreed to the change."))

/**
 * Define one Console account operation. Pass the output type first: `defineConsoleOperation<{ apps: ConsoleApp[] }>()({ ... })`.
 * It checks the entry with `defineOperation()` and the rules of the module contract.
 */
export function defineConsoleOperation<Output>() {
  return <const Name extends string, Input>(definition: ConsoleOperationDefinition<Name, Input, Output>): ConsoleOperation<Name, Input, Output> => {
    const { name } = definition
    if ((definition.mcp === false || definition.cli === false) && !definition.reason) throw invalidDefinition(name, "mcp: false and cli: false need a reason.")
    if (definition.mcp && !toolName.test(definition.mcp.name)) throw invalidDefinition(name, "the MCP tool name must be snake case, such as list_apps.")
    if (definition.confirm !== undefined && definition.kind !== "destructive") throw invalidDefinition(name, "only a destructive operation names a confirm key.")
    const run = (): never => {
      throw invalidDefinition(name, "a Console account operation runs only in the Console.")
    }
    const { input } = defineOperation<Input, Output>({ ...definition, cli: false, mcp: false, run, section: false }, { flags: consoleOperationFlags })
    // SAFETY: `defineOperation()` adds Standard JSON Schema conversion to the valibot input of the entry.
    const operation: ConsoleOperation<Name, Input, Output> = { ...definition, input: input as ConsoleOperation<Name, Input, Output>["input"], run, section: false }
    const confirm = consoleOperationConfirmKey(operation)
    const properties = operationInputJsonSchema(operation).properties
    if (confirm && !(isRecord(properties) && confirm in properties)) throw invalidDefinition(name, `the input has no ${JSON.stringify(confirm)} key to confirm the call.`)
    return operation
  }
}
