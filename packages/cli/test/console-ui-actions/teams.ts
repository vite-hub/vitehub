import type { ConsoleUiActions } from "./types.ts"

export const teamsUiActions: ConsoleUiActions = {
  "team-create": { operation: "teams.create" },
  "team-leave": { operation: "teams.leave" },
  "team-rename": { operation: "teams.update" },
  "team-switch": { uiOnly: "Every tool takes team, and the default team is the one that you opened last in the Console, so a CLI call or an MCP call needs no switch." },
}
