import type { ConsoleUiActions } from "./types.ts"

export const teamsUiActions: ConsoleUiActions = {
  "team-archive": { operation: "teams.archive" },
  "team-create": { operation: "teams.create" },
  "team-leave": { operation: "teams.leave" },
  "team-logo": { operation: "teams.update" },
  "team-rename": { operation: "teams.update" },
  "team-switch": { uiOnly: "Each MCP tool accepts a team argument and defaults to the team last opened in the Console; each CLI command accepts `--team` and defaults to the key's team, so neither surface needs a switch." },
}
