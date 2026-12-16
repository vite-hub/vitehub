import * as v from "valibot"

import { defineConsoleOperation, teamInput } from "./define.ts"

import type { ConsoleCallerUser } from "../console-signature.ts"
import type { ConsoleProjectSections } from "./members.ts"

export interface ConsoleWhoami {
  user: ConsoleCallerUser
  team: { id: string, name: string }
  roles: string[]
  /** The apps that the calls reach, after the list of the CLI key and the list of the member. `null` is every app of the team. */
  projectIds: string[] | null
  /** The Console sections that the calls reach in some of those apps, by app id. An app without an entry keeps what the app gives. */
  projectSections?: ConsoleProjectSections
  /** Set when the person only reads the apps of the team: a member without write access. Calls that change an app fail. */
  readOnly?: true
  /** The CLI key of the call. Only a call with a key has it. An account-wide key acts on every team of the person. */
  key?: { id: string, expiresAt: number, accountWide: boolean }
  /** The OAuth scopes of the MCP grant, and the tools that each missing scope unlocks. Only an MCP call has it. */
  scopes?: { granted: string[], missing: { scope: string, tools: string[] }[] }
}

export const accountWhoami = defineConsoleOperation<ConsoleWhoami>()({
  name: "account.whoami",
  kind: "read",
  description: "Show the person that the tools act as, and the team and roles that they act on: the team that you pass, else the team that the person opened last in the Console. Only owners and admins may link and unlink apps. projectIds is the list of apps that the calls reach, or null for every app of the team. readOnly is true when the person may only read the apps of the team. With a CLI key, key.accountWide is true when the key acts on every team that you are in.",
  input: v.object({ team: teamInput }),
  mcp: { tool: "whoami", title: "Who am I" },
  idempotent: true,
  cli: { command: ["whoami", "whoami"], default: true },
})

export const accountUpdate = defineConsoleOperation<{ user: ConsoleCallerUser }>()({
  name: "account.update",
  kind: "write",
  description: "Change the display name of your account, the name that the Console shows to your teams. Whitespace is trimmed. Only the person's own session or an account-wide CLI key from `vitehub login` may do it. Passkeys and the GitHub link need a browser and stay in the Console.",
  input: v.object({ name: v.pipe(v.string(), v.maxLength(100), v.description("The new display name")) }),
  mcp: { tool: "update_account", title: "Rename your account" },
  idempotent: true,
  cli: { positional: ["name"] },
  report: output => `Renamed your account to ${output.user.name}.`,
})

export const accountOperations = [accountWhoami, accountUpdate] as const
