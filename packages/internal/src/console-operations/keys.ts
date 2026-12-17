import * as v from "valibot"

import { confirmInput, defineConsoleOperation, teamInput } from "./define.ts"

/** An API key of the person, as the Console lists it. It never holds the key. */
export interface ConsoleApiKey {
  id: string
  name: string
  /** The prefix and the first characters of the key, such as `vhk_Ab3x`. */
  start: string
  team: { id: string, name: string }
  /** The projects that the key may open, or `null` for every project of the team. */
  projectIds: string[] | null
  /** `true` for a key from `vitehub login`, which acts in every team of the person. Then `team` is its default team. */
  accountWide: boolean
  createdAt: number
  expiresAt: number
  lastUsedAt: number | null
}

/** An MCP client that the person connected to the ViteHub MCP. */
export interface ConsoleMcpConnection {
  clientId: string
  /** The name that the client gave when it registered. */
  name: string | null
  connectedAt: number | null
  lastUsedAt: number | null
}

const accountOnly = "Only the person's own session, or an account-wide CLI key from `vitehub login`, may manage keys and connections: a key that you made in the Console or in a team cannot."

export const keysList = defineConsoleOperation<{ apiKeys: ConsoleApiKey[] }>()({
  name: "keys.list",
  kind: "read",
  description: `List your API keys, the newest first, without their secrets: id, name, start of the key, team, projects, whether it is account-wide, and when it was made, expires, and was last used. Pass team to list only the keys of one team. ${accountOnly}`,
  input: v.object({ team: v.optional(v.pipe(v.string(), v.description("The id or slug of a team from list_teams. Without it, the answer has the keys of every team."))) }),
  mcp: { tool: "list_api_keys", title: "List API keys" },
  idempotent: true,
})

export const keysCreate = defineConsoleOperation<{ apiKey: ConsoleApiKey, key: string }>()({
  name: "keys.create",
  kind: "destructive",
  description: `Make an API key for a team that you are a member of. The answer holds the secret key once: tell the person to keep it, and never write it in a file or a log. The key acts only on this team, as you, with your roles, on the projects that you list or on every project of the team. It needs confirm: true because the answer hands a secret to the caller: ask the user first. ${accountOnly}`,
  input: v.object({
    team: teamInput,
    name: v.pipe(v.string(), v.maxLength(100), v.description("A name to tell the key apart, such as CI")),
    projectIds: v.optional(v.pipe(v.array(v.string()), v.minLength(1), v.description("One or more ids of projects of the team that the key may open. Omit this field to open every project of the team."))),
    days: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(365), v.description("Days until the key expires, from 1 to 365. The default is 90."))),
    confirm: v.optional(confirmInput),
  }),
  mcp: { tool: "create_api_key", title: "Create an API key" },
  cli: { positional: ["name"] },
  oauthScope: "keys:write",
  report: output => `Created the API key ${output.apiKey.name}. Copy the key now: the Console shows it only once.`,
})

export const keysRevoke = defineConsoleOperation<{ revoked: string }>()({
  name: "keys.revoke",
  kind: "destructive",
  description: `Revoke one of your API keys: it stops working at once, and a revoked key cannot come back. Take the id from list_api_keys. ${accountOnly}`,
  input: v.object({ id: v.pipe(v.string(), v.description("The key id from list_api_keys")), confirm: v.optional(confirmInput) }),
  mcp: { tool: "revoke_api_key", title: "Revoke an API key" },
  idempotent: true,
  cli: { positional: ["id"] },
  oauthScope: "keys:write",
  report: output => `Revoked the API key ${output.revoked}.`,
})

export const mcpConnectionsList = defineConsoleOperation<{ connections: ConsoleMcpConnection[] }>()({
  name: "mcp-connections.list",
  kind: "read",
  description: `List the MCP clients that you connected to the ViteHub MCP, the most recent first, with the client id, name, and when each connected and was last used. ${accountOnly}`,
  input: v.object({}),
  mcp: { tool: "list_mcp_connections", title: "List MCP connections" },
  idempotent: true,
})

export const mcpConnectionsRevoke = defineConsoleOperation<{ revoked: string }>()({
  name: "mcp-connections.revoke",
  kind: "destructive",
  description: `Disconnect an MCP client: its access tokens stop working at once and it must ask you to approve again. This also ends the access of the client that makes this call, when it is that client. Take the clientId from list_mcp_connections. ${accountOnly}`,
  input: v.object({ clientId: v.pipe(v.string(), v.description("The client id from list_mcp_connections")), confirm: v.optional(confirmInput) }),
  mcp: { tool: "revoke_mcp_connection", title: "Revoke an MCP connection" },
  idempotent: true,
  cli: { positional: ["clientId"] },
  oauthScope: "keys:write",
  report: output => `Revoked the MCP connection ${output.revoked}.`,
})

export const keysOperations = [keysList, keysCreate, keysRevoke, mcpConnectionsList, mcpConnectionsRevoke] as const
