import { viteHubPageSessionHandoffKey, viteHubPageSessionUrl, viteHubPageToolsHintCookie, viteHubPageToolsMarker, viteHubPageToolsQuery, viteHubPageToolsWanted } from "./page-tools-gate.ts"

import type { ViteHubPageMenuItem } from "./page-account.ts"
import type { ViteHubPageAction } from "./page-actions.ts"
import type { ViteHubPageSession, ViteHubPageToolInfo } from "./page-tools-shared.ts"
import type { ViteHubPageToolsDock, ViteHubPageWindow, ViteHubPageWindowOptions } from "./page-tools-window.ts"

export { viteHubPageToolsEdgeAt } from "./page-pill.ts"
export type { ViteHubPageMenuItem } from "./page-account.ts"
export type { ViteHubPageAction } from "./page-actions.ts"

/** What the loader gives to the default export of a tool module. */
export interface ViteHubPageToolContext {
  tool: ViteHubPageToolInfo
  /**
   * The tool's segment in the pill: a `<vitehub-tool slot="<tool id>">` element. Attach a shadow root to it and draw the
   * tool's controls there, so their CSS stays apart from the pill and from other tools. Inherited styles, such as the
   * pill's text color, font, dark `color-scheme`, and `--vitehub-pill-*` colors, reach it. `--vitehub-pill-flow` is the
   * `flex-direction` for a row of controls: `column` when the pill docks to the left or right edge. Use
   * `viteHubPillButtonStyles` from `page-tools-shared` for its buttons, so every segment matches. The pill hides a segment
   * that is still empty when the default export returns. Set `bar.hidden` to hide or show it later.
   */
  bar: HTMLElement
  /** Aborts when the tool must stop, such as after `exit()`. The loader then also calls the cleanup function. */
  signal: AbortSignal
  /** Whether the tool should open on startup, through query selection, activation, or restored state. */
  open: boolean
  /**
   * Whether a link picked this tool: `?vitehub=<tool id>`, or the tool's own `param`, such as `?comment=3`. A tool with
   * a main action starts it, as Comments turns comment mode on. The loader removes `?vitehub` from the address once the
   * tools start, so read this flag, not the address. The tool's own `param` stays for the tool to read and remove.
   */
  linked: boolean
  createWindow(options: Omit<ViteHubPageWindowOptions, "signal">): ViteHubPageWindow
  /**
   * Adds a tab to the pill: a `<vitehub-tab slot="tab">` that stands on the bar's inner side, like a tab on top of a chat
   * box, and grows out from under the bar. Use it for a state of this page that the person must keep in view. Draw it like
   * `bar`, in its own shadow root. It goes away with the tool, or when you remove it.
   */
  createTab(): HTMLElement
  /**
   * Sets the notice of this tool: a state of the page that the person must not miss, such as `This page shows a draft`.
   * While the pill is collapsed, its mark has an orange dot, and the name of the mark ends with the text. Show the state
   * in `bar` too, because the dot goes away when the pill opens. `undefined` removes the notice, and so does a stop of
   * the tool.
   */
  notice(text: string | undefined): void
  openTool(id: string, path?: string): Promise<boolean>
  /**
   * Sets the actions of this tool. Each call replaces them. The pill draws each action in the bar or in its "More" menu,
   * where the person puts it with "Customize pill…", and where the action's `bar` puts it by default. Give the bar by
   * default only to the tool's main action. An action's `id` is unique in the tool. A tool that only has actions and
   * draws nothing in `bar` has no segment.
   */
  actions(actions: readonly ViteHubPageAction[]): void
  /**
   * Sets actions of this tool that are in the menu by default, as `actions` without `bar`. A `checked` item is a
   * `pressed` action. Each call replaces the tool's menu items.
   */
  menu(items: readonly ViteHubPageMenuItem[]): void
  onOpen(handler: (path?: string) => void): void
  beforeExit(check: () => boolean): void
  /**
   * Turns the page tools off for this browser: removes the query, stops every tool, and leaves a small ViteHub mark
   * where the pill was, on this page and the next ones, that turns them on again. The pill's exit button calls it, so a
   * tool does not draw its own.
   */
  exit(): void
}

/** The module at the `script` URL of a tool. The default export mounts the tool and can return a cleanup function. */
export interface ViteHubPageToolModule {
  default(context: ViteHubPageToolContext): void | (() => void)
}

export interface PageToolsPill {
  name: string
  label: string
  off: string
  collapsed: string
  dock: string
  initialDock?: ViteHubPageToolsDock
}

function storedOff(key: string): boolean {
  try { return localStorage.getItem(key) === "1" }
  catch { return false }
}

function startedScripts(key: string): string[] {
  try {
    const scripts: unknown = JSON.parse(localStorage.getItem(key) ?? "[]")
    return Array.isArray(scripts) ? scripts.filter(script => typeof script === "string") : []
  }
  catch {
    return []
  }
}

function preloadScript(script: string): void {
  const link = document.createElement("link")
  link.rel = "modulepreload"
  link.href = script
  const nonce = document.querySelector<HTMLScriptElement>(`script[${viteHubPageToolsMarker}]`)?.nonce
  if (nonce) link.nonce = nonce
  document.head.append(link)
}

