import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

export const accountUiActions: ConsoleUiActions = {
  "account-page-open": { uiOnly: browser },
  "account-rename": { operation: "account.update" },
  "github-link": { uiOnly: "It needs the OAuth redirect of GitHub in the browser." },
  "passkey-add": { uiOnly: "It needs a WebAuthn ceremony in the browser to register a passkey." },
  "passkey-remove": { uiOnly: "Removing a sign-in method needs the signed-in browser session, so an API key cannot lock the person out." },
}
