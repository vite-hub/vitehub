import { table } from "../envelope.ts"

import type { ConsoleFormatters, ConsoleNamespaceDescriptions } from "./formatter.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  teams: "List, create, update, archive, and leave your teams in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`.",
}

export const formatters: ConsoleFormatters = {
  "teams.archive": ({ archived }) => `Moved team ${archived.name} (${archived.slug}) to Trash. Run \`vitehub trash restore team ${archived.id}\` to restore it.`,
  "teams.list": ({ teams }) => teams.length
    ? table([["id", "name", "slug", "roles", "default"], ...teams.map(team => [team.id, team.name, team.slug, team.roles.join(","), team.default ? "yes" : ""])])
    : "You are not a member of a team. Open the Console to make one.",
  "teams.create": ({ team }) => `Created team ${team.name} (${team.slug}, id ${team.id}). You are its owner. Pass --team ${team.slug} to act on it.`,
  "teams.leave": ({ left }) => `You left team ${left.name} (${left.slug}).`,
  "teams.update": ({ team }) => `Updated team ${team.name} (${team.slug}).${team.logo ? ` Logo: ${team.logo}` : ""}`,
}
