import { appearEffect, createSpring, installMotion, pressEffect, springs, writeMotionStyle } from "@vite-hub/ui/motion/core"

import { viteHubPageExitMenu } from "./page-account.ts"
import { mountViteHubPageActions } from "./page-actions.ts"
import { invariant } from "../invariant.ts"
import { closeViteHubPagePill, dragViteHubPageDock, mountViteHubPagePill, noteViteHubPagePill, storedViteHubPageDock, viteHubPageHexagonSize, viteHubPageMarkPath, viteHubPagePillStyles, viteHubPageSvgIcon, viteHubPillMotion } from "./page-pill.ts"
import { createViteHubPageWindow, dockViteHubPageWindows, hideViteHubPageWindows, viteHubPageWindowShown, watchViteHubPageWindows } from "./page-tools-window.ts"
import { keepViteHubPageToolAboveTopLayer } from "./page-top-layer.ts"
import type { ViteHubPageMenuItem } from "./page-account.ts"
import type { ViteHubPageAction } from "./page-actions.ts"
import type { ViteHubPageToolsDock, ViteHubPageWindow, ViteHubPageWindowOptions } from "./page-tools-window.ts"

export { viteHubPageToolsEdgeAt } from "./page-pill.ts"
export type { ViteHubPageMenuItem } from "./page-account.ts"
export type { ViteHubPageAction } from "./page-actions.ts"
import { readViteHubPageSession, viteHubPageSessionHandoffKey, viteHubPageSessionUrl, viteHubPageToolsHintCookie, viteHubPageToolsMarker, viteHubPageToolsQuery, viteHubPageToolsWanted, viteHubPillAttribute, viteHubPillButtonStyles } from "./page-tools-shared.ts"

import type { ViteHubPageSession, ViteHubPageToolInfo } from "./page-tools-shared.ts"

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

function startOf(module: unknown): ViteHubPageToolModule["default"] | undefined {
  const start: unknown = module !== null && typeof module === "object" ? Reflect.get(module, "default") : undefined
  // SAFETY: a page tool script exports its start function as default. The loader checks that it is a function.
  return start instanceof Function ? start as ViteHubPageToolModule["default"] : undefined
}

const offMarkStyles = `:host([off]){--vitehub-hex-h:14px;filter:drop-shadow(0 1px 2px rgb(0 0 0/25%))}
:host([off]) button{position:relative;display:block;width:var(--vitehub-hex-w);min-width:0;height:var(--vitehub-hex-h);padding:0;border-radius:4px;pointer-events:auto;cursor:grab;opacity:.55;transition:opacity 150ms ease-out}
:host([off][edge=bottom]) button{transform-origin:calc(var(--at) * 1%) 100%}
:host([off][edge=top]) button{transform-origin:calc(var(--at) * 1%) 0}
:host([off][edge=left]) button{transform-origin:0 calc(var(--at) * 1%)}
:host([off][edge=right]) button{transform-origin:100% calc(var(--at) * 1%)}
:host([off][closing]) button{opacity:1}
:host([off][dragging]) button{opacity:1;cursor:grabbing}
:host([off]) button::before{content:"";position:absolute;inset:-6px}
svg{display:block;width:100%;height:100%;overflow:visible;fill:rgb(17 17 17/92%);stroke:oklch(0.95 0 0);stroke-width:1px;vector-effect:non-scaling-stroke;transition:fill 150ms ease-out}
:host([off]) button:focus-visible{opacity:1}
:host([off][dragging]) svg{scale:none}
@media(hover:hover){:host([off]) button:hover{opacity:1;background:none}button:hover svg{fill:rgb(38 38 38/94%)}}
@media(any-pointer:coarse){:host([off]){--vitehub-hex-h:20px}:host([off]) button{min-width:0;height:var(--vitehub-hex-h)}:host([off]) button::before{inset:-10px}}
@media(prefers-reduced-motion:reduce){:host([off]) button,svg{transition:none}}`
const offKey = "vitehub-tools-off"

const collapsedKey = "vitehub-tools-collapsed"
const dockKey = "vitehub-tools-dock"

