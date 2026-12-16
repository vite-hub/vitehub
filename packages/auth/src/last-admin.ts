/**
 * Owns the last-admin guard: Auth refuses to remove the admin role from the last admin of `admin()`, and refuses to
 * delete that user. Callers rely on these rules: the check runs in Better Auth's user hooks, so `setRole`,
 * `adminUpdateUser`, and `removeUser` all pass through it. It counts users with an `adminRoles` role, and it is off
 * when `admin({ adminUserIds })` names admins, because such an admin does not need the role. It does not guard
 * against two admins that lose the role at the same moment.
 */
import { APIError } from "better-auth/api"
import { adminOption, hasAdminUserIds } from "./admins.ts"
import { authErrorDiagnostics } from "./error-diagnostics.ts"

import type { AuthContext, BetterAuthPlugin, Where } from "better-auth"

export const lastAdminPluginId = "vitehub-last-admin"

/** The `where` clauses that match a user with one of `roles` in the comma-separated `role` field. */
export function adminRoleFilter(roles: readonly string[]): Where[] {
  return roles.flatMap((role): Where[] => [
    { field: "role", value: role, connector: "OR" },
    { field: "role", value: `${role},`, operator: "starts_with", connector: "OR" },
    { field: "role", value: `,${role}`, operator: "ends_with", connector: "OR" },
    { field: "role", value: `,${role},`, operator: "contains", connector: "OR" },
  ])
}

function adminRoles(admin: BetterAuthPlugin): string[] {
  const roles = adminOption(admin, "adminRoles") ?? ["admin"]
  const names = Array.isArray(roles) ? roles : typeof roles === "string" ? roles.split(",") : []
  return names.filter((name): name is string => typeof name === "string").map(name => name.trim()).filter(Boolean)
}

export function createLastAdminPlugin(plugins: readonly BetterAuthPlugin[]): BetterAuthPlugin | undefined {
  const admin = plugins.find(plugin => plugin.id === "admin")
  if (!admin) return undefined
  if (hasAdminUserIds(plugins)) return undefined
  const roles = adminRoles(admin)
  const hasAdminRole = (role: unknown) => typeof role === "string" && role.split(",").some(name => roles.includes(name.trim()))
  const refuse = () => {
    const error = authErrorDiagnostics.AUTH_LAST_ADMIN_PROTECTED()
    return new APIError("BAD_REQUEST", { code: error.code, message: error.why })
  }
  const assertAnotherAdmin = async (context: AuthContext, userId: string) => {
    const admins = await context.adapter.findMany<{ id: string }>({ model: "user", where: adminRoleFilter(roles), limit: 2 })
    if (!admins.some(user => user.id !== userId)) throw refuse()
  }
  return {
    id: lastAdminPluginId,
    init: (context: AuthContext) => ({
      options: {
        databaseHooks: {
          user: {
            update: {
              before: async (data, endpoint) => {
                const body: unknown = endpoint?.body
                const userId = body !== null && typeof body === "object" ? Reflect.get(body, "userId") : undefined
                if (typeof userId !== "string" || !("role" in data) || hasAdminRole(data.role)) return
                const current = await context.internalAdapter.findUserById(userId)
                if (current && hasAdminRole(Reflect.get(current, "role"))) await assertAnotherAdmin(context, userId)
              },
            },
            delete: {
              before: async (user) => {
                if (hasAdminRole(Reflect.get(user, "role"))) await assertAnotherAdmin(context, user.id)
              },
            },
          },
        },
      },
    }),
  }
}
