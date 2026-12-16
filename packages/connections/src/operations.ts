import { defineOperation } from "@vite-hub/internal/operations"
import { resolvePublicUrl } from "@vite-hub/runtime"
import * as v from "valibot"

import { isConnectionError } from "./errors.ts"
import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import { errorStatus } from "./internal/http-routes.ts"
import { CONNECTIONS_ROUTE } from "./route.ts"
import { connectionNameSchema } from "./types.ts"

import type { AnyOperation, OperationContext, OperationDefinition } from "@vite-hub/internal/operations"
import type { ConnectionInspection, ConnectionStatus } from "./types.ts"

/** One row of the Console Connections list. Times are milliseconds since the epoch. */
export interface ConnectionsConsoleItem {
  id: string
  account?: string
  connectedAt?: number
  credential: ConnectionInspection["credential"]
  credentialLabel?: string
  expiresAt?: number
  keyError?: ConnectionInspection["keyError"]
  /** Declared scopes that the grant lacks. */
  missingScopes: string[]
  name: string
  provider: string
  refreshedAt?: number
  setupCommand?: string
  status: ConnectionStatus
}

const operationRpcPath = "/_vitehub/rpc"

function callbackUrl(request: OperationContext["request"]): string {
  const origin = request ? resolvePublicUrl({ request }) : undefined
  if (!request || !origin) throw connectionsErrorDiagnostics.CONNECTIONS_ORIGIN_REJECTED({ problem: "origin" })
  const { pathname } = new URL(request.url)
  const base = pathname.endsWith(operationRpcPath) ? pathname.slice(0, -operationRpcPath.length) : ""
  return `${new URL(origin).origin}${base}${CONNECTIONS_ROUTE}/callback`
}

async function runtime() {
  return (await import("./runtime/state.ts")).getConnectionsRuntime()
}

function manager(context: OperationContext): string {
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

const credentialLabels = new Map<ConnectionInspection["credential"], string>([
  ["api-key", "API key"],
  ["app-password", "App password"],
  ["chatgpt", "ChatGPT"],
  ["federated", "Signed by the host"],
  ["oauth2", "OAuth 2.0"],
])

function setupCommand(connection: ConnectionInspection): string {
  const name = `'${connection.name.replaceAll("'", `'"'"'`)}'`
  if (connection.credential === "chatgpt") return `vitehub connections connect ${name}`
  const variable = connection.credential === "app-password" ? "$APP_PASSWORD" : "$KEY"
  return `printf %s "${variable}" | vitehub connections set-key ${name}`
}

function item(connection: ConnectionInspection): ConnectionsConsoleItem {
  const { account: identity, credential, status } = connection
  const account = identity?.email?.trim() || (identity?.handle ? `@${identity.handle}` : identity?.id)
  const needsSetup = status === "disconnected" || status === "revoked"
  const credentialLabel = connection.keySource === "fallback" ? "Fallback API key" : credentialLabels.get(credential)
  return {
    id: connection.name,
    ...(account ? { account } : {}),
    ...(!account || credential === "federated" ? { credentialLabel: needsSetup && credential === "oauth2" ? "—" : credentialLabel } : {}),
    ...(connection.connectedAt ? { connectedAt: time(connection.connectedAt) } : {}),
    credential,
    ...(connection.expiresAt ? { expiresAt: time(connection.expiresAt) } : {}),
    ...(connection.keyError ? { keyError: connection.keyError } : {}),
    missingScopes: connection.scopes.missing,
    name: connection.name,
    provider: connection.provider,
    ...(connection.refreshedAt ? { refreshedAt: time(connection.refreshedAt) } : {}),
    ...(needsSetup && credential !== "oauth2" ? { setupCommand: setupCommand(connection) } : {}),
    status,
  }
}

function defineConnectionsOperation<Input, Output>(definition: Omit<OperationDefinition<Input, Output>, "section">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, run: (input, context) => withStatus(async () => await definition.run(input, context)), section: "connections" })
}

const name = v.pipe(connectionNameSchema, v.description("The Connection name, such as github or portal:acme."))

const list = defineConnectionsOperation<Record<string, never>, ConnectionsConsoleItem[]>({
  description: "List the Connections of the app with their status and account.",
  input: v.object({}),
  kind: "read",
  name: "connections.list",
  run: async () => (await (await runtime()).list()).map(item),
  user: false,
})

const connect = defineConnectionsOperation<{ name: string }, { expiresAt: string, url: string }>({
  description: "Start the OAuth sign-in of a Connection. Open the returned provider URL in a browser; the app's callback stores the grant. This call reuses a usable pending link. If it times out, call connections.pending-sign-in first to recover the link without another approval.",
  input: v.object({ name }),
  kind: "write",
  mcp: { title: "Connect a Connection" },
  name: "connections.connect",
  run: async (input, context) => {
    const { expiresAt, url } = await (await runtime()).authorize({
      actor: manager(context),
      name: input.name,
      redirectUri: callbackUrl(context.request),
      via: "console",
    })
    return { expiresAt, url }
  },
})

const pendingSignIn = defineConnectionsOperation<{ name: string }, { expiresAt: string, url: string } | null>({
  description: "Recover your usable pending OAuth sign-in link for a Connection after connections.connect times out. Returns null when there is no usable link. Never starts a new sign-in.",
  input: v.object({ name }),
  kind: "read",
  name: "connections.pending-sign-in",
  run: async (input, context) => {
    if (!context.user) return null
    const pending = await (await runtime()).pendingSignIn({ actor: manager(context), name: input.name, redirectUri: callbackUrl(context.request) })
    return pending ? { expiresAt: pending.expiresAt, url: pending.url } : null
  },
})

const revoke = defineConnectionsOperation<{ name: string }, ConnectionsConsoleItem>({
  description: "Revoke the grant of a Connection at the provider and delete it from the app. Calls fail until someone connects it again.",
  input: v.object({ name }),
  kind: "destructive",
  name: "connections.revoke",
  run: async (input, context) => item(await (await runtime()).revoke({ actor: manager(context), name: input.name })),
})

/** The `connections.*` operations that the Console and MCP run. */
export const connectionsOperations: readonly AnyOperation[] = [list, connect, pendingSignIn, revoke]
