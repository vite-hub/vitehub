import { isTeamMember } from "~~/shared/team"

export default defineNuxtRouteMiddleware(async (to) => {
  if (to.path !== "/dashboard" && !to.path.startsWith("/dashboard/")) return
  const { user, ready, refresh } = useUserSession()
  const current = ready.value ? user.value : (await refresh())?.user
  if (!current) return navigateTo({ path: "/login", query: { redirect: to.fullPath } })
  if (!isTeamMember(current)) return navigateTo("/team-access")
})
