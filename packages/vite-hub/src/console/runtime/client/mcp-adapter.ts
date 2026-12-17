import { consoleMcpAccount, requestConsoleMcp } from "./mcp-client"

import type { McpClientAdapter } from "is-mcp-ok/console"
import type { ConsoleMcpConnection, ConsoleMcpOverview } from "../mcp-client"

export { McpClient, type McpCatalogEntry } from "is-mcp-ok/console"

/** Use the signed-in Console account and keep session and grant details in the host. */
export function consoleMcpAdapter(overview: ConsoleMcpOverview, update: (connection: ConsoleMcpConnection) => void, reload: () => void): McpClientAdapter {
  async function request<Operation extends "mcp-client.items" | "mcp-client.call" | "mcp-client.prompt" | "mcp-client.read">(operation: Operation, input: Record<string, unknown>, signal: AbortSignal) {
    try {
      const { connection, ...response } = await requestConsoleMcp(operation, input, signal)
      signal.throwIfAborted()
      update(connection)
      return response
    }
    catch (error) {
      if (!signal.aborted) reload()
      throw error
    }
  }

  return {
    connections: overview.connections.map((connection) => {
      const { id, identity, label, server, status, url } = connection
      return { id, identity, label, secondary: consoleMcpAccount(connection).secondary, server, status, url }
    }),
    servers: overview.servers,
    list: async (input, signal) => (await request("mcp-client.items", input, signal)).items,
    call: (input, signal) => request("mcp-client.call", input, signal),
    prompt: (input, signal) => request("mcp-client.prompt", input, signal),
    read: (input, signal) => request("mcp-client.read", input, signal),
  }
}
