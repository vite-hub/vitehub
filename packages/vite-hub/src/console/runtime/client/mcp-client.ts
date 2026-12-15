import { requestConsoleOperation } from "./request"

import type { ConsoleMcpAuth, ConsoleMcpConnection, ConsoleMcpResults, ConsoleMcpStatus } from "../mcp-client"

/**
 * Call one operation of the MCP client. The Console server, such as console.vitehub.dev, runs the MCP client for the
 * person who signed in, so the calls go to `/api/mcp-client` on that server, whatever project is open.
 */
export async function requestConsoleMcp<Operation extends keyof ConsoleMcpResults>(operation: Operation, input: Record<string, unknown> = {}, signal?: AbortSignal): Promise<ConsoleMcpResults[Operation]> {
  // SAFETY: The server operation of this name returns this shape. @vite-hub/console answers with these types.
  return await requestConsoleOperation(operation, input, { account: true, path: "/api/mcp-client", ...(signal ? { signal } : {}) }) as ConsoleMcpResults[Operation]
}

/** Status words and colors. The word always comes with the color, so the status never depends on color alone. */
export const consoleMcpStatus: Readonly<Record<ConsoleMcpStatus, { color: "error" | "info" | "success" | "warning", label: string }>> = {
  "authorizing": { color: "info", label: "Signing in" },
  "connected": { color: "success", label: "Connected" },
  "failed": { color: "error", label: "Failed" },
  "signed-out": { color: "warning", label: "Signed out" },
}

export const consoleMcpAuthLabels: Readonly<Record<ConsoleMcpAuth, string>> = {
  bearer: "Token",
  console: "Console session",
  none: "No sign-in",
  oauth: "OAuth",
}

/** The account to show for a connection: who the server knows it as, then how it signs in. */
export function consoleMcpAccount(connection: ConsoleMcpConnection): { primary: string, secondary?: string } {
  const identity = connection.identity
  if (identity?.name || identity?.email) {
    return { primary: identity.name ?? identity.email!, ...(identity.name && identity.email ? { secondary: identity.email } : {}) }
  }
  if (connection.auth === "bearer") return { primary: connection.label, secondary: `Token ••••${connection.grant?.hint ?? ""}` }
  if (identity?.subject) return { primary: connection.label, secondary: `Subject ${identity.subject}` }
  return { primary: connection.label, ...(connection.auth === "none" || connection.auth === "console" ? { secondary: consoleMcpAuthLabels[connection.auth] } : {}) }
}

/** A host and path without the scheme, such as `example.com/mcp`. */
export function consoleMcpEndpoint(url: string): string {
  const parsed = new URL(url)
  return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`
}
