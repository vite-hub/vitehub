import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

/** The Console UI actions of the account. Replace `"pending"` with `{ operation }` when the operation exists. */
export const accountUiActions: ConsoleUiActions = {
  "account-page-open": { uiOnly: browser },
  "account-rename": "pending",
  "github-link": "pending",
  "passkey-add": "pending",
  "passkey-remove": "pending",
}
