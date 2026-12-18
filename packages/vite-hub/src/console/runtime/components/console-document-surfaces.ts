import { computed, h, ref, type FunctionalComponent } from "vue"
import type { Workbench, WorkbenchSurface } from "@vite-hub/ui"
import Icon from "./console-icon.vue"

const surfaceIcon = (name: string): FunctionalComponent => (_props, { attrs }) => h(Icon, { ...attrs, name })
const liveTab = { id: "browser", label: "Live", icon: surfaceIcon("i-lucide-globe"), pinned: true }
const socialTab = { id: "social", label: "Social media", icon: surfaceIcon("i-lucide-share-2") }
const outlineTab = { id: "outline", label: "Outline", icon: surfaceIcon("i-lucide-list-tree"), shortcut: "o" }
const historyTab = { id: "history", label: "History", icon: surfaceIcon("i-lucide-history"), shortcut: "h" }

export function useDocumentPanel(available: () => { live: boolean, social: boolean, outline: boolean, history: boolean }) {
  const workbench = ref<InstanceType<typeof Workbench>>()
  const panelOpen = ref(false)
  const activeSurface = ref<string | null>(null)
  const userClosedPanel = ref(false)
  const workbenchSurfaces = computed(() => {
    const options = available()
    const items: WorkbenchSurface[] = []
    if (options.live) items.push(liveTab)
    if (options.social) items.push(socialTab)
    if (options.outline) items.push(outlineTab)
    if (options.history) items.push(historyTab)
    return items
  })

  const pillSurfaces = computed(() => available().live ? [liveTab] : workbenchSurfaces.value)

  function onPanelOpenChange(open: boolean) {
    panelOpen.value = open
    userClosedPanel.value = !open
    if (open && !activeSurface.value) activeSurface.value = workbenchSurfaces.value[0]?.id ?? null
  }

  function onPillSurface(id: string) {
    if (panelOpen.value && activeSurface.value === id) return onPanelOpenChange(false)
    userClosedPanel.value = false
    workbench.value?.openSurface(id)
  }

  return { workbench, panelOpen, activeSurface, pillSurfaces, workbenchSurfaces, userClosedPanel, onPanelOpenChange, onPillSurface }
}