const accountSlot = "vitehub-account"
const actionsSlot = "vitehub-actions"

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

function takeHandedSession(route: string, page: URL, activation: string | null): ViteHubPageSession | undefined {
  const key = Symbol.for(viteHubPageSessionHandoffKey)
  const handoff: unknown = Reflect.get(globalThis, key)
  Reflect.deleteProperty(globalThis, key)
  if (handoff === null || typeof handoff !== "object") return undefined
  const target = new URL(route, page)
  if (target.origin !== page.origin || target.search || Reflect.get(handoff, "route") !== target.pathname || Reflect.get(handoff, "page") !== page.pathname) return undefined
  if (Reflect.get(handoff, "open") !== (activation || undefined)) return undefined
  const session = readViteHubPageSession(Reflect.get(handoff, "session"))
  return session.tools.length > 0 ? session : undefined
}

function rememberStartedScripts(key: string, tools: readonly ViteHubPageToolInfo[]): void {
  try { localStorage.setItem(key, JSON.stringify(tools.filter(tool => !tool.lazy).map(tool => tool.script))) }
  catch {}
}

function rememberOff(key: string, off: boolean): void {
  try {
    if (off) localStorage.setItem(key, "1")
    else localStorage.removeItem(key)
  }
  catch {}
}

function pageAsksForMark(): boolean {
  return document.documentElement.getAttribute(viteHubPillAttribute) === "mark" || crowded
}

let crowded = false
let docked = false

function storedDockText(): string | null {
  try { return localStorage.getItem(dockKey) }
  catch { return null }
}

function pageControlAtPillPlace(): boolean {
  if (docked || typeof document.elementsFromPoint !== "function") return false
  const small = (element: Element) => {
    const box = element.getBoundingClientRect()
    return box.width * box.height < innerWidth * innerHeight / 2
  }
  const points = Array.from({ length: 36 }, (_, index) => [
    Math.min(innerWidth - 1, Math.max(0, innerWidth / 2 - 140 + (index % 18) * 16 + 8)),
    innerHeight - (index < 18 ? 24 : 44),
  ] as const)
  const walked = new Set<Element>()
  for (const [x, y] of points) {
    for (const element of document.elementsFromPoint(x, y)) {
      if (walked.has(element)) continue
      walked.add(element)
      for (let node: Element | null = element; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
        if (node.localName.startsWith("vitehub-")) break
        const style = getComputedStyle(node)
        if (style.position === "fixed" || (style.position === "sticky" && style.bottom !== "auto")) {
          if (small(node) || (node !== element && small(element))) return true
          break
        }
        if (/auto|scroll/.test(style.overflowY) && node.scrollHeight > node.clientHeight) break
      }
    }
  }
  return false
}

function asideOf(dock: ViteHubPageToolsDock): ViteHubPageToolsDock {
  return dock.edge === "bottom" ? { edge: "bottom", at: dock.at < 50 ? 0 : 100 } : dock
}

function watchPageAsk(change: () => void, signal: AbortSignal): void {
  let asked = pageAsksForMark()
  let seen = storedDockText()
  const check = () => {
    docked ||= storedDockText() !== seen
    const was = crowded
    crowded = pageControlAtPillPlace()
    if (was && !crowded && docked && document.querySelector("vitehub-pill")?.hasAttribute("collapsed")) {
      try { localStorage.setItem(collapsedKey, "1") }
      catch {}
    }
    if (pageAsksForMark() === asked) return
    asked = !asked
    change()
  }
  const observer = new MutationObserver(check)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: [viteHubPillAttribute] })
  let timer: ReturnType<typeof setTimeout> | undefined
  const later = () => {
    timer ??= setTimeout(() => {
      timer = undefined
      check()
    }, 200)
  }
  const added = new MutationObserver((records) => {
    if (records.some(record => !(record.target instanceof Element && record.target.localName.startsWith("vitehub-")))) later()
  })
  added.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class", "style"] })
  addEventListener("scroll", later, { capture: true, passive: true, signal })
  addEventListener("resize", later, { signal })
  addEventListener("storage", (event) => {
    if (event.key === null || event.key === dockKey) seen = storedDockText()
    later()
  }, { signal })
  document.addEventListener("pointerup", later, { signal })
  signal.addEventListener("abort", () => {
    observer.disconnect()
    added.disconnect()
    clearTimeout(timer)
  }, { once: true })
}

