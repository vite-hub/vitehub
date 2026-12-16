import { contentPreviewFrameParameter } from "@vite-hub/content/client"
import { contentDraftCheckEvent, contentDraftHoldAttribute, contentDraftSessionKey, contentPageToolId, viteHubPageToolsQuery, viteHubPillButtonStyles, viteHubPillNoticeColor } from "@vite-hub/internal/runtime/page-tools-shared"

import { consoleScriptSource } from "./console-link.ts"
import { asksForPublished, contentDraftUrl, contentPageView, contentPublishedUrl, readContentDraftCheck, readContentDraftSession } from "./content-view.ts"

import type { ViteHubPageToolContext, ViteHubPageToolModule } from "@vite-hub/internal/runtime/page-tools-loader"
import type { ContentDraftSession, ContentPageView } from "./content-view.ts"

type ContextOfAnyLoaderVersion = Omit<ViteHubPageToolContext, "notice" | "actions"> & Partial<Pick<ViteHubPageToolContext, "notice" | "actions">>

const switchStyles = `${viteHubPillButtonStyles}
i{flex:none;width:6px;height:6px;margin-right:2px;border-radius:50%}
button[data-chosen] i{background:${viteHubPillNoticeColor}}`

const labels: Record<ContentPageView, { text: string, title: string }> = {
  draft: { text: "Draft", title: "Show the saved draft of this page. Only people with access to the draft see it." },
  published: { text: "Published", title: "Show this page as guests see it." },
}

const draftNotice = "This page shows a draft"
const draftPath = "M12.5 22H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v9.5M14 2v4a2 2 0 0 0 2 2h4M13.38 15.63a1 1 0 1 0-3-3l-5.02 5a2 2 0 0 0-.5.86l-.84 2.87a.5.5 0 0 0 .62.62l2.87-.84a2 2 0 0 0 .86-.5z"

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
  catch {
    // Storage may be disabled or full; scroll restoration is best-effort.
  }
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
  catch {
    // Storage may be unavailable; still restore the parsed scroll position below.
  }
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
  const page = new URL(location.href)
  page.searchParams.set(viteHubPageToolsQuery, contentPageToolId)
  const form = document.createElement("form")
  form.method = "post"
  form.action = page.href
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

function watchDraft(session: ContentDraftSession, reopen: string, signal: AbortSignal): void {
  let accepted = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  const check = async () => {
    timer = undefined
    if (running || document.hidden || signal.aborted) return
    if (document.documentElement.hasAttribute(contentDraftHoldAttribute)) {
      timer = setTimeout(check, checkInterval)
      return
    }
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
    if (signal.aborted) return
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
  }, { signal })
  addEventListener(contentDraftCheckEvent, () => {
    if (running) return
    clearTimeout(timer)
    void check()
  }, { signal })
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true })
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

function start({ actions, bar, createTab, linked, notice, signal }: ContextOfAnyLoaderVersion, scriptUrl = import.meta.url): void {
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
    watchDraft(session, draft, signal)
  }
  if (view === "draft") notice?.(draftNotice)
  if (actions) {
    actions([{
      id: "draft",
      label: labels.draft.text,
      icon: draftPath,
      title: labels.draft.title,
      named: true,
      pressed: view === "draft",
      press: () => location.assign(view === "draft" ? contentPublishedUrl(location.href) : draft),
    }])
    return
  }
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
