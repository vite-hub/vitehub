/*
 * A remote project has no authority over the Console page until the signed-in person trusts its link.
 * Identity comes from the Console account and the active transport, never from project.get or section metadata.
 */
import { computed, ref, watch, type ComputedRef, type Ref } from "vue"

import { consoleProject, isRemoteProject } from "./project.ts"
import { useConsoleProjects } from "./project-session.ts"

type ViewerAccess = { key: string, url: string } | undefined

function viewerAccess(): ViewerAccess {
  const projects = useConsoleProjects()
  if (projects.mode === "embedded" && !isRemoteProject()) return { key: "", url: "" }
  const account = projects.account.value
  const current = projects.current.value
  const link = account?.projects.find(project => project.id === current?.id)
  const target = consoleProject()
  if (!account || !link?.publicKey || !target.remote || target.origin || target.base !== `/p/${encodeURIComponent(link.id)}`) return
  const key = JSON.stringify([account.user.id, account.teamId, link.id, link.url, link.publicKey])
  return { key: `vitehub.console.viewers:${key}`, url: link.url }
}

export function useViewerTrust(): { access: ComputedRef<ViewerAccess>, enabled: Ref<boolean>, remember: (trusted: boolean) => void } {
  const access = computed(viewerAccess)
  const enabled = ref(false)
  watch(access, value => {
    try {
      enabled.value = !!value && (!value.key || localStorage.getItem(value.key) === "trusted")
    } catch {
      enabled.value = false
    }
  }, { immediate: true, flush: "sync" })

  function remember(trusted: boolean) {
    const key = access.value?.key
    if (!key) return
    enabled.value = trusted
    try {
      if (trusted) localStorage.setItem(key, "trusted")
      else localStorage.removeItem(key)
    } catch {
      return
    }
  }
  return { access, enabled, remember }
}
