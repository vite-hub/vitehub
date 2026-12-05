import { appSide, browser, signIn } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

/** The Console UI actions of the browser only: sign-in, theme, and the MCP client of the app. They have no account operation. */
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
