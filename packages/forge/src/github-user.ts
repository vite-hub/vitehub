import { github } from "forges/github"

import type { Result } from "@vite-hub/runtime"
import type { GitHubProvider } from "forges/github"

import { forgeErrors } from "./errors.ts"
import { abortError, forgeErrorStatus, forgeProviderOptions, forgeResponseError } from "./provider.ts"

/** The tokens of one person who authorized the GitHub App, and who that person is. */
export interface ForgeUserGrant {
  token: string
  /** `undefined` when the GitHub App has user token expiry turned off. */
  expiresAt: Date | undefined
  refreshToken: string | undefined
  refreshTokenExpiresAt: Date | undefined
  /** From `GET /user` with the new token. */
  login: string
  id: number
}

/** Codes of the errors that `forge.user` returns. */
export type ForgeUserErrorCode = "FORGE_USER_AUTH_FAILED" | "FORGE_REQUEST_FAILED"

/**
 * GitHub App user-to-server tokens: send a person to GitHub, trade the code for their token, and act as them.
 * Set only for GitHub when `VITEHUB_GITHUB_CLIENT_ID` and `VITEHUB_GITHUB_CLIENT_SECRET` are set.
 */
export interface ForgeUser {
  /** The GitHub page that asks the person to authorize the App. GitHub redirects to `redirectUri` with `code` and `state`. */
  authorizeUrl(options: { redirectUri: string, state: string }): string
  /** Trades the `code` of the callback for a user token. */
  exchange(options: { code: string, redirectUri: string, signal?: AbortSignal }): Promise<Result<ForgeUserGrant, ForgeUserErrorCode>>
  /** Trades a refresh token for a new user token. GitHub revokes the old refresh token. */
  refresh(options: { refreshToken: string, signal?: AbortSignal }): Promise<Result<ForgeUserGrant, ForgeUserErrorCode>>
  /** A `forges` GitHub provider that acts as the person who owns `token`. */
  provider(options: { token: string }): GitHubProvider
}

interface ForgeUserInput {
  clientId: string
  clientSecret: string
  baseUrl?: string
  fetch?: typeof fetch
  userAgent: string
  conditionalRequests?: false
}

interface TokenResponse {
  access_token?: unknown
  expires_in?: unknown
  refresh_token?: unknown
  refresh_token_expires_in?: unknown
  error?: unknown
  error_description?: unknown
}

function githubWebUrl(baseUrl: string | undefined): string {
  if (!baseUrl) return "https://github.com"
  const url = new URL(baseUrl)
  if (url.hostname === "api.github.com" || /^api\.[a-z0-9-]+\.ghe\.com$/.test(url.hostname)) {
    url.hostname = url.hostname.slice(4)
  }
  return url.origin
}

function expiry(seconds: unknown, now: number): Date | undefined {
  return typeof seconds === "number" && seconds > 0 ? new Date(now + seconds * 1000) : undefined
}

/** `forge.user` of a GitHub Forge. */
export function githubUser(input: ForgeUserInput): ForgeUser {
  const web = githubWebUrl(input.baseUrl)
  const fetcher: typeof fetch = input.fetch ?? ((url, init) => globalThis.fetch(url, init))

  function provider(token: string): GitHubProvider {
    return github(forgeProviderOptions({
      forge: "github",
      token,
      userAgent: input.userAgent,
      ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
      ...(input.fetch ? { fetch: input.fetch } : {}),
      ...(input.conditionalRequests === false ? { conditionalRequests: false } : {}),
    }))
  }

  function failed(operation: string, cause: unknown, signal: AbortSignal | undefined) {
    if (signal?.aborted) throw abortError(signal)
    const status = forgeErrorStatus(cause)
    return forgeErrors.FORGE_REQUEST_FAILED({ cause, operation, ...(status === undefined ? {} : { status }) })
  }

  async function grant(params: Record<string, string>, signal: AbortSignal | undefined): Promise<Result<ForgeUserGrant, ForgeUserErrorCode>> {
    if (signal?.aborted) throw abortError(signal)
    const operation = "POST /login/oauth/access_token"
    const now = Date.now()
    let body: TokenResponse
    try {
      const response = await fetcher(`${web}/login/oauth/access_token`, {
        method: "POST",
        headers: { "accept": "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": input.userAgent },
        body: new URLSearchParams({ client_id: input.clientId, client_secret: input.clientSecret, ...params }),
        ...(signal ? { signal } : {}),
      })
      if (!response.ok) return [forgeErrors.FORGE_REQUEST_FAILED({ operation, status: response.status }), undefined]
      body = await response.json() as TokenResponse
    }
    catch (cause) {
      return [failed(operation, cause, signal), undefined]
    }
    if (typeof body.error === "string") {
      const reason = typeof body.error_description === "string" ? `${body.error_description} (${body.error})` : body.error
      return [forgeErrors.FORGE_USER_AUTH_FAILED({ reason }), undefined]
    }
    if (typeof body.access_token !== "string" || !body.access_token) {
      return [failed(operation, forgeResponseError("GitHub user token response did not include access_token."), signal), undefined]
    }
    const token = body.access_token
    let user: { login?: unknown, id?: unknown }
    try {
      const response = await provider(token).request<{ login?: unknown, id?: unknown }>("GET", "/user", signal ? { signal } : {})
      user = response.data
    }
    catch (cause) {
      return [failed("GET /user", cause, signal), undefined]
    }
    if (typeof user.login !== "string" || typeof user.id !== "number") {
      return [failed("GET /user", forgeResponseError("GitHub user response did not include login and id."), signal), undefined]
    }
    return [undefined, {
      token,
      expiresAt: expiry(body.expires_in, now),
      refreshToken: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : undefined,
      refreshTokenExpiresAt: expiry(body.refresh_token_expires_in, now),
      login: user.login,
      id: user.id,
    }]
  }

  return {
    authorizeUrl({ redirectUri, state }) {
      const url = new URL("/login/oauth/authorize", web)
      url.search = new URLSearchParams({ client_id: input.clientId, redirect_uri: redirectUri, state }).toString()
      return url.toString()
    },
    exchange({ code, redirectUri, signal }) {
      return grant({ code, redirect_uri: redirectUri }, signal)
    },
    refresh({ refreshToken, signal }) {
      return grant({ grant_type: "refresh_token", refresh_token: refreshToken }, signal)
    },
    provider({ token }) {
      return provider(token)
    },
  }
}
