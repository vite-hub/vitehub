import type { ConsoleUiActions } from "./types.ts"

/** The Console UI actions of API keys and MCP connections. Replace `"pending"` with `{ operation }` when the operation exists. */
export const keysUiActions: ConsoleUiActions = {
  "api-key-create": "pending",
  "api-key-revoke": "pending",
  "mcp-connection-revoke": "pending",
}
