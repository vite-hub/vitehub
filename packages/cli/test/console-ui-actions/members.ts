import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

export const membersUiActions: ConsoleUiActions = {
  "invitation-accept": { operation: "invitations.accept" },
  "invitation-cancel": { operation: "invitations.cancel" },
  "invitation-copy-link": { uiOnly: browser },
  "member-invite": { operation: "invitations.create" },
  "member-remove": { operation: "members.remove" },
}
