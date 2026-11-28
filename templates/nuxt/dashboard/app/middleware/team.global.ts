import { isTeamMember } from "~~/shared/team"

export default defineNuxtRouteMiddleware(async (to) => {
  if (to.path !== "/dashboard" && !to.path.startsWith("/dashboard/")) return
  const { refresh } = useUserSession()
  const session = await refresh()
  if (!session?.user) return navigateTo({ path: "/login", query: { redirect: to.fullPath } })
  if (!isTeamMember(session.user)) return navigateTo("/team-access")
})
