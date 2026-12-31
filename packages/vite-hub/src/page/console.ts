/**
 * The Console tool of the page pill: **Open in the Console** opens the Console in a new tab. **Edit this page**, shown
 * when the page has a document, opens the Console editor of that document in a window of the pill. The frame cannot sign
 * in. When the Console says it is unavailable, or says nothing in time (an old Console, a blocked frame or blocked
 * cookies), the window gives way to the Console in a new tab. While the window is open, the Content tool does not reload
 * the page for a new draft; it checks once when the window closes, if the editor saved a change.
 */
import { contentDraftCheckEvent, contentDraftHoldAttribute, viteHubPillButtonStyles } from "@vite-hub/internal/runtime/page-tools-shared"
import { readConsoleEmbedMessage } from "@vite-hub/runtime/internal/console"

import { consoleEditorEmbedLink, consolePageLink, consoleScriptSource } from "./console-link.ts"

import type { ViteHubPageToolContext, ViteHubPageToolModule } from "@vite-hub/internal/runtime/page-tools-loader"

type ContextOfAnyLoaderVersion = Omit<ViteHubPageToolContext, "menu"> & Partial<Pick<ViteHubPageToolContext, "menu">>

const newTabPath = "M7 7h10v10M7 17 17 7"
const editPath = "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"
const newTabIcon = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${newTabPath}"/></svg>`

const frameReadyTimeout = 10_000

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

function contentFields(): string[] {
  return [...document.querySelectorAll("[data-content-field]")].map(element => element.getAttribute("data-content-field") ?? "")
}

function editInWindow({ createWindow, bar, signal }: Pick<ViteHubPageToolContext, "createWindow" | "bar" | "signal">, base: string, consoleOrigin: string): () => void {
  const fullLink = () => consolePageLink(location.origin, base, contentFields(), consoleOrigin)
  const root = document.documentElement
  let edited = false
  let shown = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const release = () => {
    shown = false
    clearTimeout(timer)
    root.removeAttribute(contentDraftHoldAttribute)
    if (edited) dispatchEvent(new Event(contentDraftCheckEvent))
    edited = false
  }
  const frame = document.createElement("iframe")
  frame.title = "Console editor"
  frame.referrerPolicy = "no-referrer"
  const pageWindow = createWindow({ id: "console-editor", title: "Edit this page", trigger: bar, href: fullLink, onHide: release })
  const giveWay = () => {
    frame.remove()
    const href = fullLink()
    if (!href) return
    if (navigator.userActivation.isActive) {
      pageWindow.hide()
      globalThis.open(href, "_blank", "noopener")
      return
    }
    const link = document.createElement("a")
    link.href = href
    link.target = "_blank"
    link.rel = "noopener"
    link.textContent = "Open the Console in a new tab"
    const notice = document.createElement("p")
    notice.style.cssText = "margin:0;padding:16px"
    notice.append("The editor cannot open in this window. ", link)
    pageWindow.body.replaceChildren(notice)
  }
  addEventListener("message", (message) => {
    if (!shown || message.source !== frame.contentWindow) return
    const event = readConsoleEmbedMessage(message, consoleOrigin)
    if (event === "ready") clearTimeout(timer)
    else if (event === "unavailable") giveWay()
    else if (event === "saved") edited = true
  }, { signal })
  signal.addEventListener("abort", release, { once: true })
  return () => {
    const embed = consoleEditorEmbedLink(location.origin, base, contentFields(), consoleOrigin)
    if (!embed) return
    pageWindow.body.replaceChildren(frame)
    frame.src = embed
    clearTimeout(timer)
    timer = setTimeout(giveWay, frameReadyTimeout)
    shown = true
    root.setAttribute(contentDraftHoldAttribute, "")
    pageWindow.show()
  }
}

const start: ViteHubPageToolModule["default"] = (context: ContextOfAnyLoaderVersion) => {
  const { bar, tool, menu, onOpen } = context
  const { base, consoleOrigin } = consoleScriptSource(import.meta.url)
  if (!consolePageLink(location.origin, base, [], consoleOrigin)) return
  const open = () => {
    const href = consolePageLink(location.origin, base, contentFields(), consoleOrigin)
    if (href) window.open(href, "_blank", "noopener")
  }
  onOpen(open)
  if (!menu) return drawBarButtonForLoaderWithoutMenu(bar, tool.label, open)
  const items = [{ id: "console", label: "Open in the Console", icon: newTabPath, press: open }]
  if (consoleEditorEmbedLink(location.origin, base, contentFields(), consoleOrigin)) {
    const edit = editInWindow(context, base, consoleOrigin)
    items.unshift({ id: "console-edit", label: "Edit this page", icon: editPath, press: edit })
    if (context.open) edit()
  }
  menu(items)
}

export default start
