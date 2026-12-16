/**
 * Owns the refresh of the session cookie cache after a role changes. Callers rely on these rules: the cache is
 * rewritten from the stored user, so the next request reads the new role. It never changes a role itself and does
 * nothing when the app has no cookie cache.
 */
import { createSessionStore, expireCookie } from "better-auth/cookies"

import type { GenericEndpointContext, Session, User } from "better-auth"

/** Drops the cached session data so the next request reads it from the database again. */
export function refreshSessionCookie(ctx: GenericEndpointContext): void {
  const cookie = ctx.context.authCookies.sessionData
  expireCookie(ctx, cookie)
  const store = createSessionStore(cookie.name, cookie.attributes, ctx)
  store.setCookies(store.clean())
}

/** Copies the stored role to the session user and refreshes the cookie cache when the two differ. */
export async function refreshSessionRole(ctx: GenericEndpointContext, session: { session: Session, user: User }): Promise<void> {
  if (!ctx.context.options.session?.cookieCache?.enabled) return
  const user = await ctx.context.internalAdapter.findUserById(session.user.id)
  if (!user || Reflect.get(user, "role") === Reflect.get(session.user, "role")) return
  Reflect.set(session.user, "role", Reflect.get(user, "role"))
  refreshSessionCookie(ctx)
}
