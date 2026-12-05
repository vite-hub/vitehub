import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

export const appEnvUiActions: ConsoleUiActions = {
  "env-value-copy": { uiOnly: browser },
  "env-value-delete": "pending",
  "env-value-reveal": "pending",
  "env-value-set": "pending",
}
