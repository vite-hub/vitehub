import { failure, ok } from "./context.ts"

import type { FakeGroup } from "./context.ts"

interface FakeKey { id: string, name: string, start: string, team: { id: string, name: string }, projectIds: string[] | null, accountWide: boolean, createdAt: number, expiresAt: number, lastUsedAt: number | null }
interface FakeConnection { clientId: string, name: string | null, connectedAt: number | null, lastUsedAt: number | null }

const day = 86_400_000

export function fakeKeys(): FakeGroup<{ apiKeys: FakeKey[], connections: FakeConnection[] }> {
  const state = {
    apiKeys: [{ accountWide: true, createdAt: 1_700_000_000_000, expiresAt: 1_700_000_000_000 + 90 * day, id: "key-1", lastUsedAt: 1_700_000_100_000, name: "vitehub CLI", projectIds: null, start: "vhk_AAAA", team: { id: "t1", name: "Acme" } }] as FakeKey[],
    connections: [{ clientId: "client-1", connectedAt: 1_700_000_000_000, lastUsedAt: null, name: "Example client" }] as FakeConnection[],
  }
  return {
    handlers: {
      "keys.list": ({ body }) => ok({ apiKeys: typeof body.team === "string" ? state.apiKeys.filter(key => key.team.id === body.team) : state.apiKeys }),
      "keys.create": ({ body, team }) => {
        if (body.confirm !== true) return failure(409, "CONSOLE_OPERATION_UNCONFIRMED", "Pass confirm: true.")
        const apiKey: FakeKey = { accountWide: false, createdAt: 1_700_000_200_000, expiresAt: 1_700_000_200_000 + Number(body.days ?? 90) * day, id: `key-${state.apiKeys.length + 1}`, lastUsedAt: null, name: String(body.name), projectIds: null, start: "vhk_BBBB", team }
        state.apiKeys.unshift(apiKey)
        return ok({ apiKey, key: `vhk_${"N".repeat(43)}` }, 201)
      },
      "keys.revoke": ({ body }) => {
        const index = state.apiKeys.findIndex(key => key.id === body.id)
        if (index < 0) return failure(404, "CONSOLE_API_KEY_NOT_FOUND", "There is no such API key.")
        state.apiKeys.splice(index, 1)
        return ok({ revoked: body.id })
      },
      "mcp-connections.list": () => ok({ connections: state.connections }),
      "mcp-connections.revoke": ({ body }) => {
        const index = state.connections.findIndex(connection => connection.clientId === body.clientId)
        if (index < 0) return failure(404, "CONSOLE_MCP_CONNECTION_NOT_FOUND", "There is no such MCP connection.")
        state.connections.splice(index, 1)
        return ok({ revoked: body.clientId })
      },
    },
    state,
  }
}
