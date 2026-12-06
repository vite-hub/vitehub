import { consoleOperationTeams } from "./context.ts"

import type { ConsoleOperationGroup } from "./context.ts"

export const teamsHandlers: ConsoleOperationGroup<"teams"> = {
  "teams.list": async (_input, { identity }) => ({ teams: await consoleOperationTeams(identity) }),
}
