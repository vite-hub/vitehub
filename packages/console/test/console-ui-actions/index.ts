import { accessUiActions } from "./access.ts"
import { accountUiActions } from "./account.ts"
import { appEnvUiActions } from "./app-env.ts"
import { appsUiActions } from "./apps.ts"
import { browserUiActions } from "./browser.ts"
import { keysUiActions } from "./keys.ts"
import { membersUiActions } from "./members.ts"
import { teamsUiActions } from "./teams.ts"
import { trashUiActions } from "./trash.ts"

import type { ConsoleUiActions } from "./types.ts"

export type { ConsoleUiAction } from "./types.ts"

export const consoleUiActions: ConsoleUiActions = {
  ...accountUiActions,
  ...appsUiActions,
  ...teamsUiActions,
  ...membersUiActions,
  ...keysUiActions,
  ...appEnvUiActions,
  ...accessUiActions,
  ...trashUiActions,
  ...browserUiActions,
}
