import { defineOperation } from "@vite-hub/internal/operations"
import { resolvePublicUrl } from "@vite-hub/runtime"
import * as v from "valibot"

import { isConnectionError } from "./errors.ts"
import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import { errorStatus } from "./internal/http-routes.ts"
import { CONNECTIONS_ROUTE } from "./route.ts"
import { connectionNameSchema } from "./types.ts"

import type { AnyOperation, OperationApp, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { ConnectionInspection, ConnectionStatus } from "./types.ts"

/** One row of the Console Connections list. Times are milliseconds since the epoch. */
export interface ConnectionsConsoleItem {
  id: string
  account?: string
  connectedAt?: number
  credential: ConnectionInspection["credential"]
  expiresAt?: number
  keyError?: ConnectionInspection["keyError"]
  /** Declared scopes that the grant lacks. */
  missingScopes: string[]
  name: string
  provider: string
  refreshedAt?: number
  status: ConnectionStatus
}

const operationRpcPath = "/_vitehub/rpc"

function callbackUrl(request: OperationApp["request"]): string {
  const origin = request ? resolvePublicUrl({ request }) : undefined
  if (!request || !origin) throw connectionsErrorDiagnostics.CONNECTIONS_ORIGIN_REJECTED({ problem: "origin" })
  const { pathname } = new URL(request.url)
  const base = pathname.endsWith(operationRpcPath) ? pathname.slice(0, -operationRpcPath.length) : ""
  return `${new URL(origin).origin}${base}${CONNECTIONS_ROUTE}/callback`
}

async function runtime() {
  return (await import("./runtime/state.ts")).getConnectionsRuntime()
}

function manager(context: OperationApp): string {
  return `user:${context.user?.id ?? "local"}`
}

async function withStatus<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  }
  catch (error) {
    if (isConnectionError(error)) throw Object.assign(error, { status: errorStatus(error) })
    throw error
  }
}

function time(value: Date | undefined): number | undefined {
  return value?.getTime()
}

function item(connection: ConnectionInspection): ConnectionsConsoleItem {
  const account = connection.account?.email ?? (connection.account?.handle ? `@${connection.account.handle}` : connection.account?.id)
  return {
    id: connection.name,
    ...(account ? { account } : {}),
    ...(connection.connectedAt ? { connectedAt: time(connection.connectedAt) } : {}),
    credential: connection.credential,
    ...(connection.expiresAt ? { expiresAt: time(connection.expiresAt) } : {}),
    ...(connection.keyError ? { keyError: connection.keyError } : {}),
    missingScopes: connection.scopes.missing,
    name: connection.name,
    provider: connection.provider,
    ...(connection.refreshedAt ? { refreshedAt: time(connection.refreshedAt) } : {}),
    status: connection.status,
  }
}

function defineConnectionsOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, run: (input, context) => withStatus(async () => await definition.run(input, context)), section: "connections" })
}

const name = v.pipe(connectionNameSchema, v.description("The Connection name, such as github or portal:acme."))

const list = defineConnectionsOperation<Record<string, never>, ConnectionsConsoleItem[]>({
  description: "List the Connections of the app with their status and account.",
  input: v.object({}),
  kind: "read",
  mcp: { catalog: true },
  name: "connections.list",
  run: async () => (await (await runtime()).list()).map(item),
  user: false,
})

const connect = defineConnectionsOperation<{ name: string }, { expiresAt: string, url: string }>({
  description: "Start the OAuth sign-in of a Connection. Open the returned provider URL in a browser; the app's callback stores the grant. This call reuses a usable pending link. If it times out, call connections.pending-sign-in first to recover the link without another approval.",
  input: v.object({ name }),
  kind: "write",
  mcp: { catalog: true },
  name: "connections.connect",
  run: async (input, ctx) => {
    const { expiresAt, url } = await (await runtime()).authorize({
      actor: manager(ctx.app),
      name: input.name,
      redirectUri: callbackUrl(ctx.app.request),
      via: "console",
    })
    return { expiresAt, url }
  },
  report: (_output, input) => `Started the sign-in of the Connection ${input.name}. Open the URL to finish it.`,
})

const pendingSignIn = defineConnectionsOperation<{ name: string }, { expiresAt: string, url: string } | null>({
  description: "Recover your usable pending OAuth sign-in link for a Connection after connections.connect times out. Returns null when there is no usable link. Never starts a new sign-in.",
  input: v.object({ name }),
  kind: "read",
  mcp: { catalog: true },
  name: "connections.pending-sign-in",
  run: async (input, ctx) => {
    if (!ctx.app.user) return null
    const pending = await (await runtime()).pendingSignIn({ actor: manager(ctx.app), name: input.name, redirectUri: callbackUrl(ctx.app.request) })
    return pending ? { expiresAt: pending.expiresAt, url: pending.url } : null
  },
})

const revoke = defineConnectionsOperation<{ name: string }, ConnectionsConsoleItem>({
  description: "Revoke the grant of a Connection at the provider and delete it from the app. Calls fail until someone connects it again.",
  input: v.object({ name }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "connections.revoke",
  run: async (input, ctx) => item(await (await runtime()).revoke({ actor: manager(ctx.app), name: input.name })),
  report: (_output, input) => `Revoked the Connection ${input.name}.`,
})

/** The `connections.*` operations that the Console and MCP run. */
export const connectionsOperations: readonly AnyOperation[] = [list, connect, pendingSignIn, revoke]
