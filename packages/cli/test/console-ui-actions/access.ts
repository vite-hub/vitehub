import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

/** The Console UI actions of site access and comments access. Replace `"pending"` with `{ operation }` when the operation exists. */
export const accessUiActions: ConsoleUiActions = {
  "comments-invite-guest": "pending",
  "comments-open-page": { uiOnly: browser },
  "comments-revoke-access": "pending",
  "comments-revoke-invite": "pending",
  "site-copy-invite": { uiOnly: browser },
  "site-invite-guest": "pending",
  "site-open": { uiOnly: browser },
  "site-open-as-app": { uiOnly: browser },
  "site-phone-link": "pending",
  "site-revoke-invite": "pending",
  "site-revoke-session": "pending",
  "site-token-visit": { uiOnly: browser },
}
