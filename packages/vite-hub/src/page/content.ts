import { viteHubPillButtonStyles } from "@vite-hub/internal/runtime/page-tools-shared"

import { consoleScriptSource } from "./console-link.ts"
import { asksForPublished, contentDraftUrl, contentPageView, contentPublishedUrl } from "./content-view.ts"

import type { ViteHubPageToolModule } from "@vite-hub/internal/runtime/page-tools-loader"
import type { ContentPageView } from "./content-view.ts"

const tabStyles = `:host{display:flex;flex-direction:var(--vitehub-pill-flow,row);gap:2px}${viteHubPillButtonStyles}`

const labels: Record<ContentPageView, { text: string, title: string }> = {
  draft: { text: "Draft", title: "Show the saved draft of this page. Only people with access to the draft see it." },
  published: { text: "Published", title: "Show this page as guests see it." },
}

const start: ViteHubPageToolModule["default"] = ({ createTab, linked }) => {
  const { base, consoleOrigin } = consoleScriptSource(import.meta.url)
  const fields = [...document.querySelectorAll("[data-content-field]")].map(element => element.getAttribute("data-content-field") ?? "")
  const draft = contentDraftUrl(location.origin, base, fields, consoleOrigin)
  if (!draft) return
  const view = contentPageView(location.search)
  if (linked && view === "published" && !asksForPublished(location.search)) {
    location.assign(draft)
    return
  }
  const tab = createTab()
  const shadow = tab.attachShadow({ mode: "open" })
  const style = document.createElement("style")
  style.textContent = tabStyles
  const group = document.createElement("div")
  group.role = "group"
  group.ariaLabel = "Content view"
  group.style.display = "contents"
  const button = (target: ContentPageView, go: () => void) => {
    const element = document.createElement("button")
    element.type = "button"
    element.textContent = labels[target].text
    element.title = labels[target].title
    element.dataset.motionPress = ""
    element.setAttribute("aria-pressed", String(view === target))
    element.addEventListener("click", () => { if (view !== target) go() })
    return element
  }
  group.append(
    button("draft", () => location.assign(draft)),
    button("published", () => location.assign(contentPublishedUrl(location.href))),
  )
  shadow.append(style, group)
}

export default start
