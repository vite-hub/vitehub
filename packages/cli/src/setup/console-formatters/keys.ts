import { dateFormat } from "../console-auth.ts"
import { table } from "../envelope.ts"

import type { ConsoleFormatters, ConsoleNamespaceDescriptions } from "./formatter.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  keys: "List, create, and revoke the API keys of your account in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`.",
  "mcp-connections": "List and revoke the MCP connections of your account in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`.",
}

const day = (at: number | null) => at === null ? "never" : dateFormat.format(new Date(at))

export const formatters: ConsoleFormatters = {
  "keys.create": ({ apiKey, key }) => `Made key ${apiKey.name} (${apiKey.id}) for team ${apiKey.team.name}. It expires on ${day(apiKey.expiresAt)}.\nThis is the only time that the key is shown. Keep it private:\n${key}`,
  "keys.list": ({ apiKeys }) => apiKeys.length
    ? table([["id", "name", "key", "team", "scope", "expires", "last used"], ...apiKeys.map(key => [key.id, key.name, `${key.start}...`, key.team.name, key.accountWide ? "account-wide" : key.projectIds ? `${key.projectIds.length} project${key.projectIds.length === 1 ? "" : "s"}` : "team", day(key.expiresAt), day(key.lastUsedAt)])])
    : "You have no API keys. Run `vitehub keys create <name>`.",
  "keys.revoke": result => `Revoked key ${result.revoked}.`,
  "mcp-connections.list": ({ connections }) => connections.length
    ? table([["client id", "name", "connected", "last used"], ...connections.map(connection => [connection.clientId, connection.name ?? "", day(connection.connectedAt), day(connection.lastUsedAt)])])
    : "No MCP client is connected to your account.",
  "mcp-connections.revoke": result => `Disconnected MCP client ${result.revoked}.`,
}
