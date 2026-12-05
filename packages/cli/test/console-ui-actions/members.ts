import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

export const membersUiActions: ConsoleUiActions = {
  "invitation-accept": "pending",
  "invitation-cancel": "pending",
  "invitation-copy-link": { uiOnly: browser },
  "member-invite": "pending",
  "member-remove": "pending",
}
