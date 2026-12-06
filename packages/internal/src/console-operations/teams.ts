import * as v from "valibot"

import { defineConsoleOperation } from "./define.ts"

/** A team of the person. */
export interface ConsoleTeam {
  id: string
  name: string
  slug: string
  logo: string | null
  roles: string[]
  /** The team that the calls act on without `team`: the team opened last in the Console, or the default team of the CLI key. */
  default: boolean
}

export const teamsList = defineConsoleOperation<{ teams: ConsoleTeam[] }>()({
  name: "teams.list",
  kind: "read",
  description: "List the teams that the person is a member of, each with its id, name, slug, logo, and the person's roles. default is true for the team that the person opened last in the Console, or the default team of the CLI key: the team that the other tools act on when you do not pass team. Pass the id or slug of a team as team to the other tools to act on that team.",
  input: v.object({}),
  mcp: { name: "list_teams", title: "List teams", idempotent: true },
  cli: { namespace: "teams", command: "list" },
})

export const teamsOperations = [teamsList] as const