function hasViteHubPageTool(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false
  const tools: unknown = Reflect.get(value, "tools")
  return Array.isArray(tools) && tools.some((tool) => {
    if (tool === null || typeof tool !== "object") return false
    const id: unknown = Reflect.get(tool, "id")
    const script: unknown = Reflect.get(tool, "script")
    return typeof id === "string" && id !== "" && typeof script === "string" && script !== ""
  })
}

function takeHandedSession(route: string, page: URL, activation: string | null): unknown {
  const key = Symbol.for(viteHubPageSessionHandoffKey)
  const handoff: unknown = Reflect.get(globalThis, key)
  Reflect.deleteProperty(globalThis, key)
  if (handoff === null || typeof handoff !== "object") return undefined
  const target = new URL(route, page)
  if (target.origin !== page.origin || target.search || Reflect.get(handoff, "route") !== target.pathname || Reflect.get(handoff, "page") !== page.pathname) return undefined
  if (Reflect.get(handoff, "open") !== (activation || undefined)) return undefined
  const raw: unknown = Reflect.get(handoff, "session")
  return hasViteHubPageTool(raw) ? raw : undefined
}

function clearStartedScripts(key: string): void {
  try { localStorage.setItem(key, "[]") }
  catch {
    // Storage access can fail in private browsing or restricted iframes.
  }
}

export interface LoadViteHubPageToolsOptions {
  /** Imports the script of a tool. Default: a dynamic `import()`. */
  load?: (script: string) => Promise<unknown>
  /**
   * The URL of the session route. Default: the session route next to this script, below the same app base. A function
   * gives the session itself, and the caller has already decided that this page wants the tools.
   */
  session?: string | (() => Promise<ViteHubPageSession>)
  pill?: PageToolsPill
  open?: string
}

/**
 * Asks the session route which tools this visitor may use, draws the pill, then starts each tool with its segment.
 * Without an allowed tool it does nothing more: the session route already set the hint cookie to `0`. The pill remains
 * while a tool is mounted or available to launch or retry. Returns those available tools.
 */
export async function loadViteHubPageTools(options: LoadViteHubPageToolsOptions = {}): Promise<ViteHubPageToolInfo[]> {
  return await startViteHubPageTools(options, false)
}

let running = new AbortController()

/**
 * Stops the pill, the tools, and the off mark of each load on this page, and removes them. Unlike the exit button, it
 * keeps the browser's choices. A page keeps its tools while it lives, so tests use it: call it before the test window
 * closes, so that no watcher of the page runs after the window is gone.
 */
export function stopViteHubPageTools(): void {
  running.abort()
  running = new AbortController()
}

async function startViteHubPageTools(options: LoadViteHubPageToolsOptions, turnedOn: boolean): Promise<ViteHubPageToolInfo[]> {
  const initialUrl = new URL(location.href)
  const query = initialUrl.searchParams
  const activation = query.get(viteHubPageToolsQuery)
  const given = typeof options.session === "function" ? options.session : undefined
  const sessionRoute = typeof options.session === "string" ? options.session : viteHubPageSessionUrl(import.meta.url)
  if (!given && !viteHubPageToolsWanted(location.search, document.cookie)) return []
  const { signal: stopped } = running
  const pillName = options.pill?.name ?? "vitehub-pill"
  const pillOff = options.pill?.off ?? "vitehub-tools-off"
  const selector = `${pillName}, ${pillOff}`
  const scriptsKey = `vitehub-tools-scripts:${sessionRoute}`
  let payload: { givenSession: ViteHubPageSession } | { rawSession: unknown, scriptsKey: string }
  try {
    if (given) {
      const givenSession = await given()
      if (givenSession.tools.length === 0) return []
      payload = { givenSession }
    }
    else {
      const handed = takeHandedSession(sessionRoute, initialUrl, activation)
      if (handed !== undefined) {
        document.cookie = viteHubPageToolsHintCookie(true)
        payload = { rawSession: handed, scriptsKey }
      }
      else {
        if (!storedOff(pillOff)) for (const script of startedScripts(scriptsKey)) preloadScript(script)
        const sessionUrl = new URL(sessionRoute, location.href)
        sessionUrl.searchParams.set("page", location.pathname)
        if (activation) sessionUrl.searchParams.set("open", activation)
        const response = await fetch(sessionUrl.origin === location.origin ? `${sessionUrl.pathname}${sessionUrl.search}` : sessionUrl.href, { credentials: "same-origin", headers: { accept: "application/json" } })
        if (!response.ok) return []
        const rawSession: unknown = await response.json()
        if (!hasViteHubPageTool(rawSession)) {
          clearStartedScripts(scriptsKey)
          return []
        }
        payload = { rawSession, scriptsKey }
      }
    }
  }
  catch {
    return []
  }
  if (stopped.aborted || document.querySelector(selector)) return []
  const { mountViteHubPageTools } = await import("./page-tools-runtime.ts")
  if (stopped.aborted || document.querySelector(selector)) return []
  return await mountViteHubPageTools({
    activation,
    ...payload,
    initialUrl,
    options,
    query,
    restart: () => startViteHubPageTools(options, true),
    sessionRoute,
    stopped,
    turnedOn,
  })
}
