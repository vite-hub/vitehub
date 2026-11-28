export function isTeamMember(user: unknown) {
  return typeof user === "object" && user !== null && "role" in user
    && typeof user.role === "string" && user.role.split(",").includes("admin")
}
