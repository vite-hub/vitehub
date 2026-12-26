/**
 * Validates and resolves Cloudflare D1 HTTP endpoint credentials without loading `drizzle-orm/sqlite-proxy`.
 * Shared by `drizzle-adapter.ts` (for synchronous config errors before the HTTP client chunk loads) and `d1-http.ts`.
 */
import { resolveConfigValue } from "../config-value.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

import type { RuntimeDrizzleDatabaseConfig } from "../types.ts"

export interface ResolvedD1HttpConnection {
  queryUrl: string
  target: string
  token: string
  url: string
}

function validateD1HttpUrl(value: string, name: string) {
  try {
    const url = new URL(value)
    if (url.protocol === "http:" || url.protocol === "https:") return value
  }
  catch {
    // Malformed URL falls through to the diagnostic error below.
  }
  throw databaseErrorDiagnostics.DATABASE_INVALID_D1_HTTP_URL({ database: name })
}

function migrationTarget(endpoint: string): string {
  const url = new URL(endpoint)
  url.hash = ""
  if (url.origin === "https://api.cloudflare.com") url.pathname = url.pathname.replace(/\/(?:raw|query)$/, "")
  return url.href
}

export function resolveCloudflareD1HttpConnection(config: RuntimeDrizzleDatabaseConfig): ResolvedD1HttpConnection {
  const databaseId = resolveConfigValue(config.cloudflare?.databaseId)?.trim()
  if (!databaseId) {
    throw databaseErrorDiagnostics.DATABASE_MISSING_D1_HTTP_CONFIG({ database: config.name, missing: "`cloudflare.databaseId`" })
  }
  const http = config.cloudflare?.http
  if (http === true || !http) {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim()
    const token = process.env.CLOUDFLARE_API_TOKEN?.trim()
    if (!accountId || !token) {
      throw databaseErrorDiagnostics.DATABASE_MISSING_D1_HTTP_CONFIG({ database: config.name, missing: "the `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` environment variables" })
    }
    const database = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}`
    const queryUrl = `${database}/query`
    return { queryUrl, target: migrationTarget(queryUrl), token, url: `${database}/raw` }
  }
  const token = resolveConfigValue(http.authToken)?.trim()
  const url = resolveConfigValue(http.url)?.trim()
  if (!token || !url) {
    throw databaseErrorDiagnostics.DATABASE_MISSING_D1_HTTP_CONFIG({ database: config.name, missing: "`cloudflare.http.url` and `cloudflare.http.authToken`" })
  }
  const valid = validateD1HttpUrl(url, config.name)
  return { queryUrl: valid, target: migrationTarget(valid), token, url: valid }
}
