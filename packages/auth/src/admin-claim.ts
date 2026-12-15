import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api"
import { createSessionStore, expireCookie } from "better-auth/cookies"
import { createInternalAdapter } from "better-auth/db"

import { adminClaimHash, adminClaimVariable } from "./admin-claim-code.ts"
import { adminRoleGrant, grantAdminRole, type AdminRoleGrant } from "./admins.ts"
import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { authCloudflareEnv } from "./request.ts"
import { getAuthRuntimeState } from "./runtime-state.ts"

import type { ViteHubContext } from "@vite-hub/runtime"
import type { AuthContext, BetterAuthOptions, BetterAuthPlugin, DBAdapter } from "better-auth"

/** The id of the Better Auth plugin that turns a claim code into the admin role. */
export const adminClaimPluginId = "vitehub-admin-claim"

/** The configured claim hash, or `undefined` when the app has no claim code. */
export function readAdminClaim(event?: ViteHubContext): string | undefined {
  const env: Record<string, unknown> = { ...globalThis.process?.env, ...authCloudflareEnv(event) }
  const value = env[adminClaimVariable]
  if (typeof value !== "string" || !value.trim()) return undefined
  const hash = value.trim().toLowerCase()
  if (!/^sha256:[0-9a-f]{64}$/.test(hash)) {
    throw authErrorDiagnostics.AUTH_C0059({ message: `\`${adminClaimVariable}\` must be \`sha256:\` and 64 hex characters. Run \`vitehub auth claim\` and set the value that it prints. Never set the code itself.` })
  }
  return hash
}

function claimIdentifier(hash: string): string {
  return `vitehub-admin-claim:${hash}`
}

function claimStorage<Options extends BetterAuthOptions>(context: AuthContext<Options>): AuthContext["internalAdapter"] {
  // SAFETY: Better Auth accepts only the base adapter type here. Verification storage never calls the app-specific schema builder.
  return createInternalAdapter(context.adapter as DBAdapter, {
    options: { ...context.options, secondaryStorage: undefined },
    logger: context.logger,
    generateId: context.generateId,
    hooks: [],
  })
}

async function claimUsed(storage: AuthContext["internalAdapter"], hash: string): Promise<boolean> {
  return Boolean(await storage.findVerificationValue(claimIdentifier(hash)))
}

export function adminClaimUsed<Options extends BetterAuthOptions>(context: AuthContext<Options>, key: string): Promise<boolean> {
  return claimUsed(claimStorage(context), key)
}

/** Reserve one grant in the Auth database, including when sessions use secondary storage. */
export async function claimAdminOnce<Options extends BetterAuthOptions>(context: AuthContext<Options>, hash: string, userId: string, grant: AdminRoleGrant, receipt?: string): Promise<boolean> {
  const storage = claimStorage(context)
  const use = async () => {
    if (await claimUsed(storage, hash)) return false
    const identifier = claimIdentifier(hash)
    const owner = receipt ?? crypto.randomUUID()
    try {
      const reserved = await storage.reserveVerificationValue({ identifier, value: owner, expiresAt: new Date("9999-12-31T00:00:00Z") })
      if (!reserved) return false
      if (!await grantAdminRole(context, userId, grant)) throw new APIError("INTERNAL_SERVER_ERROR", { message: "The admin role could not be granted. Try the claim code again." })
      return true
    }
    catch (error) {
      const user = await context.internalAdapter.findUserById(userId)
      const role: unknown = user && Reflect.get(user, "role")
      const granted = typeof role === "string" && role.split(",").some(name => name.trim() === grant.role)
      if (!granted && (await storage.findVerificationValue(identifier))?.value === owner) {
        await storage.deleteVerificationByIdentifier(identifier)
      }
      throw error
    }
  }
  const queues = getAuthRuntimeState().adminClaimQueues ??= new Map()
  const result = (queues.get(hash) ?? Promise.resolve(false)).then(use)
  const settled = result.catch(() => false)
  queues.set(hash, settled)
  try {
    return await result
  }
  finally {
    if (queues.get(hash) === settled) queues.delete(hash)
  }
}

/**
 * Gives the admin role to the signed-in user who sends the claim code. The code works once: the first use writes a
 * row to the `verification` table, and every later use fails. Better Auth's rate limit allows five tries a minute.
 */
export function createAdminClaimPlugin(hash: string, plugins: readonly BetterAuthPlugin[]): BetterAuthPlugin & { options: { role: string } } {
  const grant = adminRoleGrant(plugins, adminClaimVariable)
  return {
    id: adminClaimPluginId,
    options: { role: grant.role },
    rateLimit: [{ pathMatcher: path => path === "/vitehub/admin-claim", window: 60, max: 5 }],
    endpoints: {
      vitehubAdminClaimStatus: createAuthEndpoint("/vitehub/admin-claim/status", { method: "GET", use: [sessionMiddleware] }, async (ctx) => {
        ctx.setHeader("cache-control", "no-store")
        return ctx.json({ available: !await adminClaimUsed(ctx.context, hash) })
      }),
      vitehubAdminClaim: createAuthEndpoint("/vitehub/admin-claim", { method: "POST", use: [sessionMiddleware] }, async (ctx) => {
        ctx.setHeader("cache-control", "no-store")
        const body: unknown = ctx.body
        const code: unknown = body !== null && typeof body === "object" ? Reflect.get(body, "code") : undefined
        if (typeof code !== "string" || await adminClaimHash(code) !== hash) throw new APIError("FORBIDDEN", { message: "The claim code is wrong." })
        const userId = ctx.context.session.user.id
        if (!await claimAdminOnce(ctx.context, hash, userId, grant)) throw new APIError("CONFLICT", { message: "The claim code was already used. Run `vitehub auth claim` for a new code." })
        if (ctx.context.options.session?.cookieCache?.enabled) {
          const cookie = ctx.context.authCookies.sessionData
          expireCookie(ctx, cookie)
          const store = createSessionStore(cookie.name, cookie.attributes, ctx)
          store.setCookies(store.clean())
        }
        return ctx.json({ role: grant.role })
      }),
    },
  }
}
