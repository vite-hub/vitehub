import { useDatabase } from "vite-hub/database"

import { listConsoleApiKeys, revokeConsoleApiKey } from "../../src/api-keys.ts"
import { listConsoleMcpConnections, revokeConsoleMcpConnection } from "../../src/mcp-connections.ts"
import { consoleTeamOf, consoleTeams, createApiKeyFor } from "../utils/console.ts"
import { answerOf, ConsoleOperationProblem } from "./context.ts"

import type { ConsoleOperationOutput } from "@vite-hub/internal/console-operations"
import type { ConsoleOperationGroup, ConsoleOperationIdentity } from "./context.ts"

export function consoleOperationOwner(identity: ConsoleOperationIdentity): string {
  if (!("key" in identity)) return identity.user.id
  const { accountWide, projectIds, user } = identity.key
  if (!accountWide || projectIds) throw new ConsoleOperationProblem(403, "CONSOLE_API_KEY_FORBIDDEN", "Only your session or an account-wide key from `vitehub login` manages API keys, MCP connections, and your account.", "Run `vitehub login`, or use the Console.")
  return user.id
}

export const keysHandlers: ConsoleOperationGroup<"keys" | "mcp-connections"> = {
  "keys.list": async ({ team }, { identity }) => {
    const userId = consoleOperationOwner(identity)
    const keys = await listConsoleApiKeys(useDatabase("default").db, userId)
    if (team === undefined) return { apiKeys: keys }
    const found = consoleTeamOf(await consoleTeams(userId), team)
    if (!found) throw new ConsoleOperationProblem(403, "CONSOLE_TEAM_REQUIRED", "Choose a team that you are a member of.")
    return { apiKeys: keys.filter(key => key.team.id === found.id) }
  },
  "keys.create": async ({ days, name, projectIds }, { identity, member }) => {
    const userId = consoleOperationOwner(identity)
    const { team: chosen } = await member()
    // SAFETY: `createApiKeyFor` answers with the `{ apiKey, key }` body that `keys.create` returns.
    return await answerOf(await createApiKeyFor(userId, chosen.id, { days, name, projectIds })) as ConsoleOperationOutput<"keys.create">
  },
  "keys.revoke": async ({ id }, { identity }) => {
    if (!await revokeConsoleApiKey(useDatabase("default").db, consoleOperationOwner(identity), id)) throw new ConsoleOperationProblem(404, "CONSOLE_API_KEY_NOT_FOUND", "There is no such API key.")
    return { revoked: id }
  },
  "mcp-connections.list": async (_input, { identity }) => ({ connections: await listConsoleMcpConnections(useDatabase("default").db, consoleOperationOwner(identity)) }),
  "mcp-connections.revoke": async ({ clientId }, { identity }) => {
    if (!await revokeConsoleMcpConnection(useDatabase("default").db, consoleOperationOwner(identity), clientId)) throw new ConsoleOperationProblem(404, "CONSOLE_MCP_CONNECTION_NOT_FOUND", "There is no such MCP connection.")
    return { revoked: clientId }
  },
}
