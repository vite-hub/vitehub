import { h } from "vue"

import ConsoleSessionLoading from "../console-session-loading.vue"
import ConsoleState from "../console-state.vue"

export const sessionView = {
  delay: 0,
  loadingComponent: ConsoleSessionLoading,
  errorComponent: () => h(ConsoleState, {
    title: "Could not load this view",
    actions: [{ label: "Reload", onClick: () => window.location.reload() }],
  }),
}

export const inspectorView = {
  ...sessionView,
  loadingComponent: () => h(ConsoleSessionLoading, { surface: "inspector", maximizable: false }),
}
