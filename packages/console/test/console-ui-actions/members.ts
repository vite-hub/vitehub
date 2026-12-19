import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

export const membersUiActions: ConsoleUiActions = {
  "invitation-accept": { operation: "invitations.accept" },
  "invitation-cancel": { operation: "invitations.cancel" },
  "invitation-copy-link": { uiOnly: browser },
  "invitation-resend": { operation: "invitations.resend" },
  "member-access": { operation: "members.update" },
  "member-invite": { operation: "invitations.create" },
  "member-invite-access": { operation: "invitations.create" },
  "member-sections-list": { operation: "apps.check" },
  "member-remove": { operation: "members.remove" },
  "member-role": { operation: "members.update" },
}
