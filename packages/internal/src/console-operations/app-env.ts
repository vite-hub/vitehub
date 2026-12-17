/**
 * Operations `app-env.*`: the env values that the Console keeps for an app, by stage. Members read the names. Owners and
 * admins of the team set, delete, and reveal values, as in the Console.
 *
 * `app-env.reveal` has no MCP tool: a secret value that an Agent reads stays in the model's context. The CLI and the
 * Console reveal it.
 */
import * as v from "valibot"

import { confirmInput, defineConsoleOperation, teamInput } from "./define.ts"

/** One env variable of a stage. The value is never part of it. */
export interface ConsoleEnvVariable {
  name: string
  updatedAt: string
}

const appId = v.pipe(v.string(), v.description("The app id from list_apps"))
const stage = v.optional(v.pipe(v.string(), v.description("The stage, such as production or preview. Lowercase letters, digits, - and _. Defaults to production.")))
const envName = v.pipe(v.string(), v.description("The variable name, such as API_TOKEN. Letters, digits, and _, not starting with a digit."))

export const appEnvList = defineConsoleOperation<{ canReveal: boolean, stage: string, stages: string[], variables: ConsoleEnvVariable[] }>()({
  name: "app-env.list",
  kind: "read",
  description: "List the names of the env variables that the Console keeps for an app in one stage, with the stages of the app. It never returns values. Every member of the team reads the names. canReveal is true for owners and admins, who set and delete values.",
  input: v.object({ team: teamInput, id: appId, stage }),
  mcp: { tool: "list_app_env", title: "List app env names" },
  idempotent: true,
  cli: { positional: ["id"] },
})

export const appEnvSet = defineConsoleOperation<{ stage: string, variable: ConsoleEnvVariable }>()({
  name: "app-env.set",
  kind: "write",
  description: "Set the value of an env variable of an app in one stage, and make the variable if it does not exist. Only owners and admins of the team set values. The value is sealed in the Console and never returned.",
  input: v.object({ team: teamInput, id: appId, stage, name: envName, value: v.pipe(v.string(), v.description("The new value, at most 65536 characters.")) }),
  mcp: { tool: "set_app_env", title: "Set an app env value" },
  idempotent: true,
  cli: { positional: ["id", "name", "value"] },
  report: output => `Set ${output.variable.name} for the ${output.stage} stage.`,
})

export const appEnvDelete = defineConsoleOperation<{ deleted: string, stage: string }>()({
  name: "app-env.delete",
  kind: "destructive",
  description: "Delete an env variable of an app from one stage. Only owners and admins of the team delete values. Ask the user first: the value is lost.",
  input: v.object({ team: teamInput, id: appId, stage, name: envName, confirm: v.optional(confirmInput) }),
  mcp: { tool: "delete_app_env", title: "Delete an app env value" },
  idempotent: true,
  cli: { positional: ["id", "name"] },
  report: output => `Deleted ${output.deleted} from the ${output.stage} stage.`,
})

export const appEnvReveal = defineConsoleOperation<{ stage: string, values: Record<string, string> }>()({
  name: "app-env.reveal",
  kind: "read",
  description: "Reveal the values of the env variables of an app in one stage. Only owners and admins of the team reveal values, and the Console records each reveal. Pass names to reveal some, else it reveals every variable of the stage.",
  input: v.object({ team: teamInput, id: appId, stage, names: v.optional(v.pipe(v.array(v.string()), v.description("The variable names to reveal"))) }),
  exclude: { mcp: "A secret value that an MCP tool returns stays in the model's context and its logs. Reveal values in the Console, or with `vitehub app-env reveal` in a terminal." },
  cli: { positional: ["id"] },
})

export const appEnvOperations = [appEnvList, appEnvSet, appEnvDelete, appEnvReveal] as const
