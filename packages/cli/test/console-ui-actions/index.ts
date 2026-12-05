import { accessUiActions } from "./access.ts"
import { accountUiActions } from "./account.ts"
import { appEnvUiActions } from "./app-env.ts"
import { appsUiActions } from "./apps.ts"
import { browserUiActions } from "./browser.ts"
import { keysUiActions } from "./keys.ts"
import { membersUiActions } from "./members.ts"
import { teamsUiActions } from "./teams.ts"

import type { ConsoleUiActions } from "./types.ts"

export type { ConsoleUiAction } from "./types.ts"

/** Every action of the Console UI, with the operation that does it, the reason that it has none, or `pending`. */
export const consoleUiActions: ConsoleUiActions = {
  ...accountUiActions,
  ...appsUiActions,
  ...teamsUiActions,
  ...membersUiActions,
  ...keysUiActions,
  ...appEnvUiActions,
  ...accessUiActions,
  ...browserUiActions,
}
