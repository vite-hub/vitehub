import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

export const accountUiActions: ConsoleUiActions = {
  "account-page-open": { uiOnly: browser },
  "account-rename": "pending",
  "github-link": "pending",
  "passkey-add": "pending",
  "passkey-remove": "pending",
}