interface PageToolsPill {
  name: string
  label: string
  off: string
  collapsed: string
  dock: string
  initialDock?: ViteHubPageToolsDock
}

const defaultPill: PageToolsPill = {
  name: "vitehub-pill",
  label: "ViteHub tools",
  off: offKey,
  collapsed: collapsedKey,
  dock: dockKey,
}

function mountOffMark(pill: PageToolsPill, stopped: AbortSignal, turnOn: () => void, focus: boolean, from?: number): void {
  if (stopped.aborted) return
  const mark = document.createElement(pill.off)
  mark.setAttribute("off", "")
  mark.setAttribute("collapsed", "")
  if (from) mark.setAttribute("closing", "")
  mark.style.viewTransitionName = pill.name
  let dock = storedViteHubPageDock(pill.dock) ?? pill.initialDock ?? { edge: "bottom", at: 50 }
  const place = () => {
    const shown = pill === defaultPill && pageAsksForMark() && !mark.hasAttribute("dragging") ? asideOf(dock) : dock
    mark.setAttribute("edge", shown.edge)
    mark.style.setProperty("--at", String(shown.at))
  }
  place()
  const watching = new AbortController()
  stopped.addEventListener("abort", () => {
    watching.abort()
    mark.remove()
  }, { once: true, signal: watching.signal })
  if (pill === defaultPill) watchPageAsk(place, watching.signal)
  const shadow = mark.attachShadow({ mode: "open" })
  const stopMotion = installMotion(shadow, viteHubPillMotion)
  watching.signal.addEventListener("abort", stopMotion, { once: true })
  const style = document.createElement("style")
  style.textContent = `${viteHubPagePillStyles}\n${offMarkStyles}`
  const button = document.createElement("button")
  button.type = "button"
  button.title = `Turn on ${pill.label}`
  button.dataset.motionPress = ""
  button.setAttribute("aria-label", button.title)
  button.append(viteHubPageSvgIcon("0 0 20 18", viteHubPageMarkPath, {}))
  shadow.append(style, button)
  document.documentElement.append(mark)
  keepViteHubPageToolAboveTopLayer(mark, watching.signal)
  if (from) {
    const start = from / viteHubPageHexagonSize(mark).height
    const shrink = createSpring(start, (value, velocity) => {
      const rest = velocity === 0 && value === 1
      writeMotionStyle(button, { scale: rest ? null : value.toFixed(4) })
      if (rest) mark.removeAttribute("closing")
    }, springs.snappy)
    shrink.set(start)
    shrink.to(1, { preset: springs.snappy })
  }
  const dragged = dragViteHubPageDock({
    host: mark,
    handle: button,
    dock: () => dock,
    shape: (side) => {
      const size = side ? mark.offsetHeight : mark.offsetWidth
      const hexagon = viteHubPageHexagonSize(mark)
      return { size, lead: size / 2, part: side ? hexagon.height : hexagon.width, margin: 2 }
    },
    place: (next) => { dock = next; place() },
    drop: () => {
      place()
      try { localStorage.setItem(pill.dock, JSON.stringify(dock)) }
      catch {}
    },
    signal: watching.signal,
  })
  button.addEventListener("click", () => {
    if (dragged()) return
    watching.abort()
    mark.remove()
    turnOn()
  })
  if (focus) button.focus({ preventScroll: true })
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
  try {
    CSS.registerProperty({ name: "--vitehub-page-bar", syntax: "<length>", inherits: true, initialValue: "0px" })
  }
  catch {}
  const controls = options.pill ?? defaultPill
  if (controls === defaultPill) {
    docked = storedViteHubPageDock(dockKey) !== undefined
    crowded = pageControlAtPillPlace()
  }
  const load = options.load ?? ((script: string) => import(/* @vite-ignore */ script))
  const scriptsKey = `vitehub-tools-scripts:${sessionRoute}`
  let session: ViteHubPageSession
  try {
    const handed = given ? undefined : takeHandedSession(sessionRoute, initialUrl, activation)
    if (given) session = await given()
    else if (handed) {
      session = handed
      document.cookie = viteHubPageToolsHintCookie(true)
      rememberStartedScripts(scriptsKey, session.tools)
    }
    else {
      if (!storedOff(controls.off)) for (const script of startedScripts(scriptsKey)) preloadScript(script)
      const sessionUrl = new URL(sessionRoute, location.href)
      sessionUrl.searchParams.set("page", location.pathname)
      if (activation) sessionUrl.searchParams.set("open", activation)
      const response = await fetch(sessionUrl.origin === location.origin ? `${sessionUrl.pathname}${sessionUrl.search}` : sessionUrl.href, { credentials: "same-origin", headers: { accept: "application/json" } })
      if (!response.ok) return []
      session = readViteHubPageSession(await response.json())
      rememberStartedScripts(scriptsKey, session.tools)
    }
  }
  catch {
    return []
  }
  if (stopped.aborted || session.tools.length === 0 || document.querySelector(`${controls.name}, ${controls.off}`)) return []
  const linked = activation || session.tools.find(tool => tool.param && query.has(tool.param))?.id
  if (query.has(viteHubPageToolsQuery) || linked || options.open) rememberOff(controls.off, false)
  else if (storedOff(controls.off)) {
    mountOffMark(controls, stopped, () => { rememberOff(controls.off, false); void startViteHubPageTools(options, true) }, false)
    return []
  }

  const open = options.open || linked
  const querySelected = session.tools.some(tool => tool.id === open)
  const pillController = new AbortController()
  const controllers = session.tools.map(() => new AbortController())
  stopped.addEventListener("abort", () => {
    for (const controller of controllers) controller.abort()
    pillController.abort()
  }, { once: true, signal: pillController.signal })
  const exitChecks = new Set<() => boolean>()
  let closing = false
  const canExit = () => !closing && [...exitChecks].every(check => check())
  const exit = (keyboard = false) => {
    if (!canExit()) return
    closing = true
    const opened = session.tools.filter(tool => restored(tool.id))
    for (const tool of session.tools) remember(tool.id, false)
    rememberOff(controls.off, true)
    const url = new URL(location.href)
    if (controls === defaultPill || session.tools.some(tool => tool.id === url.searchParams.get(viteHubPageToolsQuery))) url.searchParams.delete(viteHubPageToolsQuery)
    for (const tool of session.tools) if (tool.param) url.searchParams.delete(tool.param)
    if (url.href !== location.href) history.replaceState(history.state, "", url)
    const folded = viteHubPageHexagonSize(pill).height
    const closed = closeViteHubPagePill(pill)
    for (const controller of controllers) controller.abort()
    void closed.then(() => {
      pillController.abort()
      mountOffMark(controls, stopped, () => {
        rememberOff(controls.off, false)
        for (const tool of opened) remember(tool.id, true)
        void startViteHubPageTools(options, true)
      }, keyboard, folded && !matchMedia("(prefers-reduced-motion: reduce)").matches ? folded : undefined)
    })
  }
  const account = session.account
  const pill = mountViteHubPagePill({
    name: controls.name,
    label: controls.label,
    mark: viteHubPageSvgIcon("0 0 20 18", viteHubPageMarkPath, { fill: "currentColor" }),
    slots: [actionsSlot, ...session.tools.map(tool => tool.id), accountSlot],
    storage: { collapsed: controls.collapsed, dock: controls.dock },
    ...(controls.initialDock ? { initial: { dock: controls.initialDock } } : {}),
    exit: {
      label: `Turn off ${controls.label}`,
      press: exit,
      ...(account && !account.guest ? { menu: (button: HTMLButtonElement) => viteHubPageExitMenu({ account, button, turnOff: { label: `Turn off ${controls.label}`, press: exit }, canExit, signal: pillController.signal }) } : {}),
    },
    onPlace: dockViteHubPageWindows,
    windows: { shown: viteHubPageWindowShown, hide: hideViteHubPageWindows, watch: watchViteHubPageWindows },
    ...(controls === defaultPill ? { markOnly: { active: pageAsksForMark, watch: watchPageAsk, opened: turnedOn } } : {}),
    signal: pillController.signal,
  })
  pillController.signal.addEventListener("abort", installMotion(pill, { effects: [pressEffect, appearEffect] }), { once: true })
  const toolActions = new Map<string, readonly ViteHubPageAction[]>()
  const actionsBar = document.createElement("vitehub-actions")
  actionsBar.slot = actionsSlot
  const menuBar = document.createElement("vitehub-account")
  menuBar.slot = accountSlot
  pill.append(actionsBar, menuBar)
  const menu = mountViteHubPageActions({
    ...(session.account ? { account: session.account } : {}),
    bar: actionsBar,
    menu: menuBar,
    pill,
    storage: `${controls.name}-layout`,
    actions: () => session.tools.flatMap(tool => (toolActions.get(tool.id) ?? []).map(action => ({ ...action, id: `${tool.id}.${action.id}` }))),
    signal: pillController.signal,
  })
  const notices = new Map<string, string>()
  const note = () => noteViteHubPagePill(pill, [...notices.values()].join(". ") || undefined)
  const windows = new Map<string, ViteHubPageWindow>()
  const windowKey = (id: string) => `vitehub-open:${options.pill?.name ?? sessionRoute}:${id}`
  const remember = (id: string, value: boolean) => { try { sessionStorage.setItem(windowKey(id), String(value)) } catch {} }
  const restored = (id: string) => { try { return sessionStorage.getItem(windowKey(id)) === "true" } catch { return false } }
  const activators = new Map<string, (path?: string) => Promise<boolean>>()
  const openTool = async (id: string, path?: string) => await activators.get(id)?.(path) ?? false
  const started = await Promise.all(session.tools.map(async (tool, index) => {
    const { signal } = controllers[index]!
    let bar = document.createElement("vitehub-tool")
    bar.slot = tool.id
    pill.append(bar)
    let activate: ((path?: string) => void) | undefined
    let starting: Promise<boolean> | undefined
    let loading: Promise<unknown> | undefined
    const preload = () => {
      if (!loading) {
        loading = load(tool.script)
        loading.catch(() => { loading = undefined })
      }
      return loading
    }
    let mounted = false
    const replaceBar = () => {
      const replacement = document.createElement("vitehub-tool")
      replacement.slot = tool.id
      bar.replaceWith(replacement)
      bar = replacement
    }
    const mountLaunch = () => {
      const shadow = bar.attachShadow({ mode: "open" })
      const stopMotion = installMotion(shadow, viteHubPillMotion)
      signal.addEventListener("abort", stopMotion, { once: true })
      const style = document.createElement("style")
      style.textContent = viteHubPillButtonStyles
      shadow.append(style, launch)
    }
    const run = (path?: string, show = true): Promise<boolean> => {
      if (signal.aborted) return Promise.resolve(false)
      if (mounted) { activate?.(path); return Promise.resolve(true) }
      if (starting) return starting.then(ok => { if (ok) activate?.(path); return ok })
      starting = (async () => {
        const attempt = new AbortController()
        const stop = () => attempt.abort()
        signal.addEventListener("abort", stop, { once: true })
        attempt.signal.addEventListener("abort", () => {
          if (toolActions.delete(tool.id)) menu.update()
          if (notices.delete(tool.id)) note()
        }, { once: true })
        try {
          bar.setAttribute("aria-busy", "true")
          const start = startOf(await preload())
          invariant(start, `the script of a page tool default-exports a function (${tool.script})`)
          if (signal.aborted) return false
          launch.remove()
          if (bar.shadowRoot) replaceBar()
          else bar.replaceChildren()
          const cleanup = start({
            beforeExit: check => {
              const guard = () => check()
              exitChecks.add(guard)
              attempt.signal.addEventListener("abort", () => exitChecks.delete(guard), { once: true })
            }, tool, bar, signal: attempt.signal,
            open: show && (tool.lazy === true || tool.id === open || restored(tool.id)), linked: show && tool.id === linked, exit: () => exit(),
            createWindow: options => {
              const window = createViteHubPageWindow({ ...options, signal: attempt.signal, onHide: () => {
                remember(tool.id, false)
                if (pill.hasAttribute("collapsed")) pill.shadowRoot!.querySelector<HTMLButtonElement>("button.mark")!.focus({ preventScroll: true })
                options.onHide?.()
              } })
              const retained = { ...window, show() {
                if (attempt.signal.aborted) return
                for (const [id, other] of windows) if (id !== tool.id) other.hide()
                remember(tool.id, true)
                window.show()
              }, destroy() {
                if (windows.get(tool.id) === retained) {
                  windows.delete(tool.id)
                  remember(tool.id, false)
                }
                window.destroy()
              } }
              windows.set(tool.id, retained)
              return retained
            }, openTool,
            actions: (actions) => {
              if (attempt.signal.aborted) return
              toolActions.set(tool.id, actions)
              menu.update()
            },
            menu: (items) => {
              if (attempt.signal.aborted) return
              toolActions.set(tool.id, items.map(({ checked, ...item }) => ({ ...item, ...(checked === undefined ? {} : { pressed: checked }) })))
              menu.update()
            },
            notice: (text) => {
              if (attempt.signal.aborted) return
              if (text) notices.set(tool.id, text)
              else notices.delete(tool.id)
              note()
            },
            createTab: () => {
              const tab = document.createElement("vitehub-tab")
              tab.slot = "tab"
              tab.setAttribute("data-motion-appear", "vitehub-pill")
              pill.append(tab)
              attempt.signal.addEventListener("abort", () => tab.remove(), { once: true })
              return tab
            },
            onOpen: handler => { activate = handler },
          })
          mounted = true
          if (path) activate?.(path)
          if (!bar.shadowRoot && !bar.hasChildNodes()) bar.hidden = true
          if (cleanup instanceof Function) {
            if (signal.aborted) cleanup()
            else attempt.signal.addEventListener("abort", () => cleanup(), { once: true })
          }
          return !signal.aborted
        }
        catch (error) {
          attempt.abort()
          signal.removeEventListener("abort", stop)
          if (windows.delete(tool.id)) remember(tool.id, false)
          activate = undefined
          mounted = false
          console.error(`[vitehub] The page tool "${tool.id}" did not start.`, error)
          replaceBar()
          launch.textContent = `Retry ${tool.label}`
          launch.title = "The tool could not load. Try again."
          bar.hidden = false
          mountLaunch()
          return false
        }
        finally { bar.removeAttribute("aria-busy"); starting = undefined }
      })()
      return starting
    }
    const launch = document.createElement("button")
    launch.type = "button"
    launch.textContent = tool.label
    launch.dataset.motionPress = ""
    launch.addEventListener("click", () => void run())
    for (const intent of ["pointerenter", "pointerdown", "focus"]) launch.addEventListener(intent, () => void preload())
    activators.set(tool.id, run)
    if (tool.lazy && tool.id !== open && !restored(tool.id)) { mountLaunch(); return tool }
    await run(undefined, !querySelected || tool.id === open)
    return signal.aborted ? undefined : tool
  }))
  const tools = started.filter((tool): tool is ViteHubPageToolInfo => Boolean(tool))
  if (tools.length === 0) pillController.abort()
  else if (activation !== null) {
    const url = new URL(location.href)
    if (url.pathname === initialUrl.pathname && url.searchParams.get(viteHubPageToolsQuery) === activation
      && (controls === defaultPill || session.tools.some(tool => tool.id === activation))) {
      url.searchParams.delete(viteHubPageToolsQuery)
      history.replaceState(history.state, "", url)
    }
  }
  return tools
}
