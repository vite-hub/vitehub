import { and, eq, inArray, max } from "drizzle-orm"
import { authSqliteSchema } from "vite-hub/auth/schema"

import type { ConsoleDatabase } from "./projects.ts"

const { oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken } = authSqliteSchema

/** An MCP client that a person allowed to use the ViteHub MCP at `/mcp/account` as them. */
export interface ConsoleMcpConnection {
  clientId: string
  /** The name that the client gave when it registered. */
  name: string | null
  connectedAt: number | null
  /** When the Console last gave the client a token. */
  lastUsedAt: number | null
}

function time(value: Date | number | string | null): number | null {
  if (value === null) return null
  if (value instanceof Date) return value.getTime()
  const numeric = typeof value === "number" ? value : Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

const latest = (current: number | null, next: number | null) => next !== null && (current === null || next > current) ? next : current

/**
 * The MCP clients that a person connected: each client with a consent or a token of the person, the most recent use
 * first. The OAuth provider of the Console serves only `/mcp/account`, so every client here uses the account MCP.
 */
export async function listConsoleMcpConnections(db: ConsoleDatabase, userId: string): Promise<ConsoleMcpConnection[]> {
  const [consents, accessTokens, refreshTokens] = await Promise.all([
    db.select({ at: max(oauthConsent.createdAt), clientId: oauthConsent.clientId }).from(oauthConsent).where(eq(oauthConsent.userId, userId)).groupBy(oauthConsent.clientId),
    db.select({ at: max(oauthAccessToken.createdAt), clientId: oauthAccessToken.clientId }).from(oauthAccessToken).where(eq(oauthAccessToken.userId, userId)).groupBy(oauthAccessToken.clientId),
    db.select({ at: max(oauthRefreshToken.createdAt), clientId: oauthRefreshToken.clientId }).from(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId)).groupBy(oauthRefreshToken.clientId),
  ])
  const found = new Map<string, ConsoleMcpConnection>()
  const entry = (clientId: string) => {
    const known = found.get(clientId)
    if (known) return known
    const created: ConsoleMcpConnection = { clientId, connectedAt: null, lastUsedAt: null, name: null }
    found.set(clientId, created)
    return created
  }
  for (const consent of consents) {
    const connection = entry(consent.clientId)
    connection.connectedAt = latest(connection.connectedAt, time(consent.at))
  }
  for (const token of [...accessTokens, ...refreshTokens]) {
    const connection = entry(token.clientId)
    connection.lastUsedAt = latest(connection.lastUsedAt, time(token.at))
  }
  if (!found.size) return []
  const clients = await db.select({ clientId: oauthClient.clientId, disabled: oauthClient.disabled, name: oauthClient.name }).from(oauthClient).where(inArray(oauthClient.clientId, [...found.keys()]))
  return clients.flatMap((client) => {
    const connection = found.get(client.clientId)
    return connection && !client.disabled ? [{ ...connection, name: client.name || null }] : []
  })
    .sort((a, b) => (b.lastUsedAt ?? b.connectedAt ?? 0) - (a.lastUsedAt ?? a.connectedAt ?? 0))
}

async function batchRows(db: ConsoleDatabase, queries: readonly unknown[]): Promise<unknown[][] | undefined> {
  const batch: unknown = Reflect.get(db, "batch")
  if (typeof batch !== "function") return undefined
  const raw: unknown = await Reflect.apply(batch, db, [queries])
  return Array.isArray(raw) ? raw.map(item => Array.isArray(item) ? item : []) : undefined
}

/**
 * Disconnect an MCP client from a person: delete their consent and tokens for it. The Auth refuses the access tokens
 * that the person already holds, because the consent is gone, and a later reconnect does not bring them back. When no
 * one else uses the client, the Console deletes it too. Returns `false` when the
 * person had no such connection.
 */
export async function revokeConsoleMcpConnection(db: ConsoleDatabase, userId: string, clientId: string): Promise<boolean> {
  const deleteQueries = [
    db.delete(oauthAccessToken).where(and(eq(oauthAccessToken.clientId, clientId), eq(oauthAccessToken.userId, userId))).returning({ id: oauthAccessToken.id }),
    db.delete(oauthRefreshToken).where(and(eq(oauthRefreshToken.clientId, clientId), eq(oauthRefreshToken.userId, userId))).returning({ id: oauthRefreshToken.id }),
    db.delete(oauthConsent).where(and(eq(oauthConsent.clientId, clientId), eq(oauthConsent.userId, userId))).returning({ id: oauthConsent.id }),
  ] as const
  const deleted = await batchRows(db, deleteQueries) ?? await Promise.all(deleteQueries)
  if (!deleted.some(rows => rows.length > 0)) return false
  const checkQueries = [oauthAccessToken, oauthRefreshToken, oauthConsent].map(table => db.select({ id: table.id }).from(table).where(eq(table.clientId, clientId)).limit(1))
  const inUse = await batchRows(db, checkQueries) ?? await Promise.all(checkQueries)
  if (!inUse.some(rows => rows.length > 0)) await db.delete(oauthClient).where(eq(oauthClient.clientId, clientId))
  return true
}
