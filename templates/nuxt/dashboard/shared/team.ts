// The one team rule. server/auth.ts applies it to every /api route that is not public.
export function isTeamMember(user: unknown) {
  if (typeof user !== "object" || user === null || !("role" in user) || typeof user.role !== "string") return false
  const roles = user.role.split(",")
  return roles.includes("team") || roles.includes("admin")
}
