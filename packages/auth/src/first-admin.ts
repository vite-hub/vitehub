/**
 * Owns `firstUserAdmin`: the first user of an empty Auth database gets the admin role of Better Auth's `admin()`
 * plugin. Callers rely on these rules: the grant happens once for each database, through the same marker row that the
 * claim code uses, and it fails closed, so a lost race gives nobody the role. It is off when `VITEHUB_ADMINS`,
 * `VITEHUB_ADMIN_CLAIM`, or `adminUserIds` names the admins. It does not give the role again after the admin is
 * removed, and it ignores anonymous users.
 */
import { createAuthMiddleware } from "better-auth/api"
import { claimAdminOnce } from "./admin-claim.ts"
import { adminRoleGrant } from "./admins.ts"
import { refreshSessionRole } from "./session-cookie-refresh.ts"

import type { AuthContext, BetterAuthPlugin } from "better-auth"

/** The id of the Better Auth plugin that gives the admin role to the first user. The Auth Console reads its `options.role`. */
export const firstAdminPluginId = "vitehub-first-admin"

const firstUserKey = "first-user"

export function createFirstAdminPlugin(plugins: readonly BetterAuthPlugin[]): BetterAuthPlugin & { options: { role: string } } {
  const grant = adminRoleGrant(plugins, "firstUserAdmin")
  const hasAnonymous = plugins.some(plugin => plugin.id === "anonymous")
  const grantedContexts = new WeakSet<object>()
  return {
    id: firstAdminPluginId,
    options: { role: grant.role },
    hooks: {
      after: [{
        matcher: ctx => grantedContexts.has(ctx.context) && Boolean(ctx.context.newSession),
        handler: createAuthMiddleware(async (ctx) => {
          if (ctx.context.newSession) await refreshSessionRole(ctx, ctx.context.newSession)
        }),
      }],
    },
    init: (context: AuthContext) => ({
      options: {
        databaseHooks: {
          user: {
            create: {
              after: async (user, endpoint) => {
                if (Reflect.get(user, "isAnonymous") === true) return
                const anonymous = hasAnonymous ? await context.internalAdapter.countTotalUsers([{ field: "isAnonymous", value: true }]) : 0
                if (await context.internalAdapter.countTotalUsers() - anonymous !== 1) return
                if (await claimAdminOnce(context, firstUserKey, user.id, grant) && endpoint) grantedContexts.add(endpoint.context)
              },
            },
          },
        },
      },
    }),
  }
}
