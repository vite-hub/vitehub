import { contentPreviewFrameParameter } from "@vite-hub/content/client"
import { contentDraftSessionKey, viteHubPillButtonStyles, viteHubPillNoticeColor } from "@vite-hub/internal/runtime/page-tools-shared"

import { consoleScriptSource } from "./console-link.ts"
import { asksForPublished, contentDraftUrl, contentPageView, contentPublishedUrl, readContentDraftCheck, readContentDraftSession } from "./content-view.ts"

import type { ViteHubPageToolContext, ViteHubPageToolModule } from "@vite-hub/internal/runtime/page-tools-loader"
import type { ContentDraftSession, ContentPageView } from "./content-view.ts"

type ContextOfAnyLoaderVersion = Omit<ViteHubPageToolContext, "notice"> & Partial<Pick<ViteHubPageToolContext, "notice">>

const switchStyles = `${viteHubPillButtonStyles}
i{flex:none;width:6px;height:6px;margin-right:2px;border-radius:50%}
button[data-chosen] i{background:${viteHubPillNoticeColor}}`

const labels: Record<ContentPageView, { text: string, title: string }> = {
  draft: { text: "Draft", title: "Show the saved draft of this page. Only people with access to the draft see it." },
  published: { text: "Published", title: "Show this page as guests see it." },
}

const draftNotice = "This page shows a draft"

const checkInterval = 3000
const scrollKey = `${contentDraftSessionKey}-scroll`

function stored(key: string): string | null {
  try {
    return sessionStorage.getItem(key)
  }
  catch {
    return null
  }
}

function store(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value)
  }
  catch {}
}

function keepScroll(): void {
  store(scrollKey, JSON.stringify({ path: location.pathname, x: scrollX, y: scrollY }))
}

function restoreScroll(): void {
  const value = stored(scrollKey)
  if (value === null) return
  try {
    sessionStorage.removeItem(scrollKey)
  }
  catch {}
  let scroll: unknown
  try {
    scroll = JSON.parse(value)
  }
  catch {
    return
  }
  const [path, x, y] = ["path", "x", "y"].map((name): unknown => Reflect.get(Object(scroll), name))
  if (path === location.pathname && typeof x === "number" && typeof y === "number") scrollTo(x, y)
}

function frameForm(session: ContentDraftSession): URLSearchParams {
  return new URLSearchParams({ [contentPreviewFrameParameter]: JSON.stringify({ token: session.token }) })
}

function showDraft(session: ContentDraftSession, etag: string): void {
  store(contentDraftSessionKey, JSON.stringify({ ...session, etag }))
  keepScroll()
  const form = document.createElement("form")
  form.method = "post"
  form.action = location.href
  form.hidden = true
  for (const [name, value] of frameForm(session)) {
    const input = document.createElement("input")
    input.type = "hidden"
    input.name = name
    input.value = value
    form.append(input)
  }
  document.body.append(form)
  form.submit()
}

function watchDraft(session: ContentDraftSession, reopen: string): void {
  let accepted = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  const check = async () => {
    timer = undefined
    if (running || document.hidden) return
    running = true
    const response = await fetch(location.href, {
      method: "POST",
      body: frameForm(session),
      headers: { "if-none-match": session.etag },
      cache: "no-store",
      credentials: "same-origin",
      redirect: "manual",
    }).catch(() => undefined)
    running = false
    response?.body?.cancel().catch(() => undefined)
    const result = response ? readContentDraftCheck(response.status, response.headers.get("etag"), session.etag) : { kind: "unknown" as const }
    if (result.kind === "changed") return showDraft(session, result.etag)
    if (result.kind === "expired") {
      if (!accepted) return
      keepScroll()
      return location.replace(reopen)
    }
    if (result.kind === "same") accepted = true
    else if (response?.status === 200) return
    timer = setTimeout(check, checkInterval)
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || timer !== undefined || running) return
    void check()
  })
  timer = setTimeout(check, checkInterval)
}

const marksDocs = "https://vitehub.dev/docs/content/server-api#field-addresses"

function showMissingMarks(tab: HTMLElement): void {
  const shadow = tab.attachShadow({ mode: "open" })
  const style = document.createElement("style")
  style.textContent = ":host{display:block;max-width:min(32rem,90vw);padding:0 8px;white-space:normal}a{color:inherit;text-decoration:underline}"
  const link = document.createElement("a")
  link.href = marksDocs
  link.target = "_blank"
  link.rel = "noopener"
  link.textContent = "Read how"
  shadow.append(style, "This page has no content marks. Bind contentField() on the elements that show the document. ", link)
}

function start({ bar, createTab, linked, notice }: ContextOfAnyLoaderVersion, scriptUrl = import.meta.url): void {
  const { base, consoleOrigin } = consoleScriptSource(scriptUrl)
  const fields = [...document.querySelectorAll("[data-content-field]")].map(element => element.getAttribute("data-content-field") ?? "")
  const draft = contentDraftUrl(location.origin, base, fields, consoleOrigin)
  const view = contentPageView(location.search)
  if (!draft) {
    if (fields.length === 0 && (linked || view === "draft")) showMissingMarks(createTab())
    return
  }
  if (linked && view === "published" && !asksForPublished(location.search)) {
    location.assign(draft)
    return
  }
  const session = view === "draft" ? readContentDraftSession(stored(contentDraftSessionKey), fields) : undefined
  if (session) {
    restoreScroll()
    watchDraft(session, draft)
  }
  if (view === "draft") notice?.(draftNotice)
  const shadow = bar.attachShadow({ mode: "open" })
  const style = document.createElement("style")
  style.textContent = switchStyles
  const group = document.createElement("div")
  group.role = "group"
  group.setAttribute("aria-label", "Content view")
  group.style.display = "contents"
  const button = (target: ContentPageView, go: () => void) => {
    const element = document.createElement("button")
    element.type = "button"
    if (target === "draft") element.append(document.createElement("i"))
    element.append(labels[target].text)
    element.title = labels[target].title
    element.dataset.motionPress = ""
    element.toggleAttribute("data-chosen", view === target)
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

export default start satisfies ViteHubPageToolModule["default"]
