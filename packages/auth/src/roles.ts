/** One role or a list of roles. A user with any of them passes. */
export type AuthRole = string | readonly string[]

/**
 * Whether `user.role` has one of `roles`. Better Auth's `admin()` plugin stores the roles of a user as one string,
 * separated by commas, such as `"team,admin"`.
 */
export function hasRole(user: unknown, roles: AuthRole): boolean {
  const role: unknown = typeof user === "object" && user !== null ? Reflect.get(user, "role") : undefined
  if (typeof role !== "string") return false
  const wanted = typeof roles === "string" ? [roles] : roles
  return role.split(",").some(name => wanted.includes(name.trim()))
}

/** Whether `value` is a role or a non-empty list of roles, each a non-empty string without a comma. */
export function isAuthRole(value: unknown): value is AuthRole {
  const isName = (name: unknown) => typeof name === "string" && name.trim() === name && name !== "" && !name.includes(",")
  return isName(value) || (Array.isArray(value) && value.length > 0 && value.every(isName))
}
