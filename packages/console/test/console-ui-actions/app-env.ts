import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

export const appEnvUiActions: ConsoleUiActions = {
  "env-value-copy": { uiOnly: browser },
  "env-value-delete": { operation: "app-env.delete" },
  "env-value-reveal": { operation: "app-env.reveal" },
  "env-value-set": { operation: "app-env.set" },
}
