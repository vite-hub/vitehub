import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

export const accessUiActions: ConsoleUiActions = {
  "comments-invite-guest": { operation: "access.comments-invite" },
  "comments-open-page": { uiOnly: browser },
  "comments-revoke-access": { operation: "access.comments-revoke-access" },
  "comments-revoke-invite": { operation: "access.comments-revoke-invite" },
  "site-copy-invite": { uiOnly: browser },
  "site-invite-guest": { operation: "access.site-invite" },
  "site-open": { uiOnly: browser },
  "site-open-as-app": { uiOnly: browser },
  "site-phone-link": { operation: "access.site-phone-link" },
  "site-revoke-invite": { operation: "access.site-revoke-invite" },
  "site-revoke-session": { operation: "access.site-revoke-session" },
  "site-token-visit": { uiOnly: browser },
}
