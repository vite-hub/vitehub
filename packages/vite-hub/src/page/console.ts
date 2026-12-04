// The Console tool of the page tools pill. The ViteHub Console serves it at `/page/<version>/page-tool.js`. It is the
// item "Open in the Console" of the pill's menu: it opens this app in that Console in a new tab, at the Content document.
import { viteHubPillButtonStyles } from "@vite-hub/internal/runtime/page-tools-shared"

import { consolePageLink, consoleScriptSource } from "./console-link.ts"

import type { ViteHubPageToolContext, ViteHubPageToolModule } from "@vite-hub/internal/runtime/page-tools-loader"

type ContextOfAnyLoaderVersion = Omit<ViteHubPageToolContext, "menu"> & Partial<Pick<ViteHubPageToolContext, "menu">>

/** Lucide `arrow-up-right`: the link opens a new tab. */
const newTabPath = "M7 7h10v10M7 17 17 7"
const newTabIcon = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${newTabPath}"/></svg>`

function drawBarButtonForLoaderWithoutMenu(bar: HTMLElement, label: string, open: () => void) {
  const shadow = bar.attachShadow({ mode: "open" })
  const style = document.createElement("style")
  style.textContent = viteHubPillButtonStyles
  const button = document.createElement("button")
  button.type = "button"
  button.title = "Open this app in the ViteHub Console, in a new tab"
  button.textContent = label
  button.dataset.motionPress = ""
  button.insertAdjacentHTML("beforeend", newTabIcon)
  button.addEventListener("click", open)
  shadow.append(style, button)
}

const start: ViteHubPageToolModule["default"] = ({ bar, tool, menu, onOpen }: ContextOfAnyLoaderVersion) => {
  const { base, consoleOrigin } = consoleScriptSource(import.meta.url)
  // A page origin that the Console cannot open, such as `http:` on a LAN address, gets no item.
  if (!consolePageLink(location.origin, base, [], consoleOrigin)) return
  const open = () => {
    const fields = [...document.querySelectorAll("[data-content-field]")].map(element => element.getAttribute("data-content-field") ?? "")
    const href = consolePageLink(location.origin, base, fields, consoleOrigin)
    if (href) window.open(href, "_blank", "noopener")
  }
  // Another tool opens the Console through the loader, as the item does.
  onOpen(open)
  if (menu) menu([{ id: "console", label: "Open in the Console", icon: newTabPath, press: open }])
  else drawBarButtonForLoaderWithoutMenu(bar, tool.label, open)
}

export default start
