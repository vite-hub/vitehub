import { createHash } from "node:crypto"
import { invariant } from "@vite-hub/internal/invariant"
import { parseDuration } from "@vite-hub/runtime"
import { createAuthMiddleware } from "better-auth/api"
import { deleteSessionCookie, parseCookies } from "better-auth/cookies"
import { getAuthTables } from "better-auth/db"
import { decryptOAuthToken } from "better-auth/oauth2"

import type { AuthContext, BetterAuthPlugin } from "better-auth"
import type { MembersGate } from "./members.ts"
import type { AuthAccessPolicy, AuthAccessPolicyContext } from "./types.ts"

/** The id of the Better Auth plugin that applies `access.policy` and `VITEHUB_MEMBERS`. `verifyMcpRequest()` finds the policy by it. */
export const accessPolicyPluginId = "vitehub-access-policy"

const defaultRecheck = "5m"
const maxAllowedEntries = 4096

type PolicyUser = AuthAccessPolicyContext["user"]

export interface AccessPolicyPlugin extends BetterAuthPlugin {
  /** Whether the policy allows `user` now. A recent allowed answer for `key` is reused for `recheck` milliseconds. */
  allows: (user: PolicyUser, key: string) => Promise<boolean>
  /** The `VITEHUB_MEMBERS` entries, for the Console. */
  options: { members: readonly string[] }
  /** The check of `VITEHUB_MEMBERS`, when it is set. `checkAuthMember()` uses it. */
  members?: MembersGate
}

function digestSessionKey(token: string): string {
  return createHash("sha256").update(`s:${token.length}:${token}`).digest("base64url")
}

function digestAllowsKey(userId: string, key: string): string {
  return createHash("sha256").update(`a:${userId.length}:${userId}:${key.length}:${key}`).digest("base64url")
}

function withoutSessionCookies(headers: Headers, names: string[]): Headers {
  const kept = [...parseCookies(headers.get("cookie") ?? "")].filter(([name]) =>
    !names.some(prefix => name === prefix || name.startsWith(`${prefix}.`)))
  const result = new Headers(headers)
  result.set("cookie", kept.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("; "))
  return result
}

/**
 * Applies `VITEHUB_MEMBERS` and `access.policy`. A session is created only when the member list lets the user in and
 * `allow` returns `true`. Each Better Auth request with a session cookie, bearer credential or API key session, including every
 * `getSession()` call and so every ViteHub guard, asks again once `recheck` has passed for that session. A refusal
 * deletes the session and its cookies, and the request continues signed out. Only `getSession()` can skip the lookup
 * for a session allowed within `recheck`: without the cookie cache, it reads the session and refuses one that expired
 * or was deleted. Other endpoints still need the hook to check the session.
 */
