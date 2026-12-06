import type { ConsoleUiActions } from "./types.ts"

export const keysUiActions: ConsoleUiActions = {
  "api-key-create": { operation: "keys.create" },
  "api-key-revoke": { operation: "keys.revoke" },
  "mcp-connection-revoke": { operation: "mcp-connections.revoke" },
}
