import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

/** The Console UI actions of members and invitations. Replace `"pending"` with `{ operation }` when the operation exists. */
export const membersUiActions: ConsoleUiActions = {
  "invitation-accept": "pending",
  "invitation-cancel": "pending",
  "invitation-copy-link": { uiOnly: browser },
  "member-invite": "pending",
  "member-remove": "pending",
}
