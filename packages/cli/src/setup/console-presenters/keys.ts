import { dateFormat } from "../console-auth.ts"
import { table } from "../envelope.ts"
import { callConsole, write } from "./call.ts"

import type { ConsoleNamespaceDescriptions, ConsolePresenters } from "./call.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  keys: "List, create, and revoke the API keys of your account in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`.",
  "mcp-connections": "List and revoke the MCP connections of your account in the ViteHub Console. Each command matches a tool of the Console MCP. Needs `vitehub login`.",
}

const day = (at: number | null) => at === null ? "never" : dateFormat.format(new Date(at))

export const presenters: ConsolePresenters = {
  "keys.create": async (call) => {
    const result = await callConsole(call, "keys.create")
    const { apiKey, key } = result
    return write(call, result, `Made key ${apiKey.name} (${apiKey.id}) for team ${apiKey.team.name}. It expires on ${day(apiKey.expiresAt)}.\nThis is the only time that the key is shown. Keep it private:\n${key}\n`)
  },
  "keys.list": async (call) => {
    const { apiKeys } = await callConsole(call, "keys.list")
    return write(call, { apiKeys }, apiKeys.length
      ? `${table([["id", "name", "key", "team", "scope", "expires", "last used"], ...apiKeys.map(key => [key.id, key.name, `${key.start}...`, key.team.name, key.accountWide ? "account-wide" : key.projectIds ? `${key.projectIds.length} project${key.projectIds.length === 1 ? "" : "s"}` : "team", day(key.expiresAt), day(key.lastUsedAt)])])}\n`
      : "You have no API keys. Run `vitehub keys create <name>`.\n")
  },
  "keys.revoke": async (call) => {
    const result = await callConsole(call, "keys.revoke")
    return write(call, result, `Revoked key ${result.revoked}.\n`)
  },
  "mcp-connections.list": async (call) => {
    const { connections } = await callConsole(call, "mcp-connections.list")
    return write(call, { connections }, connections.length
      ? `${table([["client id", "name", "connected", "last used"], ...connections.map(connection => [connection.clientId, connection.name ?? "", day(connection.connectedAt), day(connection.lastUsedAt)])])}\n`
      : "No MCP client is connected to your account.\n")
  },
  "mcp-connections.revoke": async (call) => {
    const result = await callConsole(call, "mcp-connections.revoke")
    return write(call, result, `Disconnected MCP client ${result.revoked}.\n`)
  },
}
