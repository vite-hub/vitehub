import { appSide, browser, signIn } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

export const browserUiActions: ConsoleUiActions = {
  "mcp-client-call": { uiOnly: appSide },
  "mcp-client-connect": { uiOnly: appSide },
  "mcp-client-disconnect": { uiOnly: appSide },
  "mcp-client-items": { uiOnly: appSide },
  "mcp-client-prompt": { uiOnly: appSide },
  "mcp-client-read": { uiOnly: appSide },
  "mcp-client-reconnect": { uiOnly: appSide },
  "sign-in-not-now": { uiOnly: signIn },
  "sign-out": { uiOnly: signIn },
  "signin-github": { uiOnly: signIn },
  "signin-passkey": { uiOnly: signIn },
  "signup-passkey": { uiOnly: signIn },
  "theme-select": { uiOnly: browser },
}
