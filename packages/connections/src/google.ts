import { getActiveCloudflareEnv, ownValue } from "@vite-hub/internal/runtime/cloudflare-env-lookup"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import { gmailMethods, gmailRootUrl } from "./google/gmail.ts"

import type { GmailMethods } from "./google/gmail.ts"
import type { ConnectionProvider, ConnectionValue } from "./types.ts"

export type * from "./google/gmail.ts"

export interface GoogleApis {
  gmail: GmailMethods
}

export interface GoogleProviderOptions {
  /** The OAuth client ID. Defaults to `GOOGLE_CLIENT_ID`, which ViteHub declares in Server Env. */
  clientId?: ConnectionValue
  /** The OAuth client secret. Defaults to `GOOGLE_CLIENT_SECRET`, which ViteHub declares in Server Env. */
  clientSecret?: ConnectionValue
}

function hostEnv(variable: string): () => string {
  return () => {
    const value = getViteHubTestMode()?.env[variable] ?? ownValue(getActiveCloudflareEnv(), variable) ?? globalThis.process?.env?.[variable]
    if (typeof value !== "string" || !value) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_DEFINITION({ problem: "not-configured", provider: "google", variable })
    return value
  }
}

/**
 * Google OAuth 2.0 with offline access. It requests `openid`, so the account comes
 * from the ID token that Google returns from the token endpoint.
 * Without options, it reads `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
 */
export function google(options: GoogleProviderOptions = {}): ConnectionProvider<GoogleApis> {
  return {
    id: "google",
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    revocationEndpoint: "https://oauth2.googleapis.com/revoke",
    clientId: options.clientId ?? hostEnv("GOOGLE_CLIENT_ID"),
    clientSecret: options.clientSecret ?? hostEnv("GOOGLE_CLIENT_SECRET"),
    identityScopes: ["openid", "email"],
    authorizationParams: { access_type: "offline", prompt: "consent" },
    apis: {
      gmail: {
        rootUrl: gmailRootUrl,
        methods: gmailMethods,
        highRisk: [
          "users.drafts.delete",
          "users.drafts.send",
          "users.labels.delete",
          "users.messages.batchDelete",
          "users.messages.delete",
          "users.messages.send",
          "users.settings.*",
          "users.threads.delete",
        ],
      },
    },
  }
}
