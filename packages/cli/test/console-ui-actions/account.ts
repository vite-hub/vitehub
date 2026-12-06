import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

const webAuthn = "It needs a passkey ceremony of the browser (WebAuthn), and removing a sign-in method needs the signed-in browser session, so a key cannot lock the person out."

export const accountUiActions: ConsoleUiActions = {
  "account-page-open": { uiOnly: browser },
  "account-rename": { operation: "account.update" },
  "github-link": { uiOnly: "It needs the OAuth redirect of GitHub in the browser." },
  "passkey-add": { uiOnly: webAuthn },
  "passkey-remove": { uiOnly: webAuthn },
}
