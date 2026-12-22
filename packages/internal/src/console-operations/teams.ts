import * as v from "valibot"

import { confirmInput, defineConsoleOperation, teamInput } from "./define.ts"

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
  mcp: { tool: "list_teams", title: "List teams" },
  idempotent: true,
})

const teamName = v.pipe(v.string(), v.minLength(1), v.maxLength(80), v.description("The name of the team, 1 to 80 characters"))
const teamSlug = v.pipe(v.string(), v.regex(/^(?!personal-)[a-z0-9]+(?:-[a-z0-9]+)*$/u), v.minLength(2), v.maxLength(48), v.description("The slug of the team: lowercase letters, digits, and single hyphens, 2 to 48 characters, unique in the Console. It cannot start with personal-."))
const teamLogoUrl = v.pipe(v.string(), v.url(), v.startsWith("https://"), v.maxLength(2048), v.description("The https:// URL of the logo, such as https://github.com/<org>.png. The Console stores the URL and uploads no file."))

export const teamsCreate = defineConsoleOperation<{ team: ConsoleTeam }>()({
  name: "teams.create",
  kind: "write",
  description: "Make a team. Any signed-in person can; the person becomes its owner. Without slug, the Console makes one from the name. The new team does not become your default team: pass its id or slug as team to the other tools. A CLI key from `vitehub login` and an MCP grant can make a team; a key that you made in the Console cannot.",
  input: v.object({ name: teamName, slug: v.optional(teamSlug), logoUrl: v.optional(teamLogoUrl) }),
  mcp: { tool: "create_team", title: "Create a team" },
  additive: true,
  cli: { positional: ["name"] },
  oauthScope: "teams:write",
  report: output => `Created the team ${output.team.name} (${output.team.slug}).`,
})

export const teamsUpdate = defineConsoleOperation<{ team: ConsoleTeam }>()({
  name: "teams.update",
  kind: "write",
  description: "Rename a team, change its slug, or set its logo. Only owners and admins of the team may. Pass logoUrl as null to remove the logo. Pass at least one of name, slug, and logoUrl.",
  input: v.object({ team: teamInput, name: v.optional(teamName), slug: v.optional(teamSlug), logoUrl: v.optional(v.pipe(v.nullable(teamLogoUrl), v.description("An HTTPS image URL for the logo of the team. null removes the logo."))) }),
  mcp: { tool: "update_team", title: "Update a team" },
  idempotent: true,
  oauthScope: "teams:write",
  report: output => `Updated the team ${output.team.name} (${output.team.slug}).`,
})

export const teamsArchive = defineConsoleOperation<{ archived: { id: string, name: string, slug: string } }>()({
  name: "teams.archive",
  kind: "write",
  description: "Move a team to Trash. Only owners may, and a personal team cannot go to Trash. Move any linked apps to Trash first with archive_app. The team keeps its members, invitations, API keys, and slug, and no member sees it or acts on it until an owner or admin restores it with restore_from_trash. Only a person who is signed in to the Console deletes it forever.",
  input: v.object({ team: teamInput }),
  mcp: { tool: "archive_team", title: "Move a team to Trash" },
  idempotent: true,
  oauthScope: "teams:write",
  report: output => `Moved the team ${output.archived.name} (${output.archived.slug}) to Trash.`,
})

export const teamsLeave = defineConsoleOperation<{ left: { id: string, name: string, slug: string } }>()({
  name: "teams.leave",
  kind: "destructive",
  description: "Leave a team. Any member may, except the last owner: make another member an owner first, or move the team to Trash. You lose access to its apps until someone invites you again. Pass confirm: true after the user agrees.",
  input: v.object({ team: teamInput, confirm: v.optional(confirmInput) }),
  mcp: { tool: "leave_team", title: "Leave a team" },
  idempotent: true,
  oauthScope: "teams:write",
  report: output => `Left the team ${output.left.name} (${output.left.slug}).`,
})

export const teamsOperations = [teamsList, teamsCreate, teamsUpdate, teamsArchive, teamsLeave] as const
