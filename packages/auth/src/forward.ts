import { APIError } from "better-auth"
import { createAuthMiddleware } from "better-auth/api"
import { applySetCookies, deleteSessionCookie, setSessionCookie } from "better-auth/cookies"
import { handleOAuthUserInfo, setTokenUtil } from "better-auth/oauth2"

import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { forwardSignIns } from "./forward-sign-ins.ts"

import type { BetterAuthPlugin } from "better-auth"

/** The person that `verify` found in the header. Auth links it to a user as a Better Auth account. */
export interface ForwardedIdentity {
  /** The provider of the account, such as `github` or `cloudflare-access`. */
  providerId: string
  /** The person's stable id at the provider, such as the numeric GitHub user id. Never a value that can change, such as a login. */
  accountId: string
  email: string
  name: string
  image?: string | null
  /** Whether the provider proved that the person owns `email`. Better Auth links an existing user by email only then. */
  emailVerified: boolean
  /** A provider access token to store on the account, such as the GitHub token that oauth2-proxy forwards. */
  accessToken?: string
}

export interface ForwardAuthVerifyContext {
  /** The value of the header. */
  value: string
  /** All headers of the request, for a check such as a shared secret that the proxy adds. */
  headers: Headers
  /** The request, when Better Auth has one. A direct `auth.api` call has only headers. */
  request?: Request
}

/** Why Better Auth refused an identity that `verify` returned, in `code` of {@link ForwardAuthRefusal}. */
export const forwardAuthRefusalCodes = ["account_not_linked", "unable_to_link_account", "unable_to_update_account", "signup_disabled", "unable_to_create_user", "email_not_verified", "unable_to_create_session", "denied", "refused"] as const

export type ForwardAuthRefusalCode = typeof forwardAuthRefusalCodes[number]

/** What `onRefused` gets when Better Auth refuses to sign in an identity that `verify` returned. */
export interface ForwardAuthRefusal {
  /**
   * Why Better Auth refused, such as `account_not_linked` for an existing user whose email the identity does not prove.
   * `denied` when Better Auth threw a client error, such as a `user.validateUserInfo` refusal or an `APIError` from a
   * session hook, which is in `error`. `refused` for a reason this version does not know.
   */
  code: ForwardAuthRefusalCode
  /** The `APIError` that Better Auth threw, when `code` is `denied`. */
  error?: unknown
  identity: ForwardedIdentity
  headers: Headers
  request?: Request
}

export interface ForwardAuthOptions {
  /** The request header that the proxy sets, such as `x-auth-request-access-token` or `cf-access-jwt-assertion`. */
  header: string
  /**
   * Proves the header and returns the identity, or `null` to ignore the header. Anyone can send any header to a server
   * that is reachable without the proxy, so check a credential: call the provider with the token, check the signature
   * of a JWT, or compare a secret that only the proxy sends. Auth calls it on each Better Auth request with the header,
   * so cache slow checks in it.
   */
  verify: (context: ForwardAuthVerifyContext) => ForwardedIdentity | null | Promise<ForwardedIdentity | null>
  /**
   * Runs when Better Auth refuses to sign in an identity that `verify` returned, for a log or a metric. A refusal that
   * Better Auth returns leaves the request signed out; a client error that it throws, such as the `403` of
   * `user.validateUserInfo`, still answers the request. Auth calls it on each such request, before the response, and a
   * thrown error fails the request.
   */
  onRefused?: (refusal: ForwardAuthRefusal) => void | Promise<void>
}

export const forwardAuthPluginId = "vitehub-forward-auth"

const refusalCode = (error: unknown): ForwardAuthRefusalCode => {
  const code = typeof error === "string" ? error.trim().toLowerCase().replaceAll(" ", "_") : ""
  return forwardAuthRefusalCodes.find(entry => entry === code) ?? "refused"
}

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0

function assertIdentity(value: unknown): asserts value is ForwardedIdentity {
  const field = (name: keyof ForwardedIdentity): unknown => value instanceof Object ? Reflect.get(value, name) : undefined
  if (!nonEmpty(field("providerId")) || !nonEmpty(field("accountId")) || !nonEmpty(field("email")) || typeof field("name") !== "string" || typeof field("emailVerified") !== "boolean") {
    throw authErrorDiagnostics.AUTH_R0023({ message: "`forwardAuth()` verify returned a value that is not an identity. Return `null`, or an object with `providerId`, `accountId`, `email`, `name`, and `emailVerified`." })
  }
}

const maxCachedSessions = 4096

interface CachedForwardSession {
  token: string
  userId: string
  expiresAt: number
  accessToken: string | undefined
}

/**
 * A Better Auth plugin that signs in the identity of a trusted proxy header. On each Better Auth request with the
 * header, which includes every `getSession()` call and so every ViteHub guard, it asks `verify`. When `verify` returns
 * an identity, the request uses a session of that identity: the session of its cookie, a session that this process
 * made for the identity before, or a new one, which also sets the session cookie on the response. When `verify` returns
 * `null`, the request keeps its own session cookie, if any.
 */
