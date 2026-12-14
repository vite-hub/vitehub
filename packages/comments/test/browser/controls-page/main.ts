import { mountViteHubPageActions, type ViteHubPageAction } from "../../../../internal/src/runtime/page-actions.ts"
import { mountViteHubPagePill, viteHubPageSvgIcon } from "../../../../internal/src/runtime/page-pill.ts"
import { createViteHubPageWindow } from "../../../../internal/src/runtime/page-tools-window.ts"
import start from "../../../src/overlay/index.ts"

const controller = new AbortController()
const query = new URLSearchParams(location.search)
const legacyLoader = query.has("legacy-loader")
const signedIn = query.has("signed-in")
const pill = mountViteHubPagePill({
  name: "vitehub-pill",
  label: "ViteHub tools",
  mark: viteHubPageSvgIcon("0 0 20 18", "M19.734 8.156 15.576.844A1.66 1.66 0 0 0 14.135 0H5.819C5.226 0 4.677.32 4.38.844L.222 8.156a1.71 1.71 0 0 0 0 1.688l4.158 7.312c.297.523.846.844 1.439.844h8.316c.593 0 1.142-.32 1.438-.844l4.158-7.312c.3-.523.3-1.165.003-1.688Z", { fill: "currentColor" }),
  slots: legacyLoader ? ["comments"] : ["comments", "vitehub-actions", "vitehub-account"],
  storage: { collapsed: "controls-test-collapsed", dock: "controls-test-dock" },
  exit: { label: "Turn off ViteHub tools", press: () => {} },
  signal: controller.signal,
})
const bar = document.createElement("vitehub-tool")
bar.slot = "comments"
if (legacyLoader) {
  bar.style.setProperty("--vitehub-pill-glass", "initial")
  bar.style.setProperty("--vitehub-pill-radius", "initial")
  bar.style.setProperty("--vitehub-pill-shadow", "initial")
}
pill.append(bar)
function sharedActions() {
  const actionsBar = document.createElement("vitehub-actions")
  actionsBar.slot = "vitehub-actions"
  const menuBar = document.createElement("vitehub-account")
  menuBar.slot = "vitehub-account"
  pill.append(actionsBar, menuBar)
  let actions: readonly ViteHubPageAction[] = []
  const menu = mountViteHubPageActions({
    ...(signedIn ? { account: { name: "Maxi", email: "maxi@example.com", signOut: "/sign-out" } } : {}),
    bar: actionsBar,
    menu: menuBar,
    storage: "controls-test-layout",
    actions: () => actions.map(action => ({ ...action, id: `comments.${action.id}` })),
    items: () => signedIn ? [[{ id: "console", label: "Open in the Console", press() {} }]] : [],
    signal: controller.signal,
  })
  return (items: readonly ViteHubPageAction[]) => {
    actions = items
    menu.update()
  }
}
start({
  tool: { id: "comments", label: "Comments", icon: "i-lucide-message-square-text", script: "/overlay.js" },
  bar,
  signal: controller.signal,
  open: false,
  exit() {},
  onOpen() {},
  ...(legacyLoader ? {} : { actions: sharedActions() }),
  beforeExit() {},
  openTool: async () => false,
  createWindow: (options: Parameters<typeof createViteHubPageWindow>[0]) => {
    const window = createViteHubPageWindow({ ...options, signal: controller.signal })
    if (!legacyLoader) return window
    return { body: window.body, show: window.show, hide: window.hide, destroy: window.destroy }
  },
} as unknown as Parameters<typeof start>[0])
