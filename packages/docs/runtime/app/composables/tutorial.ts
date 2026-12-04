import { useCookie, useState } from "#imports"
import { docsTutorialNavigationCookie } from "#docs/navigation"
import { nextTick } from "vue"

export function useDocsSidebarExpanded() {
  return useCookie<boolean>(docsTutorialNavigationCookie, {
    default: () => false,
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  })
}

export const docsSidebarToggleIds = { show: "vh-docs-sidebar-show", hide: "vh-docs-sidebar-hide" } as const

export function useDocsSidebarToggle() {
  const expanded = useDocsSidebarExpanded()
  const focus = useState<string | null>("vh-docs-sidebar-focus", () => null)
  function focusMounted() {
    const id = focus.value
    focus.value = null
    if (id) document.getElementById(id)?.focus()
  }
  return {
    expanded,
    toggle(open: boolean) {
      focus.value = open ? docsSidebarToggleIds.hide : docsSidebarToggleIds.show
      expanded.value = open
      void nextTick(focusMounted)
    },
    focusMounted,
  }
}
