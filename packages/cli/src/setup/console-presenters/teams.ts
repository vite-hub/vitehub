import { table } from "../envelope.ts"
import { callConsole, write } from "./call.ts"

import type { ConsoleNamespaceDescriptions, ConsolePresenters } from "./call.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  teams: "Show the team of your ViteHub Console key. Needs `vitehub login`.",
}

export const presenters: ConsolePresenters = {
  "teams.list": async (call) => {
    const { teams } = await callConsole(call, "teams.list")
    return write(call, { teams }, teams.length
      ? `${table([["id", "name", "slug", "roles", "default"], ...teams.map(team => [team.id, team.name, team.slug, team.roles.join(","), team.default ? "yes" : ""])])}\n`
      : "You are not a member of a team. Open the Console to make one.\n")
  },
}