export function forwardAuth(options: ForwardAuthOptions): BetterAuthPlugin {
  const header = options?.header
  if (!nonEmpty(header) || typeof options.verify !== "function") {
    throw authErrorDiagnostics.AUTH_C0067({ message: "`forwardAuth()` needs a `header` name and a `verify` function. Auth never trusts a forwarded header without `verify`." })
  }
  const { onRefused, verify } = options
  const sessions = new Map<string, CachedForwardSession>()
  const signIns = new Map<string, Promise<void>>()
  const rememberSession = (key: string, entry: CachedForwardSession) => {
    sessions.delete(key)
    sessions.set(key, entry)
    if (sessions.size <= maxCachedSessions) return
    const now = Date.now()
    for (const [candidate, stored] of sessions) {
      if (stored.expiresAt <= now) sessions.delete(candidate)
    }
    while (sessions.size > maxCachedSessions) {
      const oldest = sessions.keys().next().value
      if (oldest === undefined) break
      sessions.delete(oldest)
    }
  }

  return {
    id: forwardAuthPluginId,
    hooks: {
      before: [{
        matcher: context => context.path !== "/sign-out" && nonEmpty(context.headers?.get(header)),
        handler: createAuthMiddleware(async (ctx) => {
          const headers = ctx.headers
          const value = headers?.get(header)
          if (!headers || !value) return
          const identity = await verify({ value, headers, ...(ctx.request ? { request: ctx.request } : {}) })
          if (identity === null) return
          assertIdentity(identity)

          const { internalAdapter } = ctx.context
          const { sessionToken } = ctx.context.authCookies
          const key = `${identity.providerId}\n${identity.accountId}`
          const findAccount = async (userId: string) => (await internalAdapter.findAccounts(userId))
            .find(account => account.providerId === identity.providerId && account.accountId === identity.accountId)
          const live = async (token: string) => {
            const stored = await internalAdapter.findSession(token)
            return stored && new Date(stored.session.expiresAt).getTime() > Date.now() ? stored : null
          }

          const refreshToken = async (userId: string, existingAccount?: Awaited<ReturnType<typeof findAccount>>, cachedAccessToken?: string) => {
            if (!identity.accessToken || ctx.context.options.account?.updateAccountOnSignIn === false) return
            if (existingAccount) {
              if (existingAccount.accessToken === identity.accessToken) return
              if (ctx.context.options.account?.encryptOAuthTokens === true && cachedAccessToken === identity.accessToken) return
              await internalAdapter.updateAccount(existingAccount.id, { accessToken: await setTokenUtil(identity.accessToken, ctx.context) })
              return
            }
            if (cachedAccessToken === identity.accessToken) return
            const account = await findAccount(userId)
            if (!account || account.accessToken === identity.accessToken) return
            await internalAdapter.updateAccount(account.id, { accessToken: await setTokenUtil(identity.accessToken, ctx.context) })
          }

          const cookieToken = await ctx.getSignedCookie(sessionToken.name, ctx.context.secret)
          if (cookieToken) {
            const current = await live(cookieToken)
            if (current) {
              const account = await findAccount(current.session.userId)
              if (account) {
                const cached = sessions.get(key)
                const cachedToken = cached?.userId === current.session.userId ? cached.accessToken : undefined
                await refreshToken(current.session.userId, account, cachedToken)
                rememberSession(key, {
                  token: cookieToken,
                  userId: current.session.userId,
                  expiresAt: new Date(current.session.expiresAt).getTime(),
                  accessToken: identity.accessToken ?? cachedToken,
                })
                return
              }
            }
          }

          const previous = signIns.get(key)
          let release = () => {}
          const turn = new Promise<void>((resolve) => { release = resolve })
          signIns.set(key, turn)
          await previous
          try {
            const reusable = sessions.get(key)
            let session = reusable ? await live(reusable.token) : null
            let writtenAccessToken = identity.accessToken
            if (!session || session.session.userId !== reusable?.userId) {
              sessions.delete(key)
              const signIn = () => handleOAuthUserInfo(ctx, {
                userInfo: {
                  id: identity.accountId,
                  email: identity.email,
                  emailVerified: identity.emailVerified,
                  image: identity.image ?? undefined,
                  name: identity.name,
                },
                account: {
                  providerId: identity.providerId,
                  accountId: identity.accountId,
                  ...(identity.accessToken ? { accessToken: identity.accessToken } : {}),
                },
                overrideUserInfo: true,
              })
              let result: Awaited<ReturnType<typeof signIn>>
              try {
                result = await forwardSignIns.run(true, signIn)
              }
              catch (error) {
                if (error instanceof APIError && error.statusCode < 500) await onRefused?.({ code: "denied", error, identity, headers, ...(ctx.request ? { request: ctx.request } : {}) })
                throw error
              }
              const { data, error } = result
              if (!data) {
                await onRefused?.({ code: refusalCode(error), identity, headers, ...(ctx.request ? { request: ctx.request } : {}) })
                deleteSessionCookie(ctx)
                applySetCookies(headers, ctx.responseHeaders?.getSetCookie() ?? [])
                ctx.context.session = null
                return { context: { headers } }
              }
              session = data
            }
            else {
              await refreshToken(session.session.userId, undefined, reusable.accessToken)
              writtenAccessToken = identity.accessToken ?? reusable.accessToken
            }

            rememberSession(key, {
              token: session.session.token,
              userId: session.session.userId,
              expiresAt: new Date(session.session.expiresAt).getTime(),
              accessToken: writtenAccessToken,
            })
            await setSessionCookie(ctx, session)
            applySetCookies(headers, ctx.responseHeaders?.getSetCookie() ?? [])
          }
          finally {
            release()
            if (signIns.get(key) === turn) signIns.delete(key)
          }
          return { context: { headers } }
        }),
      }],
    },
  }
}
