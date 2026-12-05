import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

/** The Console UI actions of app env values. Replace `"pending"` with `{ operation }` when the operation exists. */
export const appEnvUiActions: ConsoleUiActions = {
  "env-value-copy": { uiOnly: browser },
  "env-value-delete": "pending",
  "env-value-reveal": "pending",
  "env-value-set": "pending",
}
