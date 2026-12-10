import { browser, consoleMcpClient, signIn } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

export const browserUiActions: ConsoleUiActions = {
  "mcp-client-call": { uiOnly: consoleMcpClient },
  "mcp-client-connect": { uiOnly: consoleMcpClient },
  "mcp-client-disconnect": { uiOnly: consoleMcpClient },
  "mcp-client-items": { uiOnly: consoleMcpClient },
  "mcp-client-prompt": { uiOnly: consoleMcpClient },
  "mcp-client-read": { uiOnly: consoleMcpClient },
  "mcp-client-reconnect": { uiOnly: consoleMcpClient },
  "sign-in-not-now": { uiOnly: signIn },
  "sign-out": { uiOnly: signIn },
  "signin-github": { uiOnly: signIn },
  "signin-passkey": { uiOnly: signIn },
  "signup-passkey": { uiOnly: signIn },
  "theme-select": { uiOnly: browser },
}