export function createAccessPolicyPlugin({ policy, members }: { policy?: AuthAccessPolicy, members?: MembersGate }): AccessPolicyPlugin {
  const recheck = parseDuration(policy?.recheck ?? defaultRecheck, "recheck")
  const allowedUntil = new Map<string, number>()
  let auth: AuthContext | undefined
  let reuseSessionUser: boolean | undefined

  const canReuseSessionUser = (options: AuthContext["options"]): boolean => {
    if (reuseSessionUser !== undefined) return reuseSessionUser
    if (options.secondaryStorage) return reuseSessionUser = false
    const fields = [
      ...Object.values(getAuthTables(options).user?.fields ?? {}),
      ...Object.values(options.user?.additionalFields ?? {}),
      ...(options.plugins ?? []).flatMap(plugin => Object.values(plugin.schema?.user?.fields ?? {})),
    ]
    return reuseSessionUser = !fields.some(field => field?.returned === false)
  }

  const isAllowed = (cacheKey: string): boolean => {
    if (recheck <= 0) return false
    const until = allowedUntil.get(cacheKey)
    if (until === undefined) return false
    if (until <= Date.now()) {
      allowedUntil.delete(cacheKey)
      return false
    }
    if (allowedUntil.size > 1) {
      allowedUntil.delete(cacheKey)
      allowedUntil.set(cacheKey, until)
    }
    return true
  }

  const remember = (key: string) => {
    if (recheck <= 0) return
    const now = Date.now()
    const first = allowedUntil.entries().next()
    if (!first.done && first.value[1] <= now) allowedUntil.delete(first.value[0])
    if (allowedUntil.has(key)) allowedUntil.delete(key)
    allowedUntil.set(key, now + recheck)
    while (allowedUntil.size > maxAllowedEntries) {
      const oldest = allowedUntil.keys().next().value
      if (oldest === undefined) break
      allowedUntil.delete(oldest)
    }
  }

  const askPolicy = async (context: AuthContext, user: PolicyUser): Promise<boolean> => {
    if (!policy) return true
    const accessToken = async (providerId: string): Promise<string | null> => {
      const account = (await context.internalAdapter.findAccounts(user.id)).find(entry => entry.providerId === providerId)
      return account?.accessToken ? await decryptOAuthToken(account.accessToken, context) : null
    }
    return await policy.allow({ user, accessToken }) === true
  }

  const ask = async (context: AuthContext, user: PolicyUser): Promise<boolean> =>
    (!members || await members.allows(context, user)) && await askPolicy(context, user)

  const allowsHashed = async (user: PolicyUser, cacheKey: string, context = auth): Promise<boolean> => {
    invariant(context, "Better Auth runs `init` of the access policy plugin before a request or token check reaches it")
    if (isAllowed(cacheKey)) return true
    const allowed = await ask(context, user)
    if (allowed) remember(cacheKey)
    return allowed
  }

  const allows = async (user: PolicyUser, key: string, context = auth): Promise<boolean> => {
    invariant(context, "Better Auth runs `init` of the access policy plugin before a request or token check reaches it")
    if (recheck <= 0) return await ask(context, user)
    const cacheKey = digestAllowsKey(user.id, key)
    if (isAllowed(cacheKey)) return true
    const allowed = await ask(context, user)
    if (allowed) remember(cacheKey)
    return allowed
  }

  const readToken = createAuthMiddleware(async ctx =>
    ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret))

  return {
    id: accessPolicyPluginId,
    allows,
    members,
    options: { members: members?.entries ?? [] },
    hooks: {
      before: [{
        matcher: context => Boolean(context.headers?.get("cookie") || context.headers?.get("authorization") || context.request?.headers.get("authorization")),
        handler: createAuthMiddleware(async (ctx) => {
          let headers = ctx.headers
          const bearer = ctx.context.options.plugins?.find(plugin => plugin.id === "bearer")
          for (const hook of bearer?.hooks?.before ?? []) {
            if (!hook.matcher(ctx)) continue
            const result = await hook.handler({ ...ctx, returnHeaders: false })
            if (typeof result !== "object" || result === null || !("context" in result)) continue
            const replacement = result.context
            if (typeof replacement === "object" && replacement !== null && "headers" in replacement && replacement.headers instanceof Headers) {
              headers = replacement.headers
            }
          }
          const { sessionData, sessionToken } = ctx.context.authCookies
          const tokenContext = { headers, context: ctx.context }
          const token = await readToken(tokenContext)
          if (!token) return
          const usesCookieCache = ctx.context.options.session?.cookieCache?.enabled === true
          let sessionKey: string | undefined
          const getSessionKey = () => sessionKey ??= digestSessionKey(token)
          if (recheck > 0 && ctx.path === "/get-session" && !usesCookieCache && isAllowed(getSessionKey())) return
          const stored = await ctx.context.internalAdapter.findSession(token)
          const live = stored && new Date(stored.session.expiresAt).getTime() > Date.now()
          const user = live
            ? (canReuseSessionUser(ctx.context.options)
                ? (stored.user ?? await ctx.context.internalAdapter.findUserById(stored.session.userId))
                : await ctx.context.internalAdapter.findUserById(stored.session.userId))
            : null
          if (user && (recheck <= 0 ? await ask(ctx.context, user) : await allowsHashed(user, getSessionKey(), ctx.context))) return
          if (stored) await ctx.context.internalAdapter.deleteSession(token)
          deleteSessionCookie(ctx)
          ctx.context.session = null
          return { context: { headers: withoutSessionCookies(headers ?? new Headers(), [sessionToken.name, sessionData.name]) } }
        }),
      }],
    },
    init: (context: AuthContext) => {
      auth = context
      return { options: {
        databaseHooks: {
          ...members?.databaseHooks(context),
          session: {
            create: {
              before: async (session, endpoint) => {
                const user = await context.internalAdapter.findUserById(session.userId)
                if (!user) return false
                if (members) {
                  try {
                    if (!await members.allows(context, user)) throw members.refusal()
                  } catch (error) {
                    await members.cleanup(context, user.id, endpoint)
                    throw error
                  }
                }
                if (!await askPolicy(context, user)) return false
              },
              after: async (session) => {
                if (recheck > 0) remember(digestSessionKey(session.token))
              },
            },
          },
        },
      } }
    },
  }
}

/**
 * Makes the session that the API Key plugin builds from `x-api-key` ask the access policy plugin too. That session is not
 * stored, so the hooks and the session create gate of the policy plugin never see it. A refusal leaves the request
 * signed out and keeps the key.
 */
export function guardApiKeySessions(plugins: BetterAuthPlugin[], access: AccessPolicyPlugin | undefined): BetterAuthPlugin[] {
  if (!access) return plugins
  return plugins.map((plugin) => {
    if (plugin.id !== "api-key" || !plugin.hooks?.before) return plugin
    const before = plugin.hooks.before.map(hook => ({
      matcher: hook.matcher,
      handler: createAuthMiddleware(async (ctx) => {
        const result = await hook.handler({ ...ctx, returnHeaders: false })
        const session = ctx.context.session
        if (!session || await access.allows(session.user, `api-key:${session.session.id}`)) return result
        ctx.context.session = null
        return null
      }),
    }))
    return { ...plugin, hooks: { ...plugin.hooks, before } }
  })
}

/** The access policy plugin of an Auth, if it has one. */
export function findAccessPolicyPlugin(plugins: ReadonlyArray<{ id?: string }> | undefined): AccessPolicyPlugin | undefined {
  const plugin = plugins?.find(entry => entry.id === accessPolicyPluginId)
  // SAFETY: only `createAccessPolicyPlugin()` uses this id, and it adds the `allows` function checked here.
  return plugin && "allows" in plugin && typeof plugin.allows === "function" ? plugin as AccessPolicyPlugin : undefined
}
