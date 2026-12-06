import { table } from "../envelope.ts"
import { callConsole, write } from "./call.ts"

import type { ConsoleNamespaceDescriptions, ConsolePresenters } from "./call.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  teams: "List, create, update, delete, and leave your teams in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`.",
}

export const presenters: ConsolePresenters = {
  "teams.list": async (call) => {
    const { teams } = await callConsole(call, "teams.list")
    return write(call, { teams }, teams.length
      ? `${table([["id", "name", "slug", "roles", "default"], ...teams.map(team => [team.id, team.name, team.slug, team.roles.join(","), team.default ? "yes" : ""])])}\n`
      : "You are not a member of a team. Open the Console to make one.\n")
  },
  "teams.create": async (call) => {
    const { team } = await callConsole(call, "teams.create")
    return write(call, { team }, `Created team ${team.name} (${team.slug}, id ${team.id}). You are its owner. Pass --team ${team.slug} to act on it.\n`)
  },
  "teams.delete": async (call) => {
    const { deleted } = await callConsole(call, "teams.delete")
    return write(call, { deleted }, `Deleted team ${deleted.name} (${deleted.slug}).\n`)
  },
  "teams.leave": async (call) => {
    const { left } = await callConsole(call, "teams.leave")
    return write(call, { left }, `You left team ${left.name} (${left.slug}).\n`)
  },
  "teams.update": async (call) => {
    const { team } = await callConsole(call, "teams.update")
    return write(call, { team }, `Updated team ${team.name} (${team.slug}).${team.logo ? ` Logo: ${team.logo}` : ""}\n`)
  },
}
