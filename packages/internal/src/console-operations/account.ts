import * as v from "valibot"

import { defineConsoleOperation, teamInput } from "./define.ts"

import type { ConsoleCallerUser } from "../console-signature.ts"

export interface ConsoleWhoami {
  user: ConsoleCallerUser
  team: { id: string, name: string }
  roles: string[]
  projectIds: string[] | null
  /** The CLI key of the call. Only a call with a key has it. An account-wide key acts on every team of the person. */
  key?: { id: string, expiresAt: number, accountWide: boolean }
}

export const accountWhoami = defineConsoleOperation<ConsoleWhoami>()({
  name: "account.whoami",
  kind: "read",
  description: "Show the person that the tools act as, and the team and roles that they act on: the team that you pass, else the team that the person opened last in the Console. Only owners and admins may link and unlink apps. With a CLI key, key.accountWide is true when the key acts on every team that you are in.",
  input: v.object({ team: teamInput }),
  mcp: { name: "whoami", title: "Who am I", idempotent: true },
  cli: { namespace: "whoami", command: "whoami", default: true },
})

export const accountOperations = [accountWhoami] as const
